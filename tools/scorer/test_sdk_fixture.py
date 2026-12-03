"""Structure checks of the Python SDK re-export fixture (CIB-67). No analyzer is run: these tests validate the hand-written
labels, never an implementation, so they say nothing about analyzer accuracy (NOT_VERIFIED)."""

import json
import unittest
from collections import Counter
from pathlib import Path

from score import resolve, validate_labels

ROOT = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "semantic_sdk"
CLASSES = {"target", "optional", "not_target"}
STATES = {"resolved", "ambiguous", "partial", "unresolved"}


def key(loc: dict) -> tuple:
    return (loc["file"], loc["line"], loc["token"], loc["nth"])


class SdkFixture(unittest.TestCase):
    def setUp(self):
        self.labels = json.loads((ROOT / "labels.json").read_text(encoding="utf-8"))
        self.sites = self.labels["sites"]
        self.symbols = {s["id"]: s for s in self.labels["symbols"]}

    def test_labels_validate_and_every_label_resolves(self):
        validate_labels(ROOT, self.labels)
        for s in self.labels["symbols"]:
            for loc in [s["def"], *s["refs"], *s.get("optional_refs", []), *s.get("alias_refs", [])]:
                resolve(ROOT, loc)
        for site in self.sites:
            resolve(ROOT, site)

    def test_sites_have_class_state_and_unique_resolved_positions(self):
        ids = [s["id"] for s in self.sites]
        self.assertEqual(len(ids), len(set(ids)))
        for s in self.sites:
            self.assertIn(s["class"], CLASSES, s["id"])
            self.assertIn(s["state"], STATES, s["id"])
        positions = [resolve(ROOT, s) for s in self.sites]
        self.assertEqual(len(positions), len(set(positions)))

    def test_site_classes_match_symbol_label_lists(self):
        """Each site class maps to exactly one label list; not_target sites appear in none."""
        listed: dict[tuple, str] = {}
        for sid, sym in self.symbols.items():
            for name in ("refs", "optional_refs", "alias_refs"):
                for loc in sym.get(name, []):
                    listed[key(loc)] = f"{sid}:{name}"
        for s in self.sites:
            got = listed.pop(key(s), None)
            if s["class"] == "not_target":
                self.assertIsNone(s["symbol"], s["id"])
                self.assertIsNone(got, f"{s['id']} is not_target but is labelled {got}")
                continue
            if s["class"] == "optional":
                want = f"{s['symbol']}:optional_refs"
            else:
                want = f"{s['symbol']}:{'alias_refs' if s['kind'] == 'alias' else 'refs'}"
            self.assertEqual(got, want, s["id"])
        self.assertEqual(listed, {}, "labelled locations missing from `sites`")

    def test_definitions_are_not_sites_and_symbols_are_documented(self):
        site_keys = {key(s) for s in self.sites}
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        for sid, sym in self.symbols.items():
            self.assertNotIn(key(sym["def"]), site_keys, sid)
            self.assertIn(f"`{sid}`", readme)
        for s in self.sites:
            self.assertIn(f"| {s['id']} |", readme, "site missing from the README table")

    def test_fixture_covers_every_requested_pattern(self):
        """A regression guard against the fixture collapsing to all-target or all-irrelevant."""
        kinds = {s["kind"] for s in self.sites}
        for k in (
            "import_type_checking", "alias", "import_via_reexport", "all_string", "lazy_key", "getattr_string", "registry_key",
            "constructor", "except_tuple", "base_class", "same_name_local", "same_name_attribute", "external_import_use",
        ):  # fmt: skip
            self.assertIn(k, kinds)
        self.assertEqual({s["class"] for s in self.sites}, CLASSES)
        self.assertEqual({s["state"] for s in self.sites}, STATES)
        strings = [s for s in self.sites if s["kind"] in {"all_string", "getattr_string", "registry_key", "lazy_key", "message_text"}]
        self.assertEqual({s["class"] for s in strings}, CLASSES)  # strings are neither all irrelevant nor all usages
        counts = Counter(s["symbol"] for s in self.sites if s["symbol"])
        self.assertGreaterEqual(len(counts), 8)

    def test_alias_and_constructor_conventions(self):
        for s in self.sites:
            if s["kind"] == "constructor":
                self.assertEqual(s["class"], "optional", s["id"])  # A10: constructor sites are neutral
            if s["kind"] == "alias":
                self.assertEqual(s["class"], "target", s["id"])  # A9: resolve-through checked via alias_refs
        for s in self.sites:
            if s["state"] == "unresolved" and s["class"] == "target":
                self.assertEqual(s["kind"], "external_import_use")  # the only required abstention is the missing dependency


if __name__ == "__main__":
    unittest.main()
