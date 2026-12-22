"""python3 test/behaviour/test_catalog.py: the catalogue's detection of stored code. No network."""

import json
import os
import sys
import tempfile
import time
import unittest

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
    fetched = bc.describe_code(f, "sha", cache, fetch=lambda url: text.encode(), delay=0)
    return f, fetched


class Catalog(unittest.TestCase):
    def test_api_error_is_not_an_empty_answer(self):
        real, bc.get = bc.get, lambda *a: b'{"error":{"code":"internal_api_error","info":"x"}}'
        try:
            with self.assertRaises(RuntimeError):
                list(bc.api_all({}))
        finally:
            bc.get = real

    def test_shrunk_catalogue_is_not_published(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "c.json")
            bc.refuse_shrunk(path, 0)  # nothing published yet

            def published(age):
                with open(path, "w") as f:
                    json.dump({"built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - age)), "files": [0] * 10}, f)
            published(3600)
            bc.refuse_shrunk(path, 8)
            with self.assertRaises(SystemExit):
                bc.refuse_shrunk(path, 7)
            published(4 * 3600)
            bc.refuse_shrunk(path, 7)  # a loss that lasts is real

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
        def fail(url):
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
