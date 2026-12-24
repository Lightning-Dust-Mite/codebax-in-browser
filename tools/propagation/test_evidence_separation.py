"""Offline tests for evidence_separation.py: CI, fixtures, shadow and Decision N evidence never satisfy rows 42-5, 42-7, 42-9."""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import evidence_separation as es  # noqa: E402


def official(**kw) -> dict:
    e = {"source": "official-run", "result": "pass", "pin_active": True, "run_id": "run-1", "cycles": 100}
    e.update(kw)
    return e


class OfficialRows(unittest.TestCase):
    def test_only_an_official_run_under_an_active_pin_passes(self):
        for row in sorted(es.OFFICIAL_ROWS):
            self.assertEqual(es.accept(row, official()).status, es.PASS, row)

    def test_a_ci_fixture_shadow_or_decision_n_pass_is_never_a_result(self):
        for source in ("ci", "fixture", "shadow", "decision-n", "synthetic", "unit-test", "unknown", "", None, 5):
            for row in sorted(es.OFFICIAL_ROWS):
                v = es.accept(row, official(source=source))
                self.assertEqual(v.status, es.NOT_RUN, f"{row} {source!r}")

    def test_an_official_run_without_an_authorized_active_pin_is_not_run(self):
        for pin in (False, None, "true", 1, "yes"):
            self.assertEqual(es.accept("42-9", official(pin_active=pin)).status, es.NOT_RUN, repr(pin))
        rec = official()
        del rec["pin_active"]
        self.assertEqual(es.accept("42-9", rec).status, es.NOT_RUN)

    def test_an_official_failure_is_a_fail_never_downgraded(self):
        self.assertEqual(es.accept("42-5", official(result="fail")).status, es.FAIL)

    def test_a_claimed_official_run_without_proof_is_not_verified(self):
        for run_id in (None, "", "   ", 7):
            self.assertEqual(es.accept("42-7", official(run_id=run_id)).status, es.NOT_VERIFIED, repr(run_id))
        for result in (None, "", "PASS", "ok", True):
            self.assertEqual(es.accept("42-7", official(result=result)).status, es.NOT_VERIFIED, repr(result))

    def test_a_row_outside_the_official_set_is_never_passed(self):
        for row in ("42-1", "42-10", "", None, 5, ["42-5"]):
            self.assertEqual(es.accept(row, official()).status, es.NOT_VERIFIED, repr(row))

    def test_no_evidence_or_a_malformed_record_is_never_a_pass(self):
        for bad in (None, [], "x", 3):
            self.assertEqual(es.accept("42-5", bad).status, es.NOT_RUN, repr(bad))

    def test_statuses_stay_distinct(self):
        self.assertEqual(len(set(es.STATUSES)), 4)


class RowMap(unittest.TestCase):
    def test_a_ci_only_map_leaves_every_official_row_not_run(self):
        claimed = {row: official(source="ci") for row in es.OFFICIAL_ROWS}
        verdicts = es.only_official_results(claimed)
        self.assertEqual(set(verdicts), set(es.OFFICIAL_ROWS))
        self.assertTrue(all(v.status == es.NOT_RUN for v in verdicts.values()))

    def test_a_missing_row_is_not_run_and_rows_are_independent(self):
        verdicts = es.only_official_results({"42-5": official()})
        self.assertEqual((verdicts["42-5"].status, verdicts["42-7"].status, verdicts["42-9"].status), (es.PASS, es.NOT_RUN, es.NOT_RUN))

    def test_an_extra_non_official_row_is_ignored(self):
        self.assertEqual(set(es.only_official_results({"42-1": official()})), set(es.OFFICIAL_ROWS))


class Purity(unittest.TestCase):
    def test_the_module_has_no_io_network_or_process_imports(self):
        with open(es.__file__, encoding="utf-8") as fh:
            src = fh.read()
        for banned in ("import os", "import subprocess", "import socket", "import urllib", "import http", "open("):
            self.assertNotIn(banned, src, banned)


if __name__ == "__main__":
    unittest.main()
