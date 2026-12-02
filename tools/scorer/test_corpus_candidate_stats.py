import tempfile
import unittest
from pathlib import Path

from corpus_candidate_stats import dev_repos, measure_repo, percentile, summarize

FILES = {
    "pkg/__init__.py": "from .core import make as build\n",
    "pkg/core.py": "def make():\n    return 1\n\n\ndef local():\n    z = 1\n    return z\n",
    "app.py": "from pkg import build as b\n\nb()\nb()\n",
}


class Stats(unittest.TestCase):
    def test_percentile_is_nearest_rank(self) -> None:
        values = list(range(1, 11))
        self.assertEqual([percentile(values, q) for q in (0.5, 0.9, 0.99, 1.0)], [5, 9, 10, 10])
        self.assertEqual(percentile([7], 0.5), 7)
        self.assertEqual(percentile([1, 2, 3, 4, 5], 0.5), 3)  # rank ceil(2.5) = 3, not banker's rounding

    def test_only_dev_repositories_are_ever_measured(self) -> None:
        split = {"repos": [{"full_name": "a/a", "split": "dev"}, {"full_name": "b/b", "split": "heldout"}]}
        self.assertEqual([r["full_name"] for r in dev_repos(split)], ["a/a"])

    def test_alias_sites_are_counted_for_a_reexported_function(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel, text in FILES.items():
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                (root / rel).write_text(text, encoding="utf-8")
            r = measure_repo(root, sorted(FILES))
        # `make` is reachable as `build` (pkg/__init__) and `b` (app.py): 1 + 3 alias-named sites (import binding + 2 calls).
        self.assertGreaterEqual(r["alias_sites"], 4)
        s = summarize([r])
        self.assertEqual(s["max_candidates"], 150)
        self.assertEqual(sum(v["declarations"] for v in s["strata"].values()), sum(len(v) for v in r["k_by_stratum"].values()))

    def test_summary_reports_over_cap_share_and_percentiles(self) -> None:
        per = {"k_by_stratum": {"function": [0, 1, 2, 200]}, "over_cap": {"function": 1}, "alias_sites": 0, "pruned_out_of_scope": 5}
        s = summarize([per])["strata"]["function"]
        self.assertEqual((s["declarations"], s["zero_candidates"], s["over_cap"], s["over_cap_share"], s["max"]), (4, 1, 1, 0.25, 200))
        self.assertEqual(summarize([per])["pruned_out_of_scope"], 5)


if __name__ == "__main__":
    unittest.main()
