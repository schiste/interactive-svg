#!/usr/bin/env python3
"""Build catalog.json: Category:Interactive SVG and its subcategories, ready to serve.

The site falls back to the live Commons API when catalog.json is missing, so this is an
optimisation, not a dependency. It replaces about a dozen sequential API round trips on
every first visit with one same-origin request, and adds each file's interactivity kind,
which the browser could otherwise only learn by downloading the SVG.

    python3 tools/build_catalog.py --out catalog.json --cache ~/catalog-cache.json

Kinds are cached by file SHA-1, so an hourly run only downloads files that changed.
Standard library only, so it runs on Toolforge's python image as is.
"""

import argparse
import html
import json
import os
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from html.parser import HTMLParser

API = "https://commons.wikimedia.org/w/api.php"
ROOT = "Category:Interactive SVG"
UA = "interactive-svg-catalog/1.0 (https://interactive-svg.toolforge.org/; tools.interactive-svg@toolforge.org)"
VERSION = 1
POLITE_DELAY_S = 0.5


def get(url, params=None):
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return res.read()
        except urllib.error.HTTPError as err:
            if err.code not in (429, 500, 502, 503, 504) or attempt == 3:
                raise
            time.sleep(2 ** attempt * 5)
    raise RuntimeError("unreachable")


def api_all(params):
    """Yields every response page, following the API's continue protocol."""
    cont = {}
    while True:
        data = json.loads(get(API, {"format": "json", "formatversion": "2", **params, **cont}))
        yield data
        cont = data.get("continue")
        if not cont:
            return


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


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


# Same rules as classify() in assets/live.js.
def classify(text):
    if re.search(r"<script[\s>]", text, re.I) or re.search(r"\son(click|load|mouse\w+|key\w+|pointer\w+)\s*=", text, re.I):
        return "script"
    if re.search(r"<(animate|animateTransform|animateMotion|set)[\s>]", text, re.I):
        return "smil"
    if re.search(r":hover|:target|:focus|@keyframes", text, re.I):
        return "css"
    return "static"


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


def write_atomic(path, payload):
    folder = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".tmp-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default="catalog.json")
    ap.add_argument("--cache", default=os.path.expanduser("~/catalog-cache.json"))
    args = ap.parse_args()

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
        key = f.pop("sha1") or f["url"]
        if key not in kinds:
            try:
                kinds[key] = classify(get(f["url"]).decode("utf-8", "replace"))
                fetched += 1
            except Exception as err:  # one bad file must not sink the catalogue
                print(f"warning: could not classify {f['title']}: {err}", file=sys.stderr)
                continue
            finally:
                time.sleep(POLITE_DELAY_S)
        f["kind"] = kinds.get(key)

    files = sorted(by_title.values(), key=lambda f: f["name"].casefold())
    write_atomic(args.out, {
        "version": VERSION,
        "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "categories": [c.removeprefix("Category:") for c in categories],
        "files": files,
    })
    write_atomic(args.cache, kinds)
    print(f"{len(files)} files, {fetched} SVGs downloaded to classify, written to {args.out}")


if __name__ == "__main__":
    main()
