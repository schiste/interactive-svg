"""python3 test/behaviour/test_catalog.py: the catalogue's detection of stored code. No network."""

import os
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../tools"))
import build_catalog as bc

BLOCK = f'<svg><metadata><isvg:behaviour xmlns:isvg="{bc.BEHAVIOUR_NS}" version="1">x</isvg:behaviour></metadata></svg>'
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
        self.assertEqual((f["kind"], f["behaviour"], cache), ("css", 0, {"sha": "css"}))

    def test_mention_is_not_a_block(self):
        self.assertFalse(bc.has_behaviour(f"<svg><!-- {bc.BEHAVIOUR_NS} --></svg>"))


unittest.main()
