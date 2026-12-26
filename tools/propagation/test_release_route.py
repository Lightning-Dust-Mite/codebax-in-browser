"""Offline tests of the per-version route resolution: the real docs/engineering/VERSION-DAG.md text and synthetic variants of it, plain data
only, no git, no network, nothing written or deleted."""

from __future__ import annotations

import ast
import dataclasses
import os
import sys
import unittest
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402
import release_route as rr  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
with open(os.path.join(REPO_ROOT, "docs", "engineering", "VERSION-DAG.md"), encoding="utf-8") as _fh:
    DAG = _fh.read()


def with_field(dag: str, node: str, field: str, value: str) -> str:
    """The DAG text with one `field: value` line of one node replaced (the line must exist inside that node's block)."""
    out, inside, hit = [], False, False
    for line in dag.split("\n"):
        if line.startswith(f"  {node}:"):
            inside = True
        elif inside and line.startswith("  ") and not line.startswith("    "):
            inside = False
        if inside and line.startswith(f"    {field}:") and not hit:
            comment = line.split("#", 1)[1] if "#" in line else ""
            line = f"    {field}: {value}" + (f"   #{comment}" if comment else "")
            hit = True
        out.append(line)
    assert hit, (node, field)
    return "\n".join(out)


def versions(res) -> tuple:
    """The allow-list as a tuple; a Refused is an empty list for the membership checks of these tests."""
    return () if isinstance(res, rr.Refused) else res


def route(target: Any, source: Any, dag: Any = DAG):
    return rr.resolve_route(dag, target, source)


def why(res) -> str:
    return res.reason if isinstance(res, rr.Refused) else ""


def refused(res) -> bool:
    return isinstance(res, rr.Refused)


class RegisteredRoutes(unittest.TestCase):
    """The real registered classes: mvp-1.0 baseline (main), mvp-1.1 from 1.0, mvp-2.0/2.1/3.0 from 1.1, and the 1.2 candidate."""

    def test_the_registered_table_is_exactly_this_and_a_change_forces_a_review(self):
        dag = p.parse_dag(DAG)
        table = {name: (spec["source_branch"], spec["branch_exists"]) for name, spec in dag.items()}
        self.assertEqual(
            table,
            {
                "mvp-1.0": ("main", False),
                "mvp-1.1": ("mvp-1.0", True),
                "mvp-1.2": ("mvp-1.1", False),
                "mvp-2.0": ("mvp-1.1", True),
                "mvp-2.1": ("mvp-1.1", True),
                "mvp-3.0": ("mvp-1.1", True),
            },
        )

    def test_the_sync_routes_resolve_with_their_registered_source_only(self):
        for target, source in (("mvp-1.1", "mvp-1.0"), ("mvp-2.0", "mvp-1.1"), ("mvp-2.1", "mvp-1.1"), ("mvp-3.0", "mvp-1.1")):
            r = route(target, source)
            self.assertEqual(r, rr.Route(target[4:], target, source, rr.SYNC, True), target)

    def test_a_registered_branch_with_any_other_source_is_refused(self):
        for target in ("mvp-1.1", "mvp-2.0", "mvp-2.1", "mvp-3.0"):
            for source in ("main", "mvp-1.0", "mvp-1.1", "mvp-1.2", "mvp-2.0", "mvp-2.1", "mvp-3.0", "mvp-9.9", ""):
                if (target, source) in (("mvp-1.1", "mvp-1.0"), ("mvp-2.0", "mvp-1.1"), ("mvp-2.1", "mvp-1.1"), ("mvp-3.0", "mvp-1.1")):
                    continue
                self.assertTrue(refused(route(target, source)), (target, source))

    def test_the_candidate_1_2_has_no_branch_and_is_never_a_target(self):
        res = route("mvp-1.2", "mvp-1.1")
        self.assertTrue(refused(res))
        self.assertIn("no branch yet", res.reason)  # type: ignore[union-attr]
        for source in ("main", "mvp-1.0", "mvp-1.2"):
            self.assertTrue(refused(route("mvp-1.2", source)), source)
        self.assertNotIn("1.2", versions(rr.allowed_versions(DAG, "mvp-1.1")))

    def test_the_1_0_baseline_is_an_evidence_prerequisite_not_a_merge_route(self):
        r = route("mvp-1.0", "main")
        assert isinstance(r, rr.Route)
        self.assertEqual((r.kind, r.merge_route, r.source_branch), (rr.BASELINE, False, "main"))
        self.assertIn("evidence", r.prerequisite)
        for source in ("mvp-1.0", "mvp-1.1", "mvp-1.2", "mvp-2.0", "master", ""):
            self.assertTrue(refused(route("mvp-1.0", source)), source)
        for versions_ in (versions(rr.allowed_versions(DAG, "main")), versions(rr.allowed_versions(DAG, "mvp-1.0"))):
            self.assertNotIn("1.0", versions_)

    def test_only_sync_routes_are_merge_routes(self):
        merge = []
        for target in ("mvp-1.0", "mvp-1.1", "mvp-1.2", "mvp-2.0", "mvp-2.1", "mvp-3.0"):
            for source in ("main", "mvp-1.0", "mvp-1.1"):
                r = route(target, source)
                if isinstance(r, rr.Route) and r.merge_route:
                    merge.append((target, source))
        self.assertEqual(merge, [("mvp-1.1", "mvp-1.0"), ("mvp-2.0", "mvp-1.1"), ("mvp-2.1", "mvp-1.1"), ("mvp-3.0", "mvp-1.1")])


class AllowList(unittest.TestCase):
    def test_the_allow_list_is_derived_from_the_dag_per_source(self):
        self.assertEqual(rr.allowed_versions(DAG, "mvp-1.1"), ("2.0", "2.1", "3.0"))
        self.assertEqual(rr.allowed_versions(DAG, "mvp-1.0"), ("1.1",))
        for source in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            self.assertEqual(rr.allowed_versions(DAG, source), (), source)
        self.assertTrue(refused(rr.allowed_versions(DAG, "mvp-1.2")))  # a candidate is never a source

    def test_it_agrees_with_the_core_downstream_set(self):
        dag = p.parse_dag(DAG)
        for source in ("mvp-1.0", "mvp-1.1"):
            self.assertEqual(rr.allowed_versions(DAG, source), tuple(t[4:] for t in p.downstream_targets(dag, source)))

    def test_a_source_that_is_not_a_registered_version_branch_is_refused(self):
        for source in ("main", "master", "mvp-9.9", "origin/mvp-1.1", "mvp-1.1 ", "MVP-1.1", "", None, 5, ("mvp-1.1",)):
            self.assertTrue(refused(rr.allowed_versions(DAG, source)), repr(source))


class ProtectedAndMalformedTargets(unittest.TestCase):
    def test_no_protected_or_non_version_name_is_ever_a_target(self):
        for target in (
            "main",
            "master",
            "release/1.0",
            "release-1.1",
            "v1.0.0",
            "refs/tags/v1.0.0",
            "refs/heads/mvp-2.0",
            "origin/mvp-2.0",
            "mvp-2.0 ",
            " mvp-2.0",
            "mvp-2.0\\n",
            "MVP-2.0",
            "mvp-2",
            "mvp-2.0.1",
            "mvp-2.00",
            "mvp-9.9",
            "mvp-",
            "",
            "mvp-2.0/../main",
            "mvp-2.0;rm",
        ):
            self.assertTrue(refused(route(target, "mvp-1.1")), repr(target))

    def test_non_string_arguments_are_refused_not_raised(self):
        class S(str):
            pass

        for target, source in (
            (None, "mvp-1.1"),
            ("mvp-2.0", None),
            (5, 5),
            (("mvp-2.0",), "mvp-1.1"),
            (S("mvp-2.0"), "mvp-1.1"),
            ("mvp-2.0", S("mvp-1.1")),
        ):
            res = route(target, source)
            self.assertTrue(refused(res) or (isinstance(res, rr.Route) and type(target) is str and type(source) is str), (target, source))
        self.assertTrue(refused(route(S("mvp-2.0"), "mvp-1.1")))
        self.assertTrue(refused(route("mvp-2.0", S("mvp-1.1"))))


class TamperedOrBrokenDag(unittest.TestCase):
    def test_an_unreadable_dag_is_refused_naming_only_the_error_type(self):
        for text in (None, 5, "", "SECRET-TEXT no yaml here", "```yaml\nschema: 1\n```"):
            res = route("mvp-2.0", "mvp-1.1", text)
            self.assertTrue(refused(res), repr(text))
            self.assertNotIn("SECRET-TEXT", res.reason)  # type: ignore[union-attr]
            self.assertTrue(refused(rr.allowed_versions(text, "mvp-1.1")), repr(text))

    def test_a_dag_that_moves_a_branch_to_another_source_changes_the_answer(self):
        moved = with_field(DAG, "mvp-2.0", "source_branch", "mvp-1.0")
        self.assertNotEqual(moved, DAG)
        self.assertTrue(refused(route("mvp-2.0", "mvp-1.1", moved)))
        self.assertIsInstance(route("mvp-2.0", "mvp-1.0", moved), rr.Route)
        self.assertEqual(rr.allowed_versions(moved, "mvp-1.1"), ("2.1", "3.0"))

    def test_a_branch_that_does_not_exist_is_never_a_sync_target_even_with_its_registered_source(self):
        gone = with_field(DAG, "mvp-2.0", "branch_exists", "false")
        self.assertNotEqual(gone, DAG)
        self.assertNotIn("2.0", versions(rr.allowed_versions(gone, "mvp-1.1")))
        self.assertTrue(refused(route("mvp-2.0", "mvp-1.1", gone)))


class SourceSideGaps(unittest.TestCase):
    """A tampered DAG must not turn a candidate into a source or accept a self-edge, in the pair path and in the allow-list path."""

    def test_a_candidate_wired_as_a_source_is_refused_in_both_paths(self):
        wired = with_field(DAG, "mvp-2.0", "source_branch", "mvp-1.2")
        self.assertNotEqual(wired, DAG)
        res = route("mvp-2.0", "mvp-1.2", wired)
        self.assertTrue(refused(res))
        self.assertIn("candidate is never a source", why(res))
        allowed = rr.allowed_versions(wired, "mvp-1.2")
        self.assertTrue(refused(allowed))
        self.assertIn("candidate is never a source", why(allowed))
        # the genuine source's list drops the rewired branch, and its pair is refused too
        self.assertEqual(rr.allowed_versions(wired, "mvp-1.1"), ("2.1", "3.0"))
        self.assertTrue(refused(route("mvp-2.0", "mvp-1.1", wired)))

    def test_a_self_edge_is_refused_in_both_paths(self):
        selfish = with_field(DAG, "mvp-2.0", "source_branch", "mvp-2.0")
        self.assertNotEqual(selfish, DAG)
        res = route("mvp-2.0", "mvp-2.0", selfish)
        self.assertTrue(refused(res))
        self.assertIn("self-edge", why(res))
        allowed = rr.allowed_versions(selfish, "mvp-2.0")
        self.assertTrue(refused(allowed))
        self.assertIn("self-edge", why(allowed))
        self.assertTrue(refused(route("mvp-2.0", "mvp-1.1", selfish)))

    def test_a_self_edged_source_is_refused_as_a_source_in_both_paths(self):
        selfish = with_field(DAG, "mvp-1.1", "source_branch", "mvp-1.1")
        self.assertNotEqual(selfish, DAG)
        allowed = rr.allowed_versions(selfish, "mvp-1.1")
        self.assertTrue(refused(allowed))
        self.assertIn("self-edge", why(allowed))
        for target in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            res = route(target, "mvp-1.1", selfish)
            self.assertTrue(refused(res), target)
            self.assertIn("self-edge", why(res), target)

    def test_a_branch_that_is_not_there_yet_is_refused_as_a_source_even_when_registered(self):
        gone = with_field(DAG, "mvp-1.1", "branch_exists", "false")
        self.assertTrue(refused(rr.allowed_versions(gone, "mvp-1.1")))
        for target in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            self.assertTrue(refused(route(target, "mvp-1.1", gone)), target)

    def test_the_historical_mvp_1_0_checkpoint_stays_a_source_of_1_1_only(self):
        self.assertEqual(rr.allowed_versions(DAG, "mvp-1.0"), ("1.1",))
        self.assertIsInstance(route("mvp-1.1", "mvp-1.0"), rr.Route)
        # the exception is for that one node: another node without branch_exists is not an existing source
        other = with_field(DAG, "mvp-2.0", "branch_exists", "false")
        self.assertTrue(refused(rr.allowed_versions(other, "mvp-2.0")))
        # and it does not open a main route
        self.assertTrue(refused(route("mvp-1.1", "main")))
        self.assertTrue(refused(route("mvp-1.0", "mvp-1.0")))

    def test_every_pinned_positive_route_survives(self):
        for target, source in (("mvp-1.1", "mvp-1.0"), ("mvp-2.0", "mvp-1.1"), ("mvp-2.1", "mvp-1.1"), ("mvp-3.0", "mvp-1.1")):
            self.assertIsInstance(route(target, source), rr.Route, target)
        self.assertEqual(rr.allowed_versions(DAG, "mvp-1.1"), ("2.0", "2.1", "3.0"))
        base = route("mvp-1.0", "main")
        assert isinstance(base, rr.Route)
        self.assertEqual((base.kind, base.merge_route), (rr.BASELINE, False))


class Boundaries(unittest.TestCase):
    def test_the_module_imports_only_the_allowed_set_and_exposes_no_write(self):
        with open(rr.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module.split(".")[0])
        self.assertEqual(imported, {"__future__", "os", "re", "sys", "dataclasses", "propagation"})
        public = {n for n in dir(rr) if not n.startswith("_") and callable(getattr(rr, n))}  # functions and classes, not the SYNC constant
        for forbidden in ("merge", "push", "write", "sync", "tag", "release", "publish", "deploy"):
            self.assertFalse([n for n in public if n.lower() == forbidden], forbidden)

    def test_a_route_is_frozen_data_and_decides_nothing_by_itself(self):
        r = route("mvp-2.0", "mvp-1.1")
        assert isinstance(r, rr.Route)
        with self.assertRaises(dataclasses.FrozenInstanceError):
            r.merge_route = False  # type: ignore[misc]
        self.assertEqual(set(rr.Route.__dataclass_fields__), {"version", "branch", "source_branch", "kind", "merge_route", "prerequisite"})


if __name__ == "__main__":
    unittest.main()
