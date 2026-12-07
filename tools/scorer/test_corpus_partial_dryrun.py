import json
import unittest
from pathlib import Path

from corpus_partial_dryrun import BANNER, run
from corpus_partial_score import SYNTHETIC_VERDICT

ROOT = Path(__file__).resolve().parents[2]


class DryRun(unittest.TestCase):
    def test_is_labelled_synthetic_and_never_a_verdict(self) -> None:
        r = run()
        self.assertTrue(r["synthetic"])
        self.assertEqual(r["banner"], BANNER)
        self.assertEqual(r["heldout_stand_in"]["verdict"], SYNTHETIC_VERDICT)
        self.assertIsNone(r["heldout_stand_in"]["definition_precision"]["strongest_claim"])
        self.assertNotIn(r["heldout_stand_in"]["verdict"], ("PASS", "NOT_VERIFIED"))

    def test_exercises_abstention_error_and_reference_paths(self) -> None:
        h = run()["heldout_stand_in"]
        self.assertGreater(h["counts"]["abstained"], 0)
        self.assertGreater(h["counts"]["wrong"], 0)
        self.assertEqual(h["reference_precision"]["status"], "NOT_RUN")
        self.assertEqual(h["reference_recall"]["status"], "NOT_RUN")
        self.assertNotIn("verdict", run()["fixture_stratum"])

    def test_committed_output_matches_the_code(self) -> None:
        committed = json.loads((ROOT / "corpus/partial/synthetic-dry-run.json").read_text(encoding="utf-8"))
        self.assertEqual(json.loads(json.dumps(run())), committed)


if __name__ == "__main__":
    unittest.main()
