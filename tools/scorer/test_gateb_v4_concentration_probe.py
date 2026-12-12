import json
import os
import tempfile
import unittest

import gateb_v4_concentration_probe as cp
import power_analysis as pa


class Frames(unittest.TestCase):
    def test_ten_frames_at_target_pooled_rate_and_pinned_critical_count(self) -> None:
        frames = cp.frame_definitions()
        self.assertEqual(len(frames), 10)
        for f in frames:
            self.assertAlmostEqual(f["share"] * f["rate"], 0.01, places=12)
            self.assertLessEqual(f["rate"], 1.0)
        self.assertEqual(pa.critical_count(2500, cp.ALPHA, 0.01 / 10), 37)  # pinned in the DRAFT note


class Decide(unittest.TestCase):
    def test_zero_error_sample_passes_all_rules_and_bad_sample_none(self) -> None:
        sym = [(3, 3)] * 600
        repo = [(180, 180)] * 10
        self.assertEqual(cp.decide(sym, repo, 1000, 1), {"m1": True, "m2": True, "v3": True})
        bad = [(1, 3)] * 600
        self.assertEqual(cp.decide(bad, [(200, 600)] * 10, 1000, 1), {"m1": False, "m2": False, "v3": False})

    def test_empty_trials_fail(self) -> None:
        self.assertEqual(cp.decide([(0, 0)], [(0, 0)], 20, 1), dict.fromkeys(cp.RULES, False))

    def test_m2_cap_never_passes_what_m1_rejects_and_can_reject_what_m1_passes(self) -> None:
        sym = [(3, 3)] * 300
        repo = [(450, 450), (450, 450)]  # two repositories: tiny R_eff, the cap binds
        res = cp.decide(sym, repo, 1000, 1)
        self.assertTrue(res["m1"])
        self.assertFalse(res["m2"])


class Runners(unittest.TestCase):
    def test_run_frame_is_deterministic_and_counts_bounded(self) -> None:
        a = cp.run_frame(("rank18", 2, 20, 7))
        b = cp.run_frame(("rank18", 2, 20, 7))
        self.assertEqual(a, b)
        self.assertEqual(set(a["passes"]), set(cp.RULES))
        self.assertTrue(all(0 <= v <= 2 for v in a["passes"].values()))

    def test_run_power_shape(self) -> None:
        r = cp.run_power((0.05, 2, 20, 7))
        self.assertEqual(r["reps"], 2)
        self.assertEqual(set(r["lower99"]), set(cp.RULES))


class Assess(unittest.TestCase):
    def _frames(self, m1: int, v3: int = 0) -> list[dict[str, object]]:
        return [{"label": "a", "passes": {"m1": m1, "m2": 0, "v3": v3}}]

    def test_outcomes_form_a_partition(self) -> None:
        good = [{"lower99": {"m1": 0.9, "m2": 0.9, "v3": 0.0}}]
        low = [{"lower99": {"m1": 0.5, "m2": 0.5, "v3": 0.0}}]
        m1_only_ok = [{"lower99": {"m1": 0.9, "m2": 0.5, "v3": 0.0}}]
        o = lambda frames, power: cp.assess(frames, power, 2500)["outcome"]  # noqa: E731
        self.assertEqual(o(self._frames(0), good), "O1_m1_adequate")
        self.assertEqual(o(self._frames(37), good), "O2_only_m2_satisfies_founder_claim_scope")
        self.assertEqual(o(self._frames(0, v3=1), good), "O4_harness_fault")
        self.assertEqual(o(self._frames(0), low), "O5_power_shortfall_apply_C5")
        self.assertEqual(o(self._frames(37), m1_only_ok), "O5_power_shortfall_apply_C5")  # m2 clears frames, fails power
        both_fail = [{"label": "a", "passes": {"m1": 40, "m2": 40, "v3": 0}}]
        self.assertEqual(o(both_fail, good), "O3_concentration_failure_apply_C1_new_seed")
        self.assertEqual(cp.assess(self._frames(36), good, 2500)["frames_failed"]["m1"], [])


class Cli(unittest.TestCase):
    def test_cli_writes_json_with_expected_fields(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "probe.json")
            rc = cp.main(["--reps", "1", "--power-reps", "0", "--procs", "1", "--resamples", "20", "--out", out])
            self.assertEqual(rc, 0)
            with open(out, encoding="utf-8") as fh:
                data = json.load(fh)
        self.assertEqual(data["seed"], 20261212)
        self.assertEqual(len(data["frames"]), 10)
        self.assertIn("assessment", data)


if __name__ == "__main__":
    unittest.main()
