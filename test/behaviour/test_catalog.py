"""python3 test/behaviour/test_catalog.py: the catalogue builder. No network."""

import contextlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
import urllib.error
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../tools"))
import build_catalog as bc

BLOCK = '<svg><metadata id="isvg-behaviour"\n data-isvg-version="1"><![CDATA[\nx\n]]></metadata></svg>'
PLAIN = "<svg><style>a:hover{}</style></svg>"


def record(**extra):
    return {"title": "File:A.svg", "name": "A", "url": bc.UPLOAD + "a/ab/A.svg", "thumb": bc.THUMB + "a/ab/A.svg/500px-A.svg.png",
            "page": bc.PAGE + "A.svg", "width": 1, "height": 1, "size": 1, "artist": "", "license": "", "licenseUrl": "",
            "collections": ["C"], **extra}


def describe(text, cache):
    f = record()
    fetched = bc.describe_code(f, "sha", cache, fetch=lambda url, limit: text.encode(), delay=0)
    return f, fetched


class Catalog(unittest.TestCase):
    def test_api_error_is_not_an_empty_answer(self):
        real, bc.get = bc.get, lambda *a: b'{"error":{"code":"internal_api_error","info":"x"}}'
        try:
            with self.assertRaises(RuntimeError):
                list(bc.api_all({}))
        finally:
            bc.get = real

    def test_shrunk_catalogue_is_held_for_three_runs(self):
        with tempfile.TemporaryDirectory() as d:
            path, state = os.path.join(d, "c.json"), {}
            self.assertIsNone(bc.refuse_shrunk(path, 0, state))  # nothing published yet
            with open(path, "w") as f:  # published long ago: the job was failing until now
                json.dump({"built": "2020-01-01T00:00:00Z", "files": [0] * 10}, f)
            self.assertIsNone(bc.refuse_shrunk(path, 8, state))
            for _ in range(2):
                self.assertIn("0 files instead of 10", bc.refuse_shrunk(path, 0, state))
            self.assertIsNone(bc.refuse_shrunk(path, 10, state))  # a full list starts the count again
            self.assertEqual(state, {})
            for _ in range(3):
                self.assertIn("7 files instead of 10", bc.refuse_shrunk(path, 7, state))
            self.assertIsNone(bc.refuse_shrunk(path, 7, state))  # a loss that lasts is real
            self.assertEqual(state, {})

    def test_hostile_text_takes_linear_time(self):
        for part in ("<metadata ", "<!--", "<![CDATA[", "<metadata data-isvg-version", " onmouse", "<", "<a:", " onclick ", "\n"):
            for head in ("<svg>", "<svg><![CDATA["):
                start = time.process_time()
                bc.classify(head + part * (300_000 // len(part)))
                self.assertLess(time.process_time() - start, 2, repr(head + part))

    def test_large_file_is_listed_but_not_read(self):
        def fetch(url, limit):
            raise AssertionError("downloaded")
        f, cache = record(size=bc.MAX_SVG_BYTES + 1), {}
        self.assertEqual(bc.describe_code(f, "sha", cache, fetch=fetch, delay=0), 0)
        self.assertEqual((bc.compact(f, ["C"])["k"], cache), (None, {}))

    def test_download_limit_and_retries(self):
        replies = [TimeoutError("slow"), urllib.error.URLError("down"), b"12345", b"123456"]

        def urlopen(req, timeout):
            reply = replies.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return io.BytesIO(reply)
        with mock.patch("urllib.request.urlopen", urlopen), mock.patch("time.sleep"):
            self.assertEqual(bc.get("https://x/", limit=5), b"12345")
            with self.assertRaises(ValueError):
                bc.get("https://x/", limit=5)

    def build(self, folder, broken=()):
        """Runs main() against a small fake Commons: two pages, a subcategory, a shared file."""
        def page(name, **info):
            url = f"{bc.UPLOAD}a/ab/{name}.svg"
            return {"title": f"File:{name}.svg", "imageinfo": [{"mime": "image/svg+xml", "url": f"{url}?x=1", "thumburl": "javascript:x",
                    "width": 1, "height": 2, "size": 3, "sha1": name, "descriptionurl": f"{bc.PAGE}{name}.svg",
                    "extmetadata": {"ImageDescription": {"value": f"<b>About</b> {name}"}, "Artist": {"value": "Ada"}}, **info}]}
        fetched = []

        def get(url, params=None, limit=None):
            if url != bc.API:
                fetched.append(url)
                if any(b in url for b in broken):
                    raise OSError("down")
                return PLAIN.encode()
            if params.get("list"):
                return json.dumps({"query": {"categorymembers": [{"title": "Category:Games"}]}}).encode()
            if params["gcmtitle"] == "Category:Games":
                return json.dumps({"query": {"pages": [page("Both")]}}).encode()
            if "gcmcontinue" in params:
                return json.dumps({"query": {"pages": [page("Both"), page("Photo", mime="image/png")]}}).encode()
            return json.dumps({"query": {"pages": [page("alone")]}, "continue": {"gcmcontinue": "2"}}).encode()
        out, cache = os.path.join(folder, "catalog.json"), os.path.join(folder, "cache.json")
        quiet = io.StringIO()
        with mock.patch.object(bc, "get", get), mock.patch("time.sleep"), contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet), \
                mock.patch.object(bc.describe_code, "__defaults__", (get, 0)):
            bc.main(["--out", out, "--cache", cache])
        with open(out) as c, open(os.path.join(folder, "details.json")) as d:
            return json.load(c), json.load(d), fetched

    def test_whole_build(self):
        with tempfile.TemporaryDirectory() as folder:
            catalog, details, fetched = self.build(folder)
            self.assertEqual(catalog["categories"], ["Interactive SVG", "Games"])
            self.assertEqual([(f["n"], f["c"], f["k"], f["a"]) for f in catalog["files"]], [("alone", [0], "css", "Ada"), ("Both", [0, 1], "css", "Ada")])
            self.assertEqual((catalog["files"][0]["t"], "u" in catalog["files"][0]), ("", False))  # an unsafe thumbnail address is dropped
            self.assertEqual(details["descriptions"], {"alone": "About alone", "Both": "About Both"})
            self.assertEqual(len(fetched), 2)
            self.assertEqual(self.build(folder)[2], [])  # everything came from the cache

    def test_one_bad_file_does_not_sink_the_build(self):
        with tempfile.TemporaryDirectory() as folder:
            files = self.build(folder, broken=["Both"])[0]["files"]
            self.assertEqual([f["k"] for f in files], ["css", None])

    def test_safe_url(self):
        self.assertEqual(bc.safe_url(" https://a.example/x "), "https://a.example/x")
        for bad in ("javascript:alert(1)", "//a.example", "data:x", "", None, "http://["):
            self.assertEqual(bc.safe_url(bad), "")

    def test_line_breaks_separate_words(self):
        self.assertEqual(bc.plain("Original by A<br>derivative by <b>B</b>.<p>C</p>D"), "Original by A derivative by B. C D")

    def test_block(self):
        cache = {}
        f, fetched = describe(BLOCK, cache)
        rec = bc.compact(f, ["C"])
        self.assertEqual((rec["k"], rec["b"], fetched), ("script", 1, 1))
        f, fetched = describe("must not be fetched", cache)
        self.assertEqual((bc.compact(f, ["C"]), fetched), (rec, 0))

    def test_ordinary_record_is_unchanged(self):
        f, _ = describe(PLAIN, {})
        self.assertEqual(bc.compact(f, ["C"]), {"n": "A", "f": "A.svg", "h": "a/ab", "w": 1, "ht": 1, "s": 1, "a": "", "l": "", "lu": "", "c": [0], "k": "css"})

    def test_old_cache_entry_is_checked_once(self):
        cache = {"sha": "css"}
        f, fetched = describe(BLOCK, cache)
        self.assertEqual((f["kind"], f["behaviour"], fetched), ("script", 1, 1))
        self.assertEqual(describe(BLOCK, cache)[1], 0)

    def test_old_cache_entry_survives_a_failed_download(self):
        def fail(url, limit):
            raise OSError("down")
        f, cache = record(), {"sha": "css"}
        self.assertEqual(bc.describe_code(f, "sha", cache, fetch=fail, delay=0), 0)
        self.assertEqual((f["kind"], f["behaviour"], cache), ("css", 0, {"sha": "css"}))  # and retried next time

    def test_block_variants(self):
        self.assertTrue(bc.has_behaviour(BLOCK.replace("metadata", "svg:metadata")))
        self.assertFalse(bc.has_behaviour(f"<svg><!-- {BLOCK} --><metadata/><g data-isvg-version='1'/></svg>"))

    def test_comments_do_not_count(self):
        self.assertEqual(bc.classify("<svg><!-- <script>x</script>\n --><set to='1'/></svg>"), "smil")
        self.assertEqual(bc.classify("<svg><!-- a --><script>x</script><!-- b --></svg>"), "script")
        self.assertEqual(bc.classify('<svg><style><![CDATA[<!--]]></style><script>x</script><!-- b --></svg>'), "script")


unittest.main()
