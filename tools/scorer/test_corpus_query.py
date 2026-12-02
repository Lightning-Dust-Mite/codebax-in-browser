import tempfile
import unittest

from corpus_query import API_CAP, build_query, check_ranking, main, parse_item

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


def entry(i: int, stars: int) -> dict[str, int]:
    return {"id": i, "stars": stars}


class CheckRanking(unittest.TestCase):
    def test_accepts_a_consistent_ranking(self) -> None:
        check_ranking([entry(1, 9), entry(2, 9), entry(3, 5)], 3)

    def test_rejects_duplicates_unsorted_and_short_rankings(self) -> None:
        for bad, total in (([entry(1, 9), entry(1, 8)], 2), ([entry(1, 5), entry(2, 9)], 2), ([entry(1, 9)], 5)):
            with self.assertRaises(RuntimeError):
                check_ranking(bad, total)

    def test_api_cap_limits_the_expected_count(self) -> None:
        check_ranking([entry(i, 10_000 - i) for i in range(API_CAP)], 50_000)


class RefusesToOverwrite(unittest.TestCase):
    def test_existing_ranking_is_never_replaced(self) -> None:
        with tempfile.NamedTemporaryFile(suffix=".json") as f, self.assertRaises(FileExistsError):
            main("Python", f.name)


if __name__ == "__main__":
    unittest.main()
