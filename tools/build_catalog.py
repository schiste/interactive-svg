#!/usr/bin/env python3
"""Build catalog.json: Category:Interactive SVG and its subcategories, ready to serve.

The site falls back to the live Commons API when catalog.json is missing, so this is an
optimisation, not a dependency. It replaces about a dozen sequential API round trips on
every first visit with one same-origin request, and adds each file's interactivity kind,
which the browser could otherwise only learn by downloading the SVG.

    python3 tools/build_catalog.py --out catalog.json --cache ~/catalog-cache.json

Results are cached by file SHA-1, so an hourly run only downloads files that changed.
Standard library only, so it runs on Toolforge's python image as is.
"""

import argparse
import html
import http.client
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser

API = "https://commons.wikimedia.org/w/api.php"
ROOT = "Category:Interactive SVG"
UA = "interactive-svg-catalog/1.0 (https://interactive-svg.toolforge.org/; tools.interactive-svg@toolforge.org)"
VERSION = 2
UPLOAD = "https://upload.wikimedia.org/wikipedia/commons/"
THUMB = "https://thumb.wikimedia.org/wikipedia/commons/thumb/"
PAGE = "https://commons.wikimedia.org/wiki/File:"
POLITE_DELAY_S = 0.5
MAX_SVG_BYTES = 20 * 1024 * 1024  # four times the largest file seen; a bigger one is listed, not read
SAVE_EVERY = 20  # downloads between two saves of the cache, so a stopped run is not lost


def get(url, params=None, limit=None):
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                if limit is None:
                    return res.read()
                body = res.read(limit + 1)
                if len(body) > limit:
                    raise ValueError(f"larger than {limit} bytes")
                return body
        except urllib.error.HTTPError as err:
            if err.code not in (429, 500, 502, 503, 504) or attempt == 3:
                raise
        except (OSError, http.client.HTTPException):  # no connection, timeout, cut short
            if attempt == 3:
                raise
        time.sleep(2 ** attempt * 5)
    raise RuntimeError("unreachable")


def api_all(params):
    """Yields every response page, following the API's continue protocol."""
    cont = {}
    while True:
        data = json.loads(get(API, {"format": "json", "formatversion": "2", **params, **cont}))
        if "error" in data:  # sent with status 200
            raise RuntimeError(f"Commons API: {data['error'].get('code')}: {data['error'].get('info')}")
        yield data
        cont = data.get("continue")
        if not cont:
            return


# Tags that separate words on the page. Same list in assets/commons.js.
BREAKS = {"br", "p", "div", "li", "ul", "ol", "dl", "dt", "dd", "table", "tr", "td", "th", "hr"}


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)

    def handle_starttag(self, tag, attrs):
        if tag in BREAKS:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in BREAKS:
            self.parts.append(" ")


def plain(markup):
    """Commons metadata is HTML; the site only ever shows it as text."""
    if not markup:
        return ""
    p = _Text()
    p.feed(str(markup))
    return re.sub(r"\s+", " ", html.unescape("".join(p.parts))).strip()


def safe_url(value):
    """Metadata is wiki-editable: only http(s) URLs may reach an href, src or CSS url()."""
    try:
        u = urllib.parse.urlsplit(str(value or "").strip())
    except ValueError:
        return ""
    return urllib.parse.urlunsplit(u) if u.scheme in ("http", "https") and u.netloc else ""


# Part of every cache key. Raise it when the rules below change, so old answers are not reused.
CLASSIFIER = 2


# Anyone can add a file to the category, so what follows must take linear time on any text: no
# pattern may scan ahead again and again for an end that never comes.
def without_comments(text):
    """Drops XML comments, but not text that merely looks like one inside a CDATA section."""
    kept, at = [], 0
    for mark in re.finditer(r"<!\[CDATA\[|<!--", text):
        if mark.start() < at:
            continue  # inside the section or comment before it
        comment = mark[0] == "<!--"
        close = "-->" if comment else "]]>"
        end = text.find(close, mark.end())
        if end < 0:
            break  # not well-formed: the rest is kept as it is
        end += len(close)
        kept.append(text[at:mark.start() if comment else end])
        at = end
    return "".join(kept) + text[at:]


def has_behaviour(text):
    """True when the file seems to store its code in a behaviour block (docs/PUBLISHING.md). Only a
    hint for the catalogue: the browser validates the block before running anything."""
    tags = re.finditer(r"<(?:[\w.-]+:)?metadata\s[^<>]*", without_comments(text))
    return any(re.search(r"\bdata-isvg-version\s*=", tag[0]) for tag in tags)


# Same rules as classify() in assets/live.js.
def classify(text):
    if has_behaviour(text):
        return "script"
    text = without_comments(text)
    if re.search(r"<script[\s>]", text, re.I) or re.search(r"\son(click|load|mouse\w+|key\w+|pointer\w+)\s*=", text, re.I):
        return "script"
    if re.search(r"<(animate|animateTransform|animateMotion|set)[\s>]", text, re.I):
        return "smil"
    if re.search(r":hover|:target|:focus|@keyframes", text, re.I):
        return "css"
    return "static"


SHRINK_RUNS = 3
SHRUNK = "shrunk-runs"  # kept in the cache file, next to the SHA-1 keys


def refuse_shrunk(path, count, state):
    """Keeps the published catalogue when the new list looks incomplete, but only for a few hourly
    runs: files that were added in bulk and then removed from Commons must not stay listed here.
    `state` remembers how many complete runs in a row gave a short list. Runs that failed do not
    count, so the first answer after an outage is held back too."""
    try:
        with open(path, encoding="utf-8") as f:
            before = len(json.load(f)["files"])
    except (OSError, ValueError, KeyError, TypeError):
        before = 0
    if count >= before * 0.8:
        state.pop(SHRUNK, None)
        return None
    state[SHRUNK] = state.get(SHRUNK, 0) + 1
    if state[SHRUNK] > SHRINK_RUNS:
        del state[SHRUNK]
        return None
    return f"{count} files instead of {before}: not published yet, in case the answer was incomplete."


def files_in(category):
    out = []
    params = {
        "action": "query", "generator": "categorymembers", "gcmtitle": category, "gcmtype": "file",
        "gcmlimit": "50", "prop": "imageinfo", "iiprop": "url|size|mime|sha1|extmetadata", "iiurlwidth": "480",
        "iiextmetadatafilter": "ImageDescription|Artist|LicenseShortName|LicenseUrl|DateTimeOriginal",
    }
    for data in api_all(params):
        for p in data.get("query", {}).get("pages", []):
            ii = (p.get("imageinfo") or [None])[0]
            url = safe_url((ii or {}).get("url", "").split("?")[0])
            if not ii or ii.get("mime") != "image/svg+xml" or not url:
                continue
            m = ii.get("extmetadata") or {}
            val = lambda k: (m.get(k) or {}).get("value")
            out.append({
                "title": p["title"],
                "name": re.sub(r"\.svg$", "", p["title"].removeprefix("File:"), flags=re.I),
                "url": url,
                "thumb": safe_url(ii.get("thumburl", "").split("?")[0]),
                "width": ii.get("width"),
                "height": ii.get("height"),
                "size": ii.get("size"),
                "sha1": ii.get("sha1"),
                "page": safe_url(ii.get("descriptionurl")),
                "description": plain(val("ImageDescription")),
                "artist": plain(val("Artist")),
                "license": plain(val("LicenseShortName")),
                "licenseUrl": safe_url(val("LicenseUrl")),
                "date": plain(val("DateTimeOriginal")),
                "collections": [category.removeprefix("Category:")],
            })
    return out


def describe_code(f, key, cache, fetch=get, delay=POLITE_DELAY_S):
    """Sets f["kind"] and f["behaviour"], from the cache when it can. Returns 1 if it downloaded.

    The cache maps "<CLASSIFIER>:<SHA-1>" to {"k": kind, "b": 0 or 1 for a behaviour block}. The
    first version mapped the bare SHA-1 to the kind; those answers predate blocks and counted
    commented-out scripts, so they only stand in while a file cannot be downloaded."""
    done = 0
    entry = cache.get(f"{CLASSIFIER}:{key}")
    if entry is None:
        try:
            if (f["size"] or 0) > MAX_SVG_BYTES:
                raise ValueError("too large to read")
            text = fetch(f["url"], limit=MAX_SVG_BYTES).decode("utf-8", "replace")
            entry = cache[f"{CLASSIFIER}:{key}"] = {"k": classify(text), "b": int(has_behaviour(text))}
            done = 1
        except Exception as err:  # one bad file must not sink the catalogue
            print(f"warning: could not classify {f['title']}: {err}", file=sys.stderr)
            entry = {"k": cache.get(key), "b": 0}
        finally:
            time.sleep(delay)
    f["kind"], f["behaviour"] = entry["k"], entry["b"]
    return done


def compact(f, categories):
    """The gallery's critical-path record. URLs are rebuilt in the browser from the hash
    directory and encoded file name (see expand() in assets/commons.js); a URL that would not
    rebuild exactly is kept as an override, so the output never changes a link."""
    head, _, enc = f["url"].rpartition("/")
    h = head.removeprefix(UPLOAD)
    rec = {
        "n": f["name"], "f": enc, "h": h, "w": f["width"], "ht": f["height"], "s": f["size"],
        "a": f["artist"], "l": f["license"], "lu": f["licenseUrl"],
        "c": [categories.index(c) for c in f["collections"]], "k": f.get("kind"),
    }
    if f"{UPLOAD}{h}/{enc}" != f["url"]:
        rec["u"] = f["url"]
    if f"{THUMB}{h}/{enc}/500px-{enc}.png" != f["thumb"]:
        rec["t"] = f["thumb"]
    if f"{PAGE}{enc}" != f["page"]:
        rec["p"] = f["page"]
    if f.get("behaviour"):
        rec["b"] = 1
    return rec


def write_atomic(path, payload):
    folder = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".tmp-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default="catalog.json")
    ap.add_argument("--details", help="descriptions file (default: details.json next to --out)")
    ap.add_argument("--cache", default=os.path.expanduser("~/catalog-cache.json"))
    args = ap.parse_args(argv)

    try:
        with open(args.cache, encoding="utf-8") as f:
            kinds = json.load(f)
    except (OSError, ValueError):
        kinds = {}

    subcats = []
    for data in api_all({"action": "query", "list": "categorymembers", "cmtitle": ROOT, "cmtype": "subcat", "cmlimit": "500"}):
        subcats += [m["title"] for m in data["query"]["categorymembers"]]
    categories = [ROOT, *subcats]

    by_title = {}
    for cat in categories:
        for f in files_in(cat):
            seen = by_title.get(f["title"])
            if seen:
                seen["collections"] += f["collections"]
            else:
                by_title[f["title"]] = f

    fetched = 0
    for f in by_title.values():
        done = describe_code(f, f.pop("sha1") or f["url"], kinds)
        fetched += done
        if done and fetched % SAVE_EVERY == 0:
            write_atomic(args.cache, kinds)

    refusal = refuse_shrunk(args.out, len(by_title), kinds)
    write_atomic(args.cache, kinds)
    if refusal:
        raise SystemExit(refusal)
    files = sorted(by_title.values(), key=lambda f: f["name"].casefold())
    names = [c.removeprefix("Category:") for c in categories]
    built = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    records = [compact(f, names) for f in files]
    overrides = sum(1 for r in records if {"u", "t", "p"} & r.keys())
    write_atomic(args.out, {"version": VERSION, "built": built, "categories": names, "files": records})
    details = args.details or os.path.join(os.path.dirname(os.path.abspath(args.out)), "details.json")
    write_atomic(details, {"version": VERSION, "built": built, "descriptions": {f["name"]: f["description"] for f in files}})
    print(f"{overrides} files keep explicit URLs")
    print(f"{len(files)} files, {fetched} SVGs downloaded to classify, written to {args.out}")


if __name__ == "__main__":
    main()
