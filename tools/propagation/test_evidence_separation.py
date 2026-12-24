"""Offline tests for evidence_separation.py: classification only; CI, fixture, shadow and Decision N evidence is never a candidate."""

from __future__ import annotations

import ast
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import evidence_separation as es  # noqa: E402


def official(for_row: str = "42-5", **kw) -> dict:
    e = {"row": for_row, "source": "official-run", "result": "pass", "pin_active": True, "run_id": "run-1", "cycles": 100}
    e.update(kw)
    return e


class Forged(str):
    """A str whose comparisons lie: equal to everything, never unequal."""

    def __eq__(self, other: object) -> bool:
        return True

    def __ne__(self, other: object) -> bool:
        return False

    __hash__ = str.__hash__


class OfficialRows(unittest.TestCase):
    def test_only_an_official_run_under_an_active_pin_is_a_candidate(self):
        for row in sorted(es.OFFICIAL_ROWS):
            self.assertEqual(es.classify(row, official(row)).status, es.OFFICIAL_CANDIDATE, row)

    def test_a_ci_fixture_shadow_or_decision_n_claim_is_never_a_candidate(self):
        for source in ("ci", "fixture", "shadow", "decision-n", "synthetic", "unit-test", "unknown", "", None, 5):
            for row in sorted(es.OFFICIAL_ROWS):
                v = es.classify(row, official(row, source=source))
                self.assertEqual(v.status, es.NOT_RUN, f"{row} {source!r}")

    def test_an_official_run_without_an_authorized_active_pin_is_not_run(self):
        for pin in (False, None, "true", 1, "yes"):
            self.assertEqual(es.classify("42-5", official(pin_active=pin)).status, es.NOT_RUN, repr(pin))
        rec = official()
        del rec["pin_active"]
        self.assertEqual(es.classify("42-5", rec).status, es.NOT_RUN)

    def test_an_official_failure_is_a_fail_never_downgraded(self):
        self.assertEqual(es.classify("42-5", official(result="fail")).status, es.FAIL)

    def test_a_claimed_official_run_without_proof_is_not_verified(self):
        for run_id in (None, "", "   ", 7):
            self.assertEqual(es.classify("42-7", official("42-7", run_id=run_id)).status, es.NOT_VERIFIED, repr(run_id))
        for result in (None, "", "PASS", "ok", True):
            self.assertEqual(es.classify("42-7", official("42-7", result=result)).status, es.NOT_VERIFIED, repr(result))

    def test_a_row_outside_the_official_set_is_never_a_candidate(self):
        for row in ("42-1", "42-10", "", None, 5, ["42-5"]):
            self.assertEqual(es.classify(row, official()).status, es.NOT_VERIFIED, repr(row))

    def test_no_evidence_or_a_malformed_record_is_never_a_candidate(self):
        for bad in (None, [], "x", 3):
            self.assertEqual(es.classify("42-5", bad).status, es.NOT_RUN, repr(bad))

    def test_statuses_stay_distinct(self):
        self.assertEqual(len(set(es.STATUSES)), 4)


class NotAcceptance(unittest.TestCase):
    def test_no_input_ever_yields_a_row_pass(self):
        self.assertNotIn("PASS", es.STATUSES)
        self.assertFalse(hasattr(es, "PASS"))
        self.assertFalse(hasattr(es, "accept"))
        cases = [official(r, **kw) for r in sorted(es.OFFICIAL_ROWS) for kw in ({}, {"cycles": 1}, {"cycles": 100}, {"result": "pass"})]
        for rec in cases:
            self.assertNotEqual(es.classify(rec["row"], rec).status, "PASS")

    def test_an_official_candidate_carries_no_acceptance_for_42_7_or_42_9_with_incomplete_evidence(self):
        # the helper cannot see navigation counts or the 42-9 growth parameter, so a candidate is not a result, whatever cycles says
        for row in ("42-7", "42-9"):
            for kw in ({}, {"cycles": 0}, {"cycles": 99}, {"cycles": None}, {"cycles": "100"}):
                v = es.classify(row, official(row, **kw))
                self.assertEqual(v.status, es.OFFICIAL_CANDIDATE, f"{row} {kw}")
                self.assertIn("acceptance is decided elsewhere", v.reason)

    def test_cycles_is_never_read_so_an_omitted_field_classifies_like_any_value(self):
        for row in ("42-7", "42-9"):
            omitted = official(row)
            del omitted["cycles"]  # the helper's default record carries cycles=100: remove it explicitly
            self.assertNotIn("cycles", omitted)
            self.assertEqual(es.classify(row, omitted).status, es.OFFICIAL_CANDIDATE, row)
            self.assertEqual(es.classify(row, omitted), es.classify(row, official(row, cycles=0)), row)

    def test_the_module_states_that_it_is_not_row_acceptance(self):
        self.assertIn("NOT ROW ACCEPTANCE", es.__doc__)
        self.assertIn("100 navigations", es.__doc__)
        self.assertIn("growth parameter", es.__doc__)


class Binding(unittest.TestCase):
    def test_one_record_proves_one_row_only(self):
        record = official("42-5")
        self.assertEqual([es.classify(r, record).status for r in ("42-5", "42-7", "42-9")], [es.OFFICIAL_CANDIDATE, es.NOT_RUN, es.NOT_RUN])
        shared = {row: record for row in es.OFFICIAL_ROWS}
        verdicts = es.classify_rows(shared)
        self.assertEqual(sorted(r for r, v in verdicts.items() if v.status == es.OFFICIAL_CANDIDATE), ["42-5"])

    def test_a_missing_or_non_text_row_binding_is_not_run(self):
        for bound in (None, "", 5, ["42-5"], "42-7"):
            self.assertEqual(es.classify("42-5", official("42-5", row=bound)).status, es.NOT_RUN, repr(bound))


class ForgedText(unittest.TestCase):
    def test_a_str_subclass_with_forged_comparisons_never_passes(self):
        for field_name in ("source", "result", "run_id", "row"):
            rec = official("42-5", **{field_name: Forged("x")})
            self.assertNotEqual(es.classify("42-5", rec).status, es.OFFICIAL_CANDIDATE, field_name)
        self.assertEqual(es.classify("42-5", official("42-5", source=Forged("ci"))).status, es.NOT_RUN)

    def test_a_forged_result_cannot_turn_a_failure_into_a_pass(self):
        self.assertEqual(es.classify("42-5", official("42-5", result=Forged("fail"))).status, es.NOT_VERIFIED)

    def test_a_forged_row_argument_is_refused(self):
        self.assertEqual(es.classify(Forged("42-5"), official("42-5")).status, es.NOT_VERIFIED)

    def test_an_unhashable_source_is_not_run_not_an_error(self):
        for source in ([], {}, ["official-run"]):
            self.assertEqual(es.classify("42-5", official("42-5", source=source)).status, es.NOT_RUN, repr(source))


class RowMap(unittest.TestCase):
    def test_a_non_mapping_evidence_map_is_all_not_run(self):
        for bad in (None, [], "x", 3):
            verdicts = es.classify_rows(bad)
            self.assertTrue(all(v.status == es.NOT_RUN for v in verdicts.values()), repr(bad))

    def test_a_ci_only_map_leaves_every_official_row_not_run(self):
        claimed = {row: official(row, source="ci") for row in es.OFFICIAL_ROWS}
        verdicts = es.classify_rows(claimed)
        self.assertEqual(set(verdicts), set(es.OFFICIAL_ROWS))
        self.assertTrue(all(v.status == es.NOT_RUN for v in verdicts.values()))

    def test_a_missing_row_is_not_run_and_rows_are_independent(self):
        verdicts = es.classify_rows({"42-5": official("42-5")})
        self.assertEqual(
            (verdicts["42-5"].status, verdicts["42-7"].status, verdicts["42-9"].status), (es.OFFICIAL_CANDIDATE, es.NOT_RUN, es.NOT_RUN)
        )

    def test_an_extra_non_official_row_is_ignored(self):
        self.assertEqual(set(es.classify_rows({"42-1": official()})), set(es.OFFICIAL_ROWS))


class Purity(unittest.TestCase):
    def test_the_module_imports_only_the_standard_typing_helpers(self):
        with open(es.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                imported.add(node.module or "")
        self.assertEqual(imported, {"__future__", "collections.abc", "typing"})
        calls = {n.func.id for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
        self.assertFalse(calls & {"open", "exec", "eval", "__import__", "compile", "input"}, calls)

    def test_classify_does_not_modify_the_evidence(self):
        record = official("42-5")
        before = dict(record)
        es.classify("42-5", record)
        self.assertEqual(record, before)


if __name__ == "__main__":
    unittest.main()
