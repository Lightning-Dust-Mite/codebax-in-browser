import unittest

from corpus_query import build_query, parse_item

ITEM = {
    "id": 7,
    "full_name": "o/r",
    "stargazers_count": 1234,
    "fork": False,
    "archived": False,
    "license": {"spdx_id": "MIT"},
    "language": "Python",
    "default_branch": "main",
    "pushed_at": "2026-01-01T00:00:00Z",
}


class Query(unittest.TestCase):
    def test_fixed_query_per_language(self) -> None:
        self.assertEqual(build_query("Python"), "language:Python stars:>200")
        self.assertEqual(build_query("TypeScript"), "language:TypeScript stars:>200")
        with self.assertRaises(ValueError):
            build_query("Rust")


class ParseItem(unittest.TestCase):
    def test_extracts_fields_and_defaults_optional_flags(self) -> None:
        got = parse_item(ITEM)
        self.assertEqual(got["id"], 7)
        self.assertEqual(got["stars"], 1234)
        self.assertEqual(got["license_spdx"], "MIT")
        self.assertFalse(got["is_template"])
        self.assertFalse(got["mirror"])

    def test_missing_licence_and_mirror(self) -> None:
        got = parse_item({**ITEM, "license": None, "mirror_url": "https://x", "is_template": True})
        self.assertIsNone(got["license_spdx"])
        self.assertTrue(got["mirror"])
        self.assertTrue(got["is_template"])

    def test_missing_required_field_is_an_error(self) -> None:
        bad = {k: v for k, v in ITEM.items() if k != "pushed_at"}
        with self.assertRaises(KeyError):
            parse_item(bad)


if __name__ == "__main__":
    unittest.main()
