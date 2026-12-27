"""Offline fake-git regression: the snapshot-drift branch of orchestrate.aggregate (a final source read that names another commit)."""

from __future__ import annotations

import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import orchestrate as oc  # noqa: E402
import propagation as p  # noqa: E402
import test_propagation as tp  # noqa: E402

TARGETS = ("mvp-2.0", "mvp-2.1", "mvp-3.0")
SRC, MOVED, UP = "a" * 40, "f" * 40, "b" * 40
TIPS = {"mvp-2.0": "2" * 40, "mvp-2.1": "3" * 40, "mvp-3.0": "4" * 40}


class Runner:
    """A read-only git double. Every target already contains the source tip; the third read of the source ref (detect, wave tip, final
    re-read) names `final` instead of the source tip when it is set."""

    def __init__(self, final=None):
        self.final, self.reads, self.seen = final, 0, []

    def __call__(self, argv, **kw):
        args = tuple(argv[3:])
        self.seen.append(args)
        if args[0] == "merge-base":
            return subprocess.CompletedProcess(argv, 0, "", "")
        assert args[0] == "rev-parse", args
        ref = args[-1].split("^")[0].removeprefix("origin/")
        if ref == "mvp-1.1":
            self.reads += 1
            sha = self.final if (self.final and self.reads == 3) else SRC
        else:
            sha = TIPS[ref]
        return subprocess.CompletedProcess(argv, 0, sha + "\n", "")


def evidence(target: str) -> dict:
    tip = TIPS[target]
    return {
        "version": target[4:],
        "branch": target,
        "candidate": tip,
        "branch_tip": tip,
        "holds": [],
        "upstream": {"released": True, "final_commit": UP},
        "contains": {"upstream": UP, "candidate": tip, "ancestor": True},
        "ledger_sync": {"upstream": UP, "candidate": tip},
        "required_items": ["tests"],
        "official_rows": [],
        "revalidation": {"tests": {"candidate": tip, "status": "PASS"}},
    }


def aggregate(runner: Runner, **kw) -> dict:
    policies = {t: {"required_items": ["tests"], "official_rows": []} for t in TARGETS}
    return oc.aggregate(
        p.ReadOnlyGit("/nonexistent-repo", runner=runner),
        tp.DAG_TEXT,
        "mvp-1.1",
        {t: evidence(t) for t in TARGETS},
        policies=policies,
        **kw,
    )


class SourceDriftOnTheFinalRead(unittest.TestCase):
    def test_a_same_source_final_read_is_release_ready_control(self):
        out = aggregate(Runner())
        self.assertEqual(
            (out["status"], out["release_entry"], [r["release_entry"] for r in out["targets"]]), (oc.NOOP, "DONE", ["DONE"] * 3)
        )

    def test_a_different_source_on_the_final_read_blocks_the_release_entry_despite_valid_evidence(self):
        runner = Runner(final=MOVED)
        out = aggregate(runner)
        self.assertEqual((out["status"], out["release_entry"], out["source_tip"], out["writes"]), (oc.BLOCKED, "BLOCKED", SRC, []))
        self.assertIn("snapshot drift", " ".join(out["reasons"]))
        self.assertEqual(
            [r["release_entry"] for r in out["targets"]], ["DONE"] * 3
        )  # kept as diagnostics of an invalid snapshot, not as readiness
        self.assertTrue(all(a[0] in p.ReadOnlyGit.ALLOWED for a in runner.seen))

    def test_holds_stay_on_the_rows_when_the_snapshot_drifted(self):
        out = aggregate(Runner(final=MOVED), labels={"mvp-2.1": ["sync:hold"]})
        by = {r["target"]: r for r in out["targets"]}
        self.assertEqual(
            (out["status"], out["release_entry"], by["mvp-2.1"]["holds"], by["mvp-2.1"]["status"]),
            (oc.BLOCKED, "BLOCKED", ["sync:hold"], oc.HOLD),
        )


if __name__ == "__main__":
    unittest.main()
