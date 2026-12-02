import datetime
import unittest

from corpus_eligibility import (
    count_code_lines,
    is_excluded,
    measured_reasons,
    parse_gitattributes,
    prefilter_reasons,
)

TODAY = datetime.date(2026, 12, 2)
ITEM = {
    "fork": False,
    "is_template": False,
    "mirror": False,
    "language": "Python",
    "license_spdx": "MIT",
    "archived": False,
    "pushed_at": "2026-11-01T00:00:00Z",
}


class Prefilter(unittest.TestCase):
    def test_clean_candidate_passes(self) -> None:
        self.assertEqual(prefilter_reasons(ITEM, TODAY, "Python"), [])

    def test_each_rule_has_a_reason(self) -> None:
        cases = {
            "fork": {"fork": True},
            "template": {"is_template": True},
            "mirror": {"mirror": True},
            "primary language": {"language": "Shell"},
            "licence": {"license_spdx": "NOASSERTION"},
            "inactive": {"pushed_at": "2023-01-01T00:00:00Z"},
        }
        for fragment, change in cases.items():
            reasons = prefilter_reasons({**ITEM, **change}, TODAY, "Python")
            self.assertTrue(any(fragment in r for r in reasons), (fragment, reasons))

    def test_missing_licence_is_rejected(self) -> None:
        self.assertTrue(prefilter_reasons({**ITEM, "license_spdx": None}, TODAY, "Python"))

    def test_archived_repositories_are_exempt_from_activity(self) -> None:
        old = {**ITEM, "archived": True, "pushed_at": "2020-01-01T00:00:00Z"}
        self.assertEqual(prefilter_reasons(old, TODAY, "Python"), [])

    def test_activity_boundary(self) -> None:
        edge = (TODAY - datetime.timedelta(days=720)).isoformat() + "T00:00:00Z"
        over = (TODAY - datetime.timedelta(days=721)).isoformat() + "T00:00:00Z"
        self.assertEqual(prefilter_reasons({**ITEM, "pushed_at": edge}, TODAY, "Python"), [])
        self.assertTrue(prefilter_reasons({**ITEM, "pushed_at": over}, TODAY, "Python"))


class Exclusion(unittest.TestCase):
    def test_protocol_globs(self) -> None:
        for path in (
            "vendor/x.py",
            "a/vendor/x.py",
            "node_modules/a/b.ts",
            "web/dist/app.ts",
            "a/b.min.js",
            "pkg/__generated__/t.ts",
            "types/x.d.ts",
        ):
            self.assertTrue(is_excluded(path, []), path)
        for path in ("src/app.py", "vendored.py", "src/distance.py", "a/b/minimal.ts", "src/generated_helpers.ts"):
            self.assertFalse(is_excluded(path, []), path)

    def test_gitattributes_patterns(self) -> None:
        text = "\n".join(
            [
                "# c",
                "*.pb.ts linguist-generated",
                "third_party/** linguist-vendored=true",
                "docs/** linguist-documentation",
                "x.py -linguist-vendored",
            ]
        )
        pats = parse_gitattributes(text)
        self.assertEqual(pats, ["*.pb.ts", "third_party/**"])
        self.assertTrue(is_excluded("src/api.pb.ts", pats))
        self.assertTrue(is_excluded("third_party/lib/a.py", pats))
        self.assertFalse(is_excluded("docs/a.py", pats))
        self.assertFalse(is_excluded("x.py", pats))


class DotPrefix(unittest.TestCase):
    def test_dot_directories_are_not_mistaken_for_a_dot_slash_prefix(self) -> None:
        self.assertFalse(is_excluded(".github/scripts/x.py", []))
        self.assertTrue(is_excluded("./vendor/x.py", []))
        self.assertTrue(is_excluded("vendor/x.py", []))
        self.assertFalse(is_excluded(".vendor/x.py", []))


class CountLines(unittest.TestCase):
    SCC = [
        {"Name": "Python", "Files": [{"Location": "src/a.py", "Code": 100}, {"Location": "vendor/b.py", "Code": 900}]},
        {"Name": "TypeScript", "Files": [{"Location": "x.ts", "Code": 7}, {"Location": "y.d.ts", "Code": 50}]},
        {"Name": "TSX", "Files": [{"Location": "c.tsx", "Code": 3}]},
        {"Name": "Markdown", "Files": [{"Location": "README.md", "Code": 999}]},
    ]

    def test_python_counts_only_python_outside_exclusions(self) -> None:
        self.assertEqual(count_code_lines(self.SCC, "Python", []), (100, ["src/a.py"]))

    def test_typescript_includes_tsx_excludes_dts(self) -> None:
        self.assertEqual(count_code_lines(self.SCC, "TypeScript", []), (10, ["x.ts", "c.tsx"]))

    def test_gitattributes_exclusions_apply(self) -> None:
        self.assertEqual(count_code_lines(self.SCC, "Python", ["src/**"])[0], 0)


class Measured(unittest.TestCase):
    def test_in_range_passes(self) -> None:
        self.assertEqual(measured_reasons(5000, 0.8, 8, 10), [])
        self.assertEqual(measured_reasons(150_000, 1.0, 10, 10), [])

    def test_bounds_and_parse_rate_reject(self) -> None:
        self.assertTrue(any("<" in r for r in measured_reasons(4999, 1.0, 10, 10)))
        self.assertTrue(any(">" in r for r in measured_reasons(150_001, 1.0, 10, 10)))
        self.assertTrue(any("parse rate" in r for r in measured_reasons(10_000, 0.79, 79, 100)))

    def test_no_files_is_a_rejection_not_a_pass(self) -> None:
        self.assertEqual(measured_reasons(0, 0.0, 0, 0), ["no countable target-language files"])


if __name__ == "__main__":
    unittest.main()
