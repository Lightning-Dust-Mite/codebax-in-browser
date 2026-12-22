"""Regression tests of the campaign dispatcher (CIB-57): a fake clock, fake process table, injected filesystem existence and a tmp lane
home. No heavy workload is started, no real process is signalled, nothing sleeps, nothing under ~/.cache or ~/lightning-dust-mite is
read or written."""

import contextlib
import io
import json
import os
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from typing import Any
from unittest import mock

import dispatch
import host_guard
import lane
from campaign_resume import resume_prompt, run, write_marker
from dispatch import (
    ACTIVE,
    BLOCKED_EXTERNAL,
    COMPLETE,
    WAITING,
    Context,
    Env,
    FileLane,
    Paths,
    check_watcher,
    consume,
    derive_campaign_status,
    discover,
    load_all,
    load_registry,
    merge_tasks,
    select_tasks,
    sync,
    validate_registry,
)
from test_lane import FakeClock, FakeLauncher, FakeProcs

NOW = 1_000_000.0
SEED = dispatch.DEFAULT_REGISTRY
LDM = "/srv/ldm"
# The lane registration of the in-flight Gate B job as read from the lane's jobs.json on 2026-12-09 (definition fields only; the host
# path prefix is replaced by the injected {LDM}).
LIVE_GATEB = {
    "argv": [
        "env",
        "PYTHONPATH=.",
        "python3",
        "sim_run.py",
        "run",
        "--admission",
        "--procs",
        "4",
        "--max-minutes",
        "{minutes}",
        "--results-dir",
        f"{LDM}/cbx-gateb-v3-simrun/corpus/v3/sim-results",
    ],
    "cwd": f"{LDM}/cbx-gateb-v3-simrun-fast/tools/scorer",
    "weight": "heavy",
    "priority": "batch",
    "window_min": 60.0,
    "grace_min": 15.0,
    "units": 0,
    "refused_rcs": [3],
    "max_failures": 3,
    "done_check": [
        "PYTHONPATH=.",
        "python3",
        "sim_run.py",
        "status",
        "--results-dir",
        f"{LDM}/cbx-gateb-v3-simrun/corpus/v3/sim-results",
        "|",
        "grep",
        "-E",
        "^replicates done",
        "|",
        "awk",
        '{split($3,a,"/"); exit (a[1]==a[2]) ? 0 : 1}',
    ],
}

FIXED_GATEB_DONE_CHECK = [
    "sh",
    "-c",
    'PYTHONPATH=. python3 sim_run.py status --results-dir "$1" | awk '
    "'/^replicates done/{c++; l=$0} END{if(c!=1 || l !~ "
    "/^replicates done (0|[1-9][0-9]*)\\/[1-9][0-9]*(; cpu hours so far [0-9]+(\\.[0-9]+)?)?$/) exit 1; "
    'split(l,f," "); split(f[3],a,"/"); exit (a[1]+0==a[2]+0) ? 0 : 1}\'',
    "sh",
    f"{LDM}/cbx-gateb-v3-simrun/corpus/v3/sim-results",
]

# The shape of a real `sim_run.py status` (read-only capture, 2026-12-09, home paths not present in it): header lines, one line per
# cell, one line per check, the run log, then `replicates done D/T; cpu hours so far N` and a trailing `remaining ...` line.
REAL_STATUS_HEAD = (
    "state revision 297684b08811cc3bf8b0793c84dceb3ddefc2a79; this code 297684b08811cc3bf8b0793c84dceb3ddefc2a79\n"
    "revision change 9934acf148728f846317e11c73061fa10bcb63ee -> 297684b08811cc3bf8b0793c84dceb3ddefc2a79\n"
    "V1|k5|rs0.1|rr0|f0.2: 2000/2000 (100.0%) fast 2.49 s/rep, reference 9.37 s/rep\n"
    "V1|k5|rs0.1|rr0|f0.9: 2000/2000 (100.0%) fast 5.82 s/rep\n"
    "V2|rs0.1|f0.9|err0.01|rr0: 7500/10000 (75.0%) fast 1.22 s/rep\n"
    "V2|rs0.3|f0.9|err0.005|rr0: 1000/10000 (10.0%) fast 1.24 s/rep\n"
    "V1: 32000/32000 replicates; reference 9.37 s/rep, fast 3.49 s/rep; speedup 2.68x\n"
    "V2: 56750/80000 replicates; reference n/a s/rep, fast 0.69 s/rep; speedup n/a (needs both engines on this check)\n"
    "V3b: 0/6000 replicates; reference n/a s/rep, fast n/a s/rep; speedup n/a (needs both engines on this check)\n"
    "V8: 0/4000 replicates; reference n/a s/rep, fast n/a s/rep; speedup n/a (needs both engines on this check)\n"
    "run 2026-12-08T13:15:48Z fast procs 4 rev 297684b0: 176 chunks, 4400 replicates, 4332 replicates per wall hour\n"
    "run 2026-12-08T22:34:50Z fast procs 4 rev 297684b0: 57 chunks, 14250 replicates, 13277 replicates per wall hour\n"
)
REAL_STATUS_TAIL = "remaining at the measured rates (checks without a rate excluded): 4.5 CPU hours\n"


def real_status(done: int, total: int) -> str:
    return f"{REAL_STATUS_HEAD}replicates done {done}/{total}; cpu hours so far 44.92\n{REAL_STATUS_TAIL}"


def workload(wid: str, **kw: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": wid,
        "version": "MVP1.0",
        "argv": ["fake", wid, "{minutes}"],
        "cwd": "{REPO}",
        "weight": "heavy",
        "priority": "batch",
        "window_min": 30,
        "grace_min": 5,
        "refused_rcs": [],
        "max_failures": 3,
        "done_check": ["true"],
        "requires_decisions": [],
        "requires_files": [],
        "requires_env": [],
        "on_done": [],
    }
    return {**base, **kw}


def registry_of(*items: dict[str, Any]) -> dict[str, Any]:
    reg = {"schema_version": 1, "workloads": list(items)}
    assert not validate_registry(reg).errors, validate_registry(reg).errors
    return reg


class Base(unittest.TestCase):
    """A tmp campaign dir, a tmp lane home (the lane's default home is patched so nothing can reach the real one) and a fake host."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.camp = self.root / "camp"
        self.camp.mkdir()
        self.lane_home = self.root / "lane"
        for patcher in (
            mock.patch.object(lane, "DEFAULT_HOME", self.lane_home),
            mock.patch.dict(os.environ, {lane.HOME_ENV: str(self.lane_home)}),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.existing: set[str] = set()
        self.environ: dict[str, str] = {}
        self.env = Env(
            ldm=Path(LDM), repo=self.root / "repo", home=self.root / "home", environ=self.environ, exists=self.existing.__contains__
        )
        self.store = FileLane(self.lane_home)
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def ctx(self, **kw: Any) -> Context:
        return Context(env=self.env, now=NOW, **{"current_version": "MVP1.0", **kw})

    def write(self, name: str, obj: Any) -> Path:
        p = self.camp / name
        p.write_text(json.dumps(obj), encoding="utf-8")
        return p

    def paths(self, registry: dict[str, Any]) -> Paths:
        reg = self.root / "reg.json"
        reg.write_text(json.dumps(registry), encoding="utf-8")
        return Paths(campaign=self.camp, registry=reg, lane_home=self.lane_home)

    def resolve_decision(self, did: str) -> None:
        self.write(
            "DISPATCH-DECISIONS.json",
            {"decisions": {did: {"status": "resolved", "resolved_by": "founder", "source": "packet reply 2026-12-09"}}},
        )

    def lane_jobs(self) -> dict[str, Any]:
        return self.store.snapshot()["jobs"]


class RegistrySeed(Base):
    def test_seed_registry_validates_and_covers_the_real_heavy_workloads(self) -> None:
        reg = json.loads(SEED.read_text(encoding="utf-8"))
        v = validate_registry(reg)
        self.assertEqual(v.errors, [])
        ids = {w["id"] for w in reg["workloads"]}
        for needed in (
            "gateb-sim",
            "golden-typescript-g1",
            "golden-python-g1",
            "golden-python-live",
            "chrome-e2e-python",
            "firefox-e2e",
            "cold-click",
            "vitest-full",
            "mobile-g3",
        ):
            self.assertIn(needed, ids)

    def test_cancel_and_live_g2_workloads_are_registered_heavy_with_their_gates(self) -> None:
        by_id = {w["id"]: w for w in json.loads(SEED.read_text(encoding="utf-8"))["workloads"]}
        for wid in ("cib26-cancel-measure", "cib26-cancel-before-yield", "cib144-g2-live"):
            self.assertEqual(by_id[wid]["weight"], "heavy", wid)
        for wid in ("cib26-cancel-measure", "cib26-cancel-before-yield"):
            self.assertEqual(by_id[wid]["argv"][-1], "cancelLoad", wid)
            self.assertIn("CHROME_BIN", by_id[wid]["requires_env"], wid)
            self.assertEqual(by_id[wid]["requires_decisions"], [], wid)
        self.assertIn("--before-yield", by_id["cib26-cancel-before-yield"]["argv"])
        self.assertNotIn("--before-yield", by_id["cib26-cancel-measure"]["argv"])
        # Env-assigned ports (not --port flags) must be unique across the whole registry, including the golden --port ones.
        seen: dict[int, str] = {}
        for w in by_id.values():
            nums = [int(a.split("=", 1)[1]) for a in w["argv"] if a.startswith(("PORT=", "TLS_PORT=")) and a.split("=", 1)[1].isdigit()]
            for n in [*nums, *explicit_ports(w["argv"])]:
                self.assertNotIn(n, dispatch.FORBIDDEN_PORTS, w["id"])
                self.assertNotIn(n, seen, f"{w['id']} reuses port {n} of {seen.get(n)}")
                seen[n] = w["id"]
        # The live run spends the shared anonymous GitHub API budget: it needs the recorded approval and is one-shot.
        live = by_id["cib144-g2-live"]
        self.assertEqual(live["requires_decisions"], ["live-github-run-approved"])
        self.assertEqual(live["max_failures"], 1)

    def test_cib30_touch_ab_is_completed_paused_and_reported_done_not_blocked_once_its_marker_is_consumed(self) -> None:
        reg = load_registry(SEED)
        self.assertEqual(validate_registry(reg).errors, [])
        w = next(x for x in reg["workloads"] if x["id"] == "cib30-touch-ab")
        self.assertTrue(w["paused"])
        self.assertTrue(w["description"].startswith("COMPLETED 2026-12-20"))
        self.assertIn("do not resume", w["description"])
        # No browser or harness precondition remains: a finished workload must not show as a missing-precondition operator blocker.
        self.assertEqual((w["requires_files"], w["requires_env"]), ([], []))
        data = "{REPO}/docs/engineering/evidence/CIB-30/touch-ab-2026-12-17-data"
        self.assertEqual((w["argv"][-1], w["done_check"][-1]), (data, data))
        # The committed evidence satisfies the done check; it is run against a tmp copy of the six artifacts, no network, no Chrome.
        repo = self.root / "repo"
        out = repo / "docs/engineering/evidence/CIB-30/touch-ab-2026-12-17-data"
        out.mkdir(parents=True)
        env = Env(ldm=Path(LDM), repo=repo, home=self.root / "home", environ={})
        job = dispatch.build_job(w, env)
        self.assertEqual(job.done_check[-1], str(out))  # type: ignore[index]
        self.assertNotEqual(lane.system_probe(job.done_check, str(repo)), 0)  # type: ignore[arg-type]
        for i in range(1, 7):
            (out / f"run{i}.json").write_text(json.dumps({"outcome": "complete"}), encoding="utf-8")
        self.assertEqual(lane.system_probe(job.done_check, str(repo)), 0)  # type: ignore[arg-type]
        (out / "run4.json").write_text(json.dumps({"outcome": "invalid"}), encoding="utf-8")
        self.assertNotEqual(lane.system_probe(job.done_check, str(repo)), 0)  # type: ignore[arg-type]
        # Reporting: with the completion marker consumed it is in ctx.done, ineligible and never (re)registered.
        write_marker(self.camp, "cib30-touch-ab", 0, now=NOW)
        p = self.paths(reg)
        ld = load_all(p, env, NOW + 1, self.store)
        before = {v.id: v for v in discover(ld.registry, ld.ctx)}["cib30-touch-ab"]
        self.assertTrue(before.eligible)  # no missing precondition: nothing left that makes it an operator blocker
        consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)
        ld = load_all(p, env, NOW + 2, self.store)
        self.assertIn("cib30-touch-ab", ld.ctx.done)
        after = {v.id: v for v in discover(ld.registry, ld.ctx)}["cib30-touch-ab"]
        self.assertFalse(after.eligible)
        self.assertTrue(any("already done" in r for r in after.reasons))
        self.assertNotIn("cib30-touch-ab", sync(ld.registry, ld.ctx, self.store, apply=True).registered)

    def test_gateb_entry_matches_the_live_registration_except_for_the_corrected_done_check(self) -> None:
        reg = load_registry(SEED)
        w = next(x for x in reg["workloads"] if x["id"] == "gateb-sim")
        got = asdict(dispatch.build_job(w, self.env))
        fields = {k: got[k] for k in dispatch.DRIFT_FIELDS}
        self.assertEqual({k: v for k, v in fields.items() if k != "done_check"}, {k: v for k, v in LIVE_GATEB.items() if k != "done_check"})
        self.assertEqual(fields["done_check"], FIXED_GATEB_DONE_CHECK)
        self.assertEqual((got["name"], got["blocked_by"], got["paused"]), ("gateb-sim", [], False))

    def test_gateb_done_check_runs_without_a_shell_in_the_caller_and_has_no_validate_warning(self) -> None:
        warnings = validate_registry(json.loads(SEED.read_text(encoding="utf-8"))).warnings
        self.assertEqual([w for w in warnings if "gateb-sim" in w], [])
        self.assertEqual(FIXED_GATEB_DONE_CHECK[:2], ["sh", "-c"])
        # The live (old) form is still flagged and still can never pass: the lane runs argv without a shell.
        old = validate_registry({"schema_version": 1, "workloads": [workload("gateb-sim", done_check=LIVE_GATEB["done_check"])]}).warnings
        self.assertTrue(any("WITHOUT a shell" in w for w in old))
        self.assertEqual(lane.system_probe(LIVE_GATEB["done_check"], str(self.root)), 1)  # type: ignore[arg-type]

    def test_gateb_done_check_exits_0_iff_replicates_done_equals_total(self) -> None:
        reg = load_registry(SEED)
        w = next(x for x in reg["workloads"] if x["id"] == "gateb-sim")
        env = Env(ldm=self.root, repo=self.root, home=self.root, environ={})
        argv = dispatch.build_job(w, env).done_check
        assert argv is not None
        cwd = self.root / "scorer"
        cwd.mkdir()
        cases = (
            (real_status(88750, 122000), 1),  # the real full output, incomplete (measured on the live run)
            (real_status(122000, 122000), 0),  # the same real output with done == total
            (real_status(0, 122000), 1),
            (real_status(122000, 122001), 1),
            (real_status(0, 0), 1),
            (real_status(122000, 122000) + "replicates done 1/2\n", 1),  # a second such line
            (REAL_STATUS_HEAD + REAL_STATUS_TAIL, 1),  # no done line at all
            ("replicates done 3/3; cpu hours so far 1.50\n", 0),  # the real `status` line
            ("replicates done 3/3\n", 0),
            ("replicates done 0/3; cpu hours so far 0.00\n", 1),
            ("replicates done 2/3; cpu hours so far 1.50\n", 1),
            ("something else\n", 1),
            ("", 1),
            ("replicates done\n", 1),  # no $3
            ("replicates done 0/0; cpu hours so far 0.00\n", 1),  # total 0
            ("replicates done 03/3; cpu hours so far 0.00\n", 1),  # leading zero
            ("replicates done 3/3 extra\n", 1),  # trailing field
            ("replicates done 3/3; cpu hours so far 1.5 extra\n", 1),
            ("replicates done 3/3;\n", 1),
            ("replicates done 2/3\nreplicates done 3/3\n", 1),  # two lines: not done (last does not win)
            ("replicates done 3/3\nreplicates done 3/3\n", 1),
            ("replicates done 3/3\nother\n", 0),  # one such line, other output ignored
            ("replicates done x/3\n", 1),
            ("replicates done 3/x\n", 1),
        )
        for text, want in cases:
            (cwd / "sim_run.py").write_text(f"import sys\nsys.stdout.write({text!r})\n", encoding="utf-8")
            self.assertEqual(lane.system_probe(argv, str(cwd)), want, text)

    def test_gateb_done_check_takes_the_results_dir_as_a_positional_argument_not_script_text(self) -> None:
        self.assertNotIn("{LDM}", FIXED_GATEB_DONE_CHECK[2])
        self.assertNotIn("sim-results", FIXED_GATEB_DONE_CHECK[2])
        self.assertIn('"$1"', FIXED_GATEB_DONE_CHECK[2])
        reg = load_registry(SEED)
        w = next(x for x in reg["workloads"] if x["id"] == "gateb-sim")
        env = Env(ldm=self.root / "a b;$(touch pwned)", repo=self.root, home=self.root, environ={})
        argv = dispatch.build_job(w, env).done_check
        assert argv is not None
        cwd = self.root / "scorer2"
        cwd.mkdir()
        (cwd / "sim_run.py").write_text(
            "import sys\n"
            "d = sys.argv[sys.argv.index('--results-dir') + 1]\n"
            "print('replicates done 1/1' if d.endswith('sim-results') and 'a b;$(touch pwned)' in d else 'no')\n",
            encoding="utf-8",
        )
        self.assertEqual(lane.system_probe(argv, str(cwd)), 0)
        self.assertFalse((cwd / "pwned").exists())

    def test_a_placeholder_workload_is_excluded_by_discover_and_sync_and_the_registry_marks_every_known_placeholder(self) -> None:
        reg = load_registry(SEED)
        self.existing.update(
            [f"{self.env.repo}/tools/chrome-e2e/golden/cli.mjs", f"{self.env.repo}/apps/extension/.output/chrome-mv3/manifest.json"]
        )
        verdicts = {v.id: v for v in discover(reg, self.ctx(current_version="MVP1.1"))}
        for wid in ("mobile-g3",):
            self.assertFalse(verdicts[wid].eligible, wid)
            self.assertTrue(any("NOT_RUN placeholder" in r for r in verdicts[wid].reasons), wid)
        dry = sync(reg, self.ctx(current_version="MVP1.1"), self.store, apply=True)
        self.assertNotIn("mobile-g3", dry.registered + dry.to_register)
        self.assertIn("mobile-g3", dry.excluded)
        self.assertNotIn("mobile-g3", self.lane_jobs())
        # Any registry entry whose command is a known NOT_RUN placeholder (exit 3) must carry unavailable_reason.
        placeholders = (("--layer", "g3"),)
        for w in reg["workloads"]:
            if "golden/cli.mjs" not in " ".join(w["argv"]):
                continue
            a = w["argv"]
            for pat in placeholders:
                idx = [a.index(x) for x in pat if x in a]
                if len(idx) == len(pat) and all(a[a.index(pat[i]) + 1] == pat[i + 1] for i in range(0, len(pat), 2)):
                    self.assertTrue(w.get("unavailable_reason"), f"{w['id']} runs a known placeholder")

    def test_sync_reports_the_gateb_done_check_difference_as_drift_and_never_rewrites_the_live_job(self) -> None:
        reg = load_registry(SEED)
        with lane.registry(self.lane_home) as lreg:
            lreg["jobs"]["gateb-sim"] = lane.asdict(lane.Job(name="gateb-sim", **LIVE_GATEB))  # type: ignore[arg-type]
        before = self.lane_jobs()["gateb-sim"]
        for apply in (False, True):
            report = sync(reg, self.ctx(), self.store, apply=apply)
            self.assertIn("gateb-sim", report.present)
            self.assertNotIn("gateb-sim", report.to_register + report.registered)
            self.assertEqual(list(report.drift["gateb-sim"]), ["done_check"])
            self.assertEqual(report.drift["gateb-sim"]["done_check"]["lane"], LIVE_GATEB["done_check"])
            self.assertEqual(report.drift["gateb-sim"]["done_check"]["registry"], FIXED_GATEB_DONE_CHECK)
            self.assertEqual(self.lane_jobs()["gateb-sim"], before)

    def test_schema_rejects_forbidden_ports_missing_ports_secrets_and_cycles(self) -> None:
        def errors(**kw: Any) -> list[str]:
            return validate_registry({"schema_version": 1, "workloads": [workload("a", **kw), workload("b", on_done=["a"])]}).errors

        self.assertEqual(errors(), [])
        self.assertTrue(any("forbidden port" in e for e in errors(argv=["node", "x.mjs", "--port", "9350"])))
        self.assertTrue(any("forbidden port" in e for e in errors(argv=["node", "x.mjs", "--remote-debugging-port=9333"])))
        self.assertTrue(any("golden/cli.mjs without an explicit --port" in e for e in errors(argv=["node", "golden/cli.mjs"])))
        self.assertTrue(any("secret-looking" in e for e in errors(argv=["env", "GITHUB_TOKEN=x", "node"])))
        self.assertTrue(any("cycle" in e for e in errors(on_done=["b"])))
        self.assertTrue(any("unknown workload" in e for e in errors(on_done=["nope"])))
        self.assertTrue(any("weight" in e for e in errors(weight="medium")))


class RedeployedCopyFindsTheRepo(Base):
    def test_repo_comes_from_the_flag_then_the_environment_then_the_file_location(self) -> None:
        explicit = dispatch.default_env(self.root / "a", {"HOME": str(self.root), "CODEBAX_REPO": str(self.root / "b")})
        self.assertEqual(explicit.repo, (self.root / "a").resolve())
        from_env = dispatch.default_env(None, {"HOME": str(self.root), "CODEBAX_REPO": str(self.root / "b")})
        self.assertEqual(from_env.repo, (self.root / "b").resolve())
        self.assertEqual(dispatch.default_env(None, {"HOME": str(self.root)}).repo, dispatch.HERE.parent.parent.resolve())


class EligibleHeavyJobsAreRegisteredAutomatically(Base):
    def test_eligible_workloads_are_registered_and_a_second_sync_is_a_no_op(self) -> None:
        reg = load_registry(SEED)
        self.existing.update(
            [
                f"{self.env.repo}/tools/chrome-e2e/golden/cli.mjs",
                f"{self.env.repo}/apps/extension/.output/chrome-mv3/manifest.json",
                f"{self.env.repo}/node_modules/.modules.yaml",
                f"{LDM}/cbx-gateb-v3-simrun-fast/tools/scorer/sim_run.py",
            ]
        )
        dry = sync(reg, self.ctx(current_version="MVP1.0"), self.store, apply=False)
        self.assertEqual(sorted(dry.to_register), ["gateb-sim", "golden-python-g1", "golden-typescript-g1", "vitest-full"])
        self.assertEqual(self.lane_jobs(), {})  # a dry run writes nothing
        first = sync(reg, self.ctx(current_version="MVP1.0"), self.store, apply=True)
        self.assertEqual(sorted(first.registered), sorted(dry.to_register))
        job = self.lane_jobs()["golden-typescript-g1"]
        self.assertEqual((job["priority"], job["weight"], job["window_min"]), ("interactive", "heavy", 20.0))
        self.assertIn("9361", job["argv"])
        again = sync(reg, self.ctx(current_version="MVP1.0"), self.store, apply=True)
        self.assertEqual((again.registered, again.to_register), ([], []))
        self.assertEqual(again.drift, {})

    def test_an_excluded_workload_names_its_missing_precondition(self) -> None:
        verdicts = {v.id: v for v in discover(load_registry(SEED), self.ctx(current_version="MVP1.0"))}
        self.assertFalse(verdicts["vitest-full"].eligible)
        self.assertIn("missing precondition file", verdicts["vitest-full"].reasons[0])
        self.assertTrue(any("CODEBAX_FIREFOX_BIN is unset" in r for r in verdicts["firefox-e2e"].reasons))
        self.assertTrue(any("NOT_RUN placeholder" in r for r in verdicts["mobile-g3"].reasons))


class DecisionGatedJobWaitsForTheDecision(Base):
    def setUp(self) -> None:
        super().setUp()
        self.reg = load_registry(SEED)
        self.existing.update(
            [f"{self.env.repo}/tools/chrome-e2e/coldClickRunner.mjs", f"{self.env.home}/.cache/codebax-coldclick/state.json"]
        )

    def sync_cold_click(self) -> list[str]:
        ld = load_all(self.paths(self.reg), self.env, NOW, self.store)
        return sync(self.reg, ld.ctx, self.store, apply=True).registered

    def test_not_registered_until_the_decision_resolves_then_registered_on_the_next_sync(self) -> None:
        verdict = next(v for v in discover(self.reg, self.ctx(current_version="MVP1.0")) if v.id == "cold-click")
        self.assertEqual(verdict.blocked_by_decisions, ["cold-click-run-definition"])
        self.assertIn("decision 'cold-click-run-definition' has no record (unresolved)", verdict.reasons)
        self.assertNotIn("cold-click", self.sync_cold_click())
        self.assertNotIn("cold-click", self.lane_jobs())
        self.resolve_decision("cold-click-run-definition")
        self.assertIn("cold-click", self.sync_cold_click())
        job = self.lane_jobs()["cold-click"]
        self.assertEqual((job["units"], job["window_min"], job["grace_min"]), (12, 30.0, 30.0))
        self.assertIn(f"{self.env.home}/.cache/codebax-coldclick/state.json", job["argv"])

    def test_a_record_that_is_not_a_founder_resolution_with_a_source_stays_unresolved(self) -> None:
        for rec in (
            {"status": "open"},
            {"status": "resolved", "resolved_by": "agent", "source": "x"},
            {"status": "resolved", "resolved_by": "founder"},
            "resolved",
        ):
            self.write("DISPATCH-DECISIONS.json", {"decisions": {"cold-click-run-definition": rec}})
            self.assertNotIn("cold-click", self.sync_cold_click(), rec)

    def test_the_live_python_lane_is_gated_on_the_pinned_repo_decision(self) -> None:
        self.existing.update(
            [f"{self.env.repo}/tools/chrome-e2e/golden/cli.mjs", f"{self.env.repo}/apps/extension/.output/chrome-mv3/manifest.json"]
        )
        sy = lambda: sync(self.reg, load_all(self.paths(self.reg), self.env, NOW, self.store).ctx, self.store, apply=False).to_register  # noqa: E731
        self.assertNotIn("golden-python-live", sy())
        self.resolve_decision("pinned-live-python-repo")
        self.assertIn("golden-python-live", sy())


class LongJobCannotMonopolizeTheLane(Base):
    def test_a_second_job_gets_a_slice_within_the_starvation_bound_across_many_windows(self) -> None:
        reg = registry_of(
            workload("sim", window_min=240, argv=["fake", "{minutes}"]),
            workload("golden-a", priority="interactive", window_min=20, argv=["fake", "{minutes}"]),
            workload("golden-b", priority="interactive", window_min=20, argv=["fake", "{minutes}"]),
        )
        sync(reg, self.ctx(), self.store, apply=True)
        clock, procs = FakeClock(), FakeProcs()
        launcher = FakeLauncher(clock, procs)
        windows = 24
        lane.run_loop(
            self.lane_home,
            clock=clock,
            launcher=launcher,
            admit=lambda w: ("ADMIT", "ok"),
            identity=procs,
            probe=lambda a, c: 1,
            stop=lane.StopFlag(),
            pid=4242,
            starvation_windows=lane.DEFAULT_STARVATION_WINDOWS,
            max_slices=windows,
        )
        order = launcher.started
        self.assertEqual(len(order), windows)
        k = lane.DEFAULT_STARVATION_WINDOWS
        # the long batch job is never starved by the interactive ones, and never runs twice in a row while others are ready
        sim_at = [i for i, n in enumerate(order) if n == "sim"]
        self.assertGreaterEqual(len(sim_at), 2)
        self.assertTrue(all(b - a <= k + 1 for a, b in zip(sim_at, sim_at[1:], strict=False)), order)
        self.assertLessEqual(sim_at[0], k)
        for other in ("golden-a", "golden-b"):
            at = [i for i, n in enumerate(order) if n == other]
            self.assertTrue(at and at[0] <= k + 1, (other, order))
            self.assertTrue(all(b - a <= 2 * k + 2 for a, b in zip(at, at[1:], strict=False)), (other, order))
        self.assertNotIn(("sim", "sim"), list(zip(order, order[1:], strict=False)))


VERIFICATION_LANES = (
    "firefox-product-run",
    "live-soft-nav",
    "v2-reclaim-control",
    "v2-reclaim-normal",
    "v2-reclaim-keepalive",
    "v2-reclaim-close-during",
    "v2-reclaim-cancel",
    "golden-firefox-lane",
)
BENCH_MODES = {
    "v2-reclaim-control": "control",
    "v2-reclaim-normal": "normal",
    "v2-reclaim-keepalive": "keepalive",
    "v2-reclaim-close-during": "close_during",
    "v2-reclaim-cancel": "cancel",
}
EXPLICIT_PORT_FLAGS = ("--port", "--remote-debugging-port")


def explicit_ports(argv: list[str]) -> list[int]:
    out: list[int] = []
    for i, a in enumerate(argv):
        for flag in EXPLICIT_PORT_FLAGS:
            v = argv[i + 1] if a == flag and i + 1 < len(argv) else a[len(flag) + 1 :] if a.startswith(flag + "=") else None
            if v is not None and v.isdigit():
                out.append(int(v))
    return out


class VerificationLanesAreRegistered(Base):
    """CIB-57 follow-up: every heavy verification harness that exists runs in the fair lane, with preconditions that discover explains."""

    def setUp(self) -> None:
        super().setUp()
        self.reg = load_registry(SEED)
        self.by_id = {w["id"]: w for w in self.reg["workloads"]}

    def verdicts(self, **kw: Any) -> dict[str, dispatch.Verdict]:
        return {v.id: v for v in discover(self.reg, self.ctx(**kw))}

    def provide(self, wid: str) -> None:
        """Make every precondition file and variable of a workload exist (never touches the real filesystem)."""
        w = self.by_id[wid]
        for name in w["requires_env"]:
            self.environ[name] = f"/opt/{name.lower()}"
        for f in w["requires_files"]:
            text, _ = dispatch.expand(f, self.env)
            self.existing.add(text)

    def test_the_cancel_arm_workload_is_dormant_even_with_every_prerequisite_met_and_an_empty_queue(self) -> None:
        wid = "v2-product-path-session-cancel"
        self.provide(wid)
        synced = {"version_sync": {"MVP1.1": dispatch.VersionSync("MVP1.0", True)}}
        w = self.by_id[wid]
        self.assertEqual(w["requires_decisions"], [])
        self.assertTrue(w["unavailable_reason"].startswith("DORMANT"))
        self.assertIn("--cancel", w["argv"])
        # the same entry without the field is eligible: so every other prerequisite really is met and only the field holds it back
        bare = {**self.reg, "workloads": [{k: v for k, v in w.items() if k != "unavailable_reason"}]}
        self.assertTrue(discover(bare, self.ctx(current_version="MVP1.0", **synced))[0].eligible)
        verdict = self.verdicts(current_version="MVP1.0", **synced)[wid]
        self.assertFalse(verdict.eligible)
        self.assertTrue(any(r.startswith("unavailable: DORMANT") for r in verdict.reasons), verdict.reasons)
        report = sync(self.reg, self.ctx(current_version="MVP1.0", **synced), self.store, apply=True)
        self.assertNotIn(wid, report.registered + report.to_register)
        self.assertIn(wid, report.excluded)
        self.assertNotIn(wid, self.lane_jobs())

    def test_every_new_entry_validates_with_no_warning_and_has_a_shell_free_argv_and_done_check(self) -> None:
        raw = json.loads(SEED.read_text(encoding="utf-8"))
        v = validate_registry(raw)
        self.assertEqual((v.errors, v.warnings), ([], []))
        for wid in VERIFICATION_LANES:
            w = self.by_id[wid]
            self.assertEqual((w["weight"], w["cwd"]), ("heavy", "{REPO}"), wid)
            self.assertTrue(all(isinstance(a, str) for a in w["argv"]), wid)
            self.assertNotIn(w["argv"][0], ("sh", "bash", "zsh"), wid)  # the work itself never runs through a shell
            dc = w["done_check"]
            self.assertTrue(dc and (dc[:2] != ["sh", "-c"] or dc[3:]), wid)  # a `sh -c` done_check must take positional args

    def test_versions_follow_the_dispatch_queue(self) -> None:
        self.assertEqual(self.by_id["firefox-product-run"]["version"], "MVP1.1")  # CIB-152
        for wid in ("live-soft-nav", "golden-firefox-lane", *BENCH_MODES):  # CIB-78/79, CIB-109, CIB-16/20
            self.assertEqual(self.by_id[wid]["version"], "MVP1.0", wid)

    def test_each_bench_entry_runs_its_own_mode_into_its_own_result_file(self) -> None:
        outs = set()
        for wid, mode in BENCH_MODES.items():
            a = self.by_id[wid]["argv"]
            self.assertEqual(a[a.index("--mode") + 1], mode)
            out = a[a.index("--out") + 1]
            outs.add(out)
            self.assertEqual(self.by_id[wid]["done_check"], ["test", "-s", out])
            self.assertIn("{ENV:CHROME_BIN}", a)
            self.assertTrue(set(self.by_id[wid]["requires_env"]) >= {"CHROME_BIN", "CODEBAX_PYRIGHT_DIR"})
        self.assertEqual(len(outs), len(BENCH_MODES))

    def test_preconditions_gate_discover_and_each_reason_names_what_is_missing(self) -> None:
        v = self.verdicts(current_version="MVP1.0")
        for wid in ("firefox-product-run", *BENCH_MODES):
            self.assertFalse(v[wid].eligible, wid)
        self.assertTrue(any("CODEBAX_FIREFOX_BIN is unset" in r for r in v["firefox-product-run"].reasons))
        self.assertTrue(any("CODEBAX_PYRIGHT_DIR is unset" in r for r in v["v2-reclaim-normal"].reasons))
        self.assertTrue(any("CHROME_BIN is unset" in r for r in v["v2-reclaim-normal"].reasons))
        self.assertTrue(any("missing precondition file" in r and "run-v2.js" in r for r in v["v2-reclaim-normal"].reasons))
        self.assertTrue(any("missing precondition file" in r and "productRun.mjs" in r for r in v["firefox-product-run"].reasons))
        self.provide("v2-reclaim-normal")
        v = self.verdicts(current_version="MVP1.0")
        self.assertTrue(v["v2-reclaim-normal"].eligible, v["v2-reclaim-normal"].reasons)
        self.assertTrue(v["v2-reclaim-cancel"].eligible)  # the five modes share one harness, so one set of preconditions
        # a missing built binary on its own excludes just that entry
        del self.environ["CODEBAX_PYRIGHT_DIR"]
        self.assertFalse(self.verdicts(current_version="MVP1.0")["v2-reclaim-normal"].eligible)

    def test_firefox_product_run_needs_the_version_synced_in_addition_to_its_files(self) -> None:
        self.provide("firefox-product-run")
        v = self.verdicts(current_version="MVP1.0")["firefox-product-run"]
        self.assertFalse(v.eligible)
        self.assertTrue(any("MVP1.1" in r for r in v.reasons), v.reasons)
        self.assertTrue(self.verdicts(current_version="MVP1.1")["firefox-product-run"].eligible)

    def test_the_live_github_run_is_excluded_until_the_founder_resolves_its_decision_and_is_never_auto_registered_before(self) -> None:
        self.provide("live-soft-nav")
        self.assertEqual(self.by_id["live-soft-nav"]["requires_decisions"], ["live-github-run-approved"])
        v = self.verdicts(current_version="MVP1.0")["live-soft-nav"]
        self.assertFalse(v.eligible)
        self.assertEqual(v.blocked_by_decisions, ["live-github-run-approved"])
        sy = lambda: sync(self.reg, load_all(self.paths(self.reg), self.env, NOW, self.store).ctx, self.store, apply=True)  # noqa: E731
        for rec in (
            {"status": "open"},
            {"status": "resolved", "resolved_by": "agent", "source": "x"},
            {"status": "resolved", "resolved_by": "founder"},
        ):
            self.write("DISPATCH-DECISIONS.json", {"decisions": {"live-github-run-approved": rec}})
            self.assertNotIn("live-soft-nav", sy().registered, rec)
        self.assertNotIn("live-soft-nav", self.lane_jobs())
        self.resolve_decision("live-github-run-approved")
        self.assertIn("live-soft-nav", sy().registered)
        job = self.lane_jobs()["live-soft-nav"]
        self.assertEqual((job["max_failures"], job["refused_rcs"]), (1, [3]))
        self.assertIn("--max-calls", job["argv"])
        self.assertEqual(job["argv"][job["argv"].index("--max-calls") + 1], "18")

    def test_the_live_run_done_check_is_one_shot_and_reads_its_own_report(self) -> None:
        import subprocess

        dc = [a for a in self.by_id["live-soft-nav"]["done_check"]]
        report = Path(self._tmp.name) / "report.json"
        argv = [*dc[:-1], str(report)]
        run = lambda: subprocess.run(argv, capture_output=True, check=False).returncode  # noqa: E731
        self.assertNotEqual(run(), 0)  # no report yet
        for body, want_done in (
            ({"steps": []}, False),
            ({"error": "budget cap 18 exceeded", "steps": [{}]}, False),
            ({"steps": [{"step": "a"}]}, True),
        ):
            report.write_text(json.dumps(body), encoding="utf-8")
            self.assertEqual(run() == 0, want_done, body)
        self.assertNotIn("sh", dc[:1])

    def test_the_firefox_golden_lane_is_a_declared_placeholder_so_it_is_never_registered(self) -> None:
        self.provide("golden-firefox-lane")
        v = self.verdicts(current_version="MVP1.0")["golden-firefox-lane"]
        self.assertFalse(v.eligible)
        self.assertTrue(any("NOT_RUN placeholder" in r or "WebDriver" in r for r in v.reasons), v.reasons)
        report = sync(self.reg, self.ctx(current_version="MVP1.0"), self.store, apply=True)
        self.assertIn("golden-firefox-lane", report.excluded)
        self.assertNotIn("golden-firefox-lane", self.lane_jobs())
        for w in self.reg["workloads"]:
            if any(a.endswith("golden/firefoxLane.mjs") for a in w["argv"]):
                self.assertTrue(w.get("unavailable_reason"), w["id"])

    def test_explicit_ports_are_allowed_and_unique_across_the_whole_registry(self) -> None:
        seen: dict[int, str] = {}
        for w in self.reg["workloads"]:
            for port in explicit_ports(w["argv"]):
                self.assertNotIn(port, dispatch.FORBIDDEN_PORTS, w["id"])
                self.assertNotIn(port, seen, f"{w['id']} reuses port {port} of {seen.get(port)}")
                seen[port] = w["id"]
        self.assertEqual(seen[9591], "live-soft-nav")  # inside the script's own mandatory 9500-9599 range
        for wid in ("firefox-product-run", *BENCH_MODES):
            self.assertEqual(explicit_ports(self.by_id[wid]["argv"]), [], f"{wid} uses only ephemeral ports")

    def test_eligible_entries_are_registered_with_their_registry_fields_and_a_second_sync_is_a_no_op(self) -> None:
        for wid in ("firefox-product-run", "v2-reclaim-normal", "v2-reclaim-cancel"):
            self.provide(wid)
        synced = {"version_sync": {"MVP1.1": dispatch.VersionSync("MVP1.0", True)}}
        first = sync(self.reg, self.ctx(current_version="MVP1.0", **synced), self.store, apply=True)
        for wid in ("firefox-product-run", "v2-reclaim-normal", "v2-reclaim-cancel"):
            self.assertIn(wid, first.registered)
        job = self.lane_jobs()["firefox-product-run"]
        self.assertEqual((job["priority"], job["weight"], job["max_failures"]), ("interactive", "heavy", 1))
        again = sync(self.reg, self.ctx(current_version="MVP1.0", **synced), self.store, apply=True)
        self.assertEqual((again.registered, again.drift), ([], {}))

    def test_starvation_bound_still_holds_with_the_full_registry_registered(self) -> None:
        for w in self.reg["workloads"]:
            self.provide(w["id"])
        # The fake launcher reads the window from the last argv word; only the argv is replaced, every scheduling field is the real one.
        self.reg = {**self.reg, "workloads": [{**w, "argv": ["fake", w["id"], "{minutes}"]} for w in self.reg["workloads"]]}
        self.write(
            "DISPATCH-DECISIONS.json",
            {
                "decisions": {
                    d: {"status": "resolved", "resolved_by": "founder", "source": "test"}
                    for d in ("live-github-run-approved", "cold-click-run-definition", "pinned-live-python-repo")
                }
            },
        )
        ld = load_all(self.paths(self.reg), self.env, NOW, self.store)
        ctx = dispatch.Context(
            env=self.env,
            decisions=ld.ctx.decisions,
            version_sync={"MVP1.1": dispatch.VersionSync("MVP1.0", True)},
            current_version="MVP1.0",
            now=NOW,
        )
        report = sync(self.reg, ctx, self.store, apply=True)
        paused = {w["id"] for w in self.reg["workloads"] if w.get("paused")}
        self.assertIn("cib30-touch-ab", paused)
        names = sorted(set(report.registered) - paused)
        self.assertGreaterEqual(len(names), 12)
        clock, procs = FakeClock(), FakeProcs()
        launcher = FakeLauncher(clock, procs)
        windows = 10 * len(names)
        lane.run_loop(
            self.lane_home,
            clock=clock,
            launcher=launcher,
            admit=lambda w: ("ADMIT", "ok"),
            identity=procs,
            probe=lambda a, c: 1,
            stop=lane.StopFlag(),
            pid=4242,
            starvation_windows=lane.DEFAULT_STARVATION_WINDOWS,
            max_slices=windows,
        )
        order = launcher.started
        self.assertEqual(len(order), windows)
        k, n = lane.DEFAULT_STARVATION_WINDOWS, len(names)
        for name in names:
            at = [i for i, x in enumerate(order) if x == name]
            self.assertTrue(at, f"{name} never ran in {windows} windows")
            # passed over at most K windows plus one per other simultaneously starving job (HEAVY-LANE-SCHEDULING.md, rule 3)
            self.assertLessEqual(at[0], k + n - 1 + n, (name, order))
            self.assertTrue(all(b - a - 1 <= k + n - 1 + n for a, b in zip(at, at[1:], strict=False)), (name, order))
        self.assertTrue(all(a != b for a, b in zip(order, order[1:], strict=False)), order)
        # A paused entry is registered paused and the lane never gives it a window until `lane.py resume`.
        self.assertEqual(paused & set(order), set())
        with lane.registry(self.lane_home) as reg:
            self.assertTrue(all(reg["jobs"][name]["paused"] for name in paused))


class LightWorkersKeepFlowingWhileHeavyRuns(Base):
    def test_workers_keep_flowing_while_a_heavy_lane_job_runs_and_a_heavy_task_takes_the_one_heavy_slot(self) -> None:
        sync(registry_of(workload("sim")), self.ctx(), self.store, apply=True)
        with lane.registry(self.lane_home) as reg:
            reg["running"] = {"job": "sim", "pid": 77, "start": "Wed Dec  9 06:34:39 2026", "started_at": NOW}
        tasks = merge_tasks(
            [],
            [
                {"id": "L1", "status": "READY", "weight": "light"},
                {"id": "M1", "status": "READY", "weight": "medium"},
                {"id": "H1", "status": "READY", "weight": "heavy"},
                {"id": "M2", "status": "READY", "weight": "medium"},
            ],
        )
        self.assertIsNotNone(self.store.snapshot()["running"])
        sel = select_tasks(tasks, self.ctx(), slots=2)
        self.assertEqual(sel.selected, ["L1", "M1"])
        self.assertEqual(sel.skipped["H1"], ["no free slot"])
        sel = select_tasks(tasks, self.ctx(), slots=3)
        self.assertEqual((sel.selected, sel.heavy), (["L1", "M1", "H1"], ["H1"]))
        self.assertEqual(sel.skipped["M2"], ["no free slot"])


class BlockedTaskDoesNotBlockOthers(Base):
    def test_blocked_dependent_in_flight_and_quarantined_tasks_are_skipped_individually(self) -> None:
        tasks = merge_tasks(
            [{"id": "DONE1", "status": "DONE"}, {"id": "RUN1", "status": "RUNNING"}],
            [
                {"id": "B1", "status": "READY", "blocked_by": ["some-decision"]},
                {"id": "B2", "status": "WAITING_DEPENDENCY", "deps": ["NOT-DONE"]},
                {"id": "B3", "status": "READY", "weight": "light"},
                {"id": "B4", "status": "READY"},
                {"id": "B5", "status": "READY", "deps": ["DONE1"]},
                {"id": "B6", "status": "WAITING_DEPENDENCY", "deps": ["DONE1"]},
                {"id": "B7", "status": "WAITING_DEPENDENCY"},
            ],
        )
        ctx = self.ctx(failures={"B4": 3})
        sel = select_tasks(tasks, ctx, slots=10)
        self.assertEqual(sel.selected, ["B3", "B5", "B6"])
        self.assertIn("decision 'some-decision' has no record (unresolved)", sel.skipped["B1"])
        self.assertEqual(sel.skipped["B2"], ["dependency NOT-DONE not done"])
        self.assertTrue(sel.skipped["B4"][0].startswith("quarantined"))
        self.assertIn("in flight (status RUNNING)", sel.skipped["RUN1"])
        self.assertIn("cannot prove", sel.skipped["B7"][0])

    def test_a_claimed_task_is_in_flight_until_the_claim_expires(self) -> None:
        tasks = merge_tasks([], [{"id": "T", "status": "READY"}])
        self.assertEqual(select_tasks(tasks, self.ctx(claims={"T": NOW - 60}), 1).selected, [])
        self.assertEqual(select_tasks(tasks, self.ctx(claims={"T": NOW - dispatch.CLAIM_TTL_S - 1}), 1).selected, ["T"])

    def test_dev_ahead_isolation_and_version_priority(self) -> None:
        tasks = merge_tasks(
            [],
            [
                {"id": "N1", "status": "READY", "version": "MVP1.1"},
                {"id": "O2", "status": "READY", "version": "MVP1.0", "priority": 5},
                {"id": "O1", "status": "READY", "version": "MVP1.0", "priority": 1},
                {"id": "X1", "status": "READY", "version": "MVP1.0", "requires_synced": ["MVP1.1"]},
            ],
        )
        versions = ["MVP1.0", "MVP1.1"]
        base = {"current_version": "MVP1.0", "versions": versions}
        first = select_tasks(tasks, self.ctx(**base), slots=9)
        self.assertEqual(first.selected, ["O1", "O2"])  # MVP1.1 is dev-ahead: no sync record, fail closed
        self.assertIn("no sync record", first.skipped["N1"][0])
        self.assertIn("requires version MVP1.1 synced", first.skipped["X1"][0])
        unsynced = {"MVP1.1": dispatch.VersionSync("MVP1.0", False)}
        self.assertEqual(select_tasks(tasks, self.ctx(version_sync=unsynced, **base), 9).selected, ["O1", "O2"])
        synced = {"MVP1.1": dispatch.VersionSync("MVP1.0", True)}
        self.assertEqual(select_tasks(tasks, self.ctx(version_sync=synced, **base), 9).selected, ["O1", "O2", "X1", "N1"])


class EmptyPrQueueDoesNotEndTheCampaign(Base):
    def status(self, state: dict[str, Any], registry: dict[str, Any] | None = None, queue: list[dict[str, Any]] | None = None) -> Any:
        self.write("CAMPAIGN_STATE.json", state)
        if queue is not None:
            self.write("DISPATCH-QUEUE.json", {"tasks": queue})
        ld = load_all(self.paths(registry or registry_of(workload("w", unavailable_reason="n/a"))), self.env, NOW, self.store)
        return derive_campaign_status(ld.tasks, discover(ld.registry, ld.ctx), ld.registry, ld.lane_jobs, ld.ctx)

    def test_no_open_prs_with_executable_work_remaining_stays_active(self) -> None:
        st = self.status({"campaign_status": "waiting", "open_prs": [], "tasks": [{"id": "A", "status": "READY"}]})
        self.assertEqual(st.status, ACTIVE)

    def test_no_open_prs_with_work_blocked_on_dependencies_stays_waiting_not_terminal(self) -> None:
        state = {"open_prs": [], "tasks": [{"id": "A", "status": "WAITING_DEPENDENCY"}, {"id": "B", "status": "WAITING_RESOURCE"}]}
        st = self.status(state)
        self.assertEqual(st.status, WAITING)
        self.assertIn("2 task(s)", st.reason)

    def test_an_eligible_heavy_workload_keeps_it_active_even_with_every_task_done(self) -> None:
        self.assertEqual(self.status({"tasks": [{"id": "A", "status": "DONE"}]}, registry_of(workload("w"))).status, ACTIVE)

    def test_terminal_only_when_everything_is_done_or_externally_blocked_and_the_reason_names_the_prerequisite(self) -> None:
        self.assertEqual(self.status({"tasks": [{"id": "A", "status": "DONE"}]}).status, COMPLETE)
        state = {"open_prs": [], "tasks": [{"id": "A", "status": "DONE"}]}
        blocked = self.status(
            state,
            queue=[
                {"id": "C", "status": "WAITING_OPERATOR", "external_blocker": "founder lazy-chunk budget decision"},
                {"id": "D", "status": "READY", "blocked_by": ["cold-click-run-definition"]},
            ],
        )
        self.assertEqual(blocked.status, BLOCKED_EXTERNAL)
        self.assertIn("C: founder lazy-chunk budget decision", blocked.prerequisites)
        self.assertTrue(any("cold-click-run-definition" in p for p in blocked.prerequisites))
        # one internally blocked task among them means the system still has something to wait for: waiting, never terminal
        mixed = self.status(
            state, queue=[{"id": "C", "status": "WAITING_OPERATOR", "external_blocker": "x"}, {"id": "E", "status": "WAITING_RESOURCE"}]
        )
        self.assertEqual(mixed.status, WAITING)

    def test_the_recorded_state_is_never_written(self) -> None:
        path = self.write("CAMPAIGN_STATE.json", {"campaign_status": "waiting_operator", "tasks": []})
        before = path.read_bytes()
        dispatch.main(
            ["--campaign", str(self.camp), "--registry", str(self.paths(registry_of(workload("w"))).registry), "status"],
            env=self.env,
            now=NOW,
            store=self.store,
        )
        self.assertEqual(path.read_bytes(), before)


class CompletionEventIsConsumedOnce(Base):
    def setUp(self) -> None:
        super().setUp()
        self.reg = registry_of(workload("first", on_done=["second"]), workload("second"))
        self.write("CAMPAIGN_STATE.json", {"tasks": [{"id": "T-after", "status": "WAITING_DEPENDENCY"}]})
        self.write("DISPATCH-QUEUE.json", {"tasks": [{"id": "T-after", "status": "WAITING_DEPENDENCY", "deps": ["first"]}]})
        self.p = self.paths(self.reg)

    def go(self) -> dispatch.ConsumeResult:
        ld = load_all(self.p, self.env, NOW, self.store)
        return consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)

    def plan(self) -> dict[str, Any]:
        return dispatch.build_plan(self.p, self.env, NOW, 3, self.store)

    def test_a_worker_marker_releases_the_successor_exactly_once(self) -> None:
        sync(self.reg, load_all(self.p, self.env, NOW, self.store).ctx, self.store, apply=True)
        self.assertEqual(sorted(self.lane_jobs()), ["first"])  # `second` is a gated successor: not registered yet
        self.assertNotIn("T-after", self.plan()["next_tasks"])
        write_marker(self.camp, "first", 0, now=NOW)
        res = self.go()
        self.assertEqual((res.done, res.released, len(res.new_events)), (["first"], ["second"], 1))
        plan = self.plan()
        self.assertEqual(plan["register_into_lane"], ["second"])
        self.assertEqual(plan["next_tasks"], ["T-after"])
        state_file = dispatch.state_path(self.camp)
        before = state_file.read_bytes()
        again = self.go()
        self.assertEqual((again.new_events, again.done, again.released), ([], [], []))
        self.assertEqual(state_file.read_bytes(), before)  # a second consume is a no-op, byte for byte

    def test_a_moved_marker_is_still_seen_once_and_never_moved_by_dispatch(self) -> None:
        marker = write_marker(self.camp, "first", 0, now=NOW)
        self.go()
        self.assertTrue(marker.exists())  # unconsumed for campaign_resume's own ledger
        processed = marker.parent / "processed"
        processed.mkdir()
        marker.rename(processed / marker.name)  # campaign_resume.py consume
        self.assertEqual(self.go().new_events, [])

    def test_a_finished_lane_job_is_an_event_too(self) -> None:
        sync(self.reg, load_all(self.p, self.env, NOW, self.store).ctx, self.store, apply=True)
        with lane.registry(self.lane_home) as reg:
            reg["jobs"]["first"].update(done=True, status="done")
        self.assertEqual(self.go().released, ["second"])
        self.assertEqual(self.go().new_events, [])

    def test_a_failed_marker_releases_nothing_frees_the_claim_and_counts_toward_quarantine(self) -> None:
        dispatch.claim(self.camp, ["first"], NOW)
        write_marker(self.camp, "first", 1, now=NOW)
        res = self.go()
        self.assertEqual((res.done, res.released, res.failed), ([], [], ["first"]))
        st = dispatch.read_state(dispatch.state_path(self.camp))
        self.assertEqual((st.failures, st.claims), ({"first": 1}, {}))

    def test_a_crash_before_the_atomic_write_loses_nothing_and_the_rerun_applies_the_event(self) -> None:
        write_marker(self.camp, "first", 0, now=NOW)
        with mock.patch.object(dispatch, "atomic_write", side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.go()
        self.assertEqual(dispatch.read_state(dispatch.state_path(self.camp)).consumed, [])
        self.assertEqual(self.go().released, ["second"])
        self.assertEqual(list(dispatch.state_path(self.camp).parent.glob(".state.json.*")), [])  # no stray temp file

    def test_a_corrupt_ledger_is_refused_not_reset(self) -> None:
        dispatch.state_path(self.camp).parent.mkdir(parents=True)
        dispatch.state_path(self.camp).write_text("{not json")
        write_marker(self.camp, "first", 0, now=NOW)
        with self.assertRaises(ValueError):
            self.go()
        self.assertEqual(
            dispatch.main(
                ["--campaign", str(self.camp), "--registry", str(self.p.registry), "consume"], env=self.env, now=NOW, store=self.store
            ),
            2,
        )


class ObsoleteWatchersCannotWaitForever(Base):
    def setUp(self) -> None:
        super().setUp()
        self.alive: dict[int, str] = {500: "start-500"}
        self.satisfied: dict[tuple[str, str], bool | None] = {}

    def check(self, **spec: Any) -> dispatch.WatcherReport:
        base = {"id": "w", "pid": 500, "start": "start-500", "started_at": NOW - 100, "expires_at": NOW + 3600}
        return check_watcher({**base, **spec}, NOW, self.alive.get, lambda k, i: self.satisfied.get((k, i)))

    def codes(self, **spec: Any) -> set[str]:
        return {f.code for f in self.check(**spec).findings}

    def test_a_bounded_live_verified_watcher_is_ok(self) -> None:
        r = self.check()
        self.assertEqual((r.verdict, r.findings), ("OK", []))

    def test_pgrep_f_that_matches_its_own_command_line_is_flagged_as_a_self_match(self) -> None:
        r = self.check(command="while pgrep -f 'sim_run.py run' >/dev/null; do sleep 60; done; touch done")
        self.assertEqual(r.verdict, "OBSOLETE")
        self.assertIn("pgrep_f_self_match", {f.code for f in r.findings})
        self.assertEqual(self.codes(command=["sh", "-c", "pgrep -fl worker-x"]), {"pgrep_f", "pgrep_f_self_match"})
        # the classic bracket trick keeps the pattern from matching the command line that carries it: still discouraged, not a self-match
        escaped = self.codes(command=["sh", "-c", "pgrep -fl '[w]orker-x'"])
        self.assertEqual(escaped, {"pgrep_f"})
        self.assertNotIn("pgrep_f", self.codes(command="kill -0 500"))

    def test_an_unbounded_expired_dead_or_reused_watcher_is_obsolete(self) -> None:
        self.assertIn("no_expiry", self.codes(expires_at=None))
        self.assertNotIn("no_expiry", self.codes(expires_at=None, max_wait_s=600))
        self.assertIn("expired", self.codes(expires_at=NOW - 1))
        self.assertIn("expired", self.codes(expires_at=None, max_wait_s=50))
        self.assertIn("target_dead", self.codes(pid=999))
        self.alive[500] = "start-other"
        self.assertIn("pid_reused", self.codes())

    def test_a_watcher_whose_condition_can_never_be_met_or_already_was_is_obsolete(self) -> None:
        self.assertIn("unsatisfiable_condition", self.codes(waits_on={"kind": "never", "id": "x"}))
        self.assertIn("unsatisfiable_condition", self.codes(condition="never", waits_on={"kind": "marker", "id": "m"}))
        self.satisfied[("marker", "m")] = True
        self.assertIn("already_satisfied", self.codes(waits_on={"kind": "marker", "id": "m"}))
        self.satisfied[("workload", "ghost")] = None
        self.assertIn("unknown_target", self.codes(waits_on={"kind": "workload", "id": "ghost"}))

    def test_a_missing_start_time_is_unverifiable_not_alive_and_not_killed(self) -> None:
        r = self.check(start=None)
        self.assertEqual(r.verdict, "UNVERIFIABLE")
        self.assertIn("unverifiable_identity", {f.code for f in r.findings})
        self.assertEqual(self.check(pid=None).verdict, "UNVERIFIABLE")

    def test_the_real_admission_watcher_record_shape_is_judged_and_nothing_is_signalled(self) -> None:
        self.write(
            "CAMPAIGN_STATE.json",
            {
                "admission_watcher": {
                    "started": "2026-12-03T15:25:19.532586+00:00",
                    "pid": 24870,
                    "cond": "heavy",
                    "job": "local-mac-overlay-rebuild",
                    "script": ".claude/hooks/campaign_resume_admission.py",
                }
            },
        )
        p = self.paths(registry_of(workload("w")))
        with mock.patch("os.kill") as kill, mock.patch("os.killpg") as killpg:
            dead = dispatch.run_watchdog(p, self.env, NOW, lambda pid: None, mark=True)
            live = dispatch.run_watchdog(p, self.env, NOW, lambda pid: "some start", mark=False)
        kill.assert_not_called()
        killpg.assert_not_called()
        self.assertEqual(dead[0].verdict, "OBSOLETE")
        self.assertEqual({f.code for f in dead[0].findings}, {"no_expiry", "target_dead"})
        # an alive pid with no recorded start time cannot be verified, and the wait is unbounded: reported, never signalled
        self.assertEqual({f.code for f in live[0].findings}, {"no_expiry", "unverifiable_identity"})
        self.assertEqual(live[0].verdict, "OBSOLETE")
        flagged = dispatch.read_state(dispatch.state_path(self.camp)).flagged
        self.assertEqual(flagged["admission_watcher:local-mac-overlay-rebuild"]["verdict"], "OBSOLETE")

    def test_the_stall_it_prevents_a_never_passing_done_check_is_what_the_lint_reports(self) -> None:
        # the lane would give an unfinishable job empty 60-minute slices forever; the registry lint is the early warning
        reg = {"schema_version": 1, "workloads": [workload("stuck", done_check=["A=1", "true", "|", "cat"])]}
        self.assertEqual(len(validate_registry(reg).warnings), 1)


class SingleRunnerIntegrity(Base):
    def snapshot_files(self) -> dict[str, bytes]:
        return {p.name: p.read_bytes() for p in sorted(self.lane_home.iterdir()) if p.is_file() and p.name != ".registry.lock"}

    def setUp(self) -> None:
        super().setUp()
        sync(registry_of(workload("live", window_min=60)), self.ctx(), self.store, apply=True)
        with lane.registry(self.lane_home) as reg:
            reg["running"] = {"job": "live", "pid": 4242, "start": "Wed Dec  9 06:34:39 2026", "started_at": NOW}
            reg["jobs"]["live"]["vruntime"] = 495.5
            reg["jobs"]["live"]["slices"] = 8
            reg["jobs"]["done-job"] = lane.asdict(lane.Job(name="done-job", argv=["x"], cwd="/", done=True, status="done"))
            reg["jobs"]["paused-job"] = lane.asdict(lane.Job(name="paused-job", argv=["x"], cwd="/", paused=True))
            reg["jobs"]["failed-job"] = lane.asdict(lane.Job(name="failed-job", argv=["x"], cwd="/", status="failed", failures=3))
        (self.lane_home / "lane.lock").write_text(json.dumps({"pid": 4242, "start": "Wed Dec  9 06:34:39 2026"}) + "\n")

    def test_sync_never_touches_a_running_or_existing_job_or_the_runner_lock(self) -> None:
        before = self.snapshot_files()
        changed = registry_of(
            workload("live", window_min=5, argv=["other", "{minutes}"]),
            workload("done-job"),
            workload("paused-job"),
            workload("failed-job"),
            workload("brand-new"),
        )
        report = sync(changed, self.ctx(), self.store, apply=True)
        self.assertEqual(report.registered, ["brand-new"])
        self.assertEqual(sorted(report.present), ["done-job", "failed-job", "live", "paused-job"])
        self.assertEqual(set(report.drift), {"live", "done-job", "paused-job", "failed-job"})  # reported, never applied
        after = self.snapshot_files()
        self.assertEqual(after["lane.lock"], before["lane.lock"])
        jobs_before, jobs_after = json.loads(before["jobs.json"]), json.loads(after["jobs.json"])
        for name in ("live", "done-job", "paused-job", "failed-job"):
            self.assertEqual(jobs_after["jobs"][name], jobs_before["jobs"][name])
        self.assertEqual(jobs_after["running"], jobs_before["running"])
        self.assertEqual(jobs_after["jobs"]["live"]["vruntime"], 495.5)
        self.assertEqual(set(jobs_after["jobs"]) - set(jobs_before["jobs"]), {"brand-new"})
        self.assertEqual(jobs_after["jobs"]["brand-new"]["vruntime"], lane.fair_start(jobs_after, "brand-new"))
        self.assertFalse((self.lane_home / "lane.log").exists())  # sync is not a runner and starts no slice

    def test_read_paths_and_dry_runs_do_not_rewrite_the_lane_registry(self) -> None:
        jobs = self.lane_home / "jobs.json"
        stat = jobs.stat()
        before = jobs.read_bytes()
        reg = registry_of(workload("live"), workload("brand-new"))
        with mock.patch.object(lane, "registry", side_effect=AssertionError("a read path entered lane.registry()")):
            sync(reg, self.ctx(), self.store, apply=False)
            load_all(self.paths(reg), self.env, NOW, self.store)
            dispatch.main(["--campaign", str(self.camp), "--registry", str(self.paths(reg).registry), "status"], env=self.env, now=NOW)
        self.assertEqual((jobs.read_bytes(), jobs.stat().st_mtime_ns), (before, stat.st_mtime_ns))

    def test_no_second_runner_lock_is_created_by_any_dispatch_command(self) -> None:
        for f in (self.lane_home / "lane.lock",):
            f.unlink()
        reg = registry_of(workload("brand-new"))
        sync(reg, self.ctx(), self.store, apply=True)
        self.assertFalse((self.lane_home / "lane.lock").exists())


class CampaignResumeHandsOverThePlan(Base):
    def setUp(self) -> None:
        super().setUp()
        self.write("CAMPAIGN_STATE.json", {"campaign_status": "waiting"})
        write_marker(self.camp, "m1", 0)
        self.lsof = lambda: "COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME\n"

    def test_the_plan_is_written_only_for_a_real_launch_and_named_in_the_prompt(self) -> None:
        calls: list[tuple[Path, float]] = []

        def hook(camp: Path, now: float) -> Path:
            calls.append((camp, now))
            return camp / ".claude" / "dispatch" / "plan.json"

        run(self.camp, now=NOW, dry_run=True, command=["true"], lsof=self.lsof, plan_hook=hook)
        self.assertEqual(calls, [])
        (self.camp / "STOP").write_text("")
        run(self.camp, now=NOW, command=["true"], lsof=self.lsof, plan_hook=hook)
        self.assertEqual(calls, [])
        (self.camp / "STOP").unlink()
        run(self.camp, now=NOW, command=["true"], lsof=self.lsof, plan_hook=hook)
        self.assertEqual(calls, [(self.camp, NOW)])
        text = resume_prompt(["m1"], self.camp, self.camp / ".claude" / "dispatch" / "plan.json")
        self.assertIn("plan.json", text)
        self.assertIn("empty PR queue", text)
        self.assertTrue(text.startswith(resume_prompt(["m1"], self.camp).rstrip(".")[:200]))
        self.assertEqual(resume_prompt(["m1"], self.camp), resume_prompt(["m1"], self.camp, None))

    def test_the_launch_time_plan_already_counts_the_marker_that_triggered_it(self) -> None:
        reg = self.paths(registry_of(workload("first", on_done=["second"]), workload("second")))
        write_marker(self.camp, "first", 0, now=NOW)
        sync(load_registry(reg.registry), self.ctx(), self.store, apply=True)  # `first` is in the lane, `second` is a gated successor
        hook = lambda camp, now: dispatch.write_plan(camp, now, paths=reg, env=self.env)  # noqa: E731 - the real hook, pointed at tmp paths
        self.assertEqual(run(self.camp, now=NOW, command=["true"], lsof=self.lsof, plan_hook=hook).action, "run")
        plan = json.loads((self.camp / ".claude" / "dispatch" / "plan.json").read_text())
        self.assertEqual(plan["register_into_lane"], ["second"])
        self.assertEqual(dispatch.read_state(dispatch.state_path(self.camp)).done, ["first"])

    def test_the_prompt_names_the_commands_that_close_the_loop(self) -> None:
        text = resume_prompt(["m1"], self.camp, self.camp / ".claude" / "dispatch" / "plan.json")
        for needle in ("dispatch.py", "consume", "next-tasks --slots <N> --claim", "sync --apply", "sync` (a dry run)"):
            self.assertIn(needle, text)

    def test_a_failing_planner_never_blocks_the_launch(self) -> None:
        def boom(camp: Path, now: float) -> Path:
            raise RuntimeError("planner exploded")

        d = run(self.camp, now=NOW, command=["true"], lsof=self.lsof, plan_hook=boom)
        self.assertEqual(d.action, "run")
        self.assertEqual(json.loads((self.camp / ".claude" / "completions-ledger.json").read_text())["consumed"], ["m1"])
        self.assertIn("dispatch plan not written: RuntimeError", (self.camp / ".claude" / "completions.log").read_text())

    def test_the_default_hook_writes_a_readable_plan_next_to_not_inside_the_markers(self) -> None:
        reg = self.paths(registry_of(workload("w", unavailable_reason="n/a"))).registry
        self.write("CAMPAIGN_STATE.json", {"campaign_status": "waiting", "tasks": [{"id": "A", "status": "READY"}]})
        paths = Paths(campaign=self.camp, registry=reg, lane_home=self.lane_home)
        plan_path = dispatch.write_plan(self.camp, NOW, paths=paths, env=self.env)
        self.assertEqual(plan_path, self.camp / ".claude" / "dispatch" / "plan.json")
        plan = json.loads(plan_path.read_text())
        self.assertEqual((plan["next_tasks"], plan["campaign_status"]["status"]), (["A"], "active"))
        self.assertEqual([p.name for p in (self.camp / ".claude" / "completions").glob("*.json")], ["m1.json"])  # not mistaken for a marker


class CliSurface(Base):
    def test_cli_exit_codes_and_dry_run_default(self) -> None:
        reg = self.paths(registry_of(workload("w")))
        base = ["--campaign", str(self.camp), "--registry", str(reg.registry)]
        run_cli = lambda *a: dispatch.main([*base, *a], env=self.env, now=NOW, store=self.store)  # noqa: E731
        self.assertEqual(run_cli("sync"), 0)
        self.assertEqual(self.lane_jobs(), {})  # dry run by default
        self.assertEqual(run_cli("sync", "--apply"), 0)
        self.assertIn("w", self.lane_jobs())
        self.assertEqual(run_cli("next-tasks", "--slots", "-1"), 2)
        bad = self.root / "bad.json"
        bad.write_text(json.dumps({"schema_version": 1, "workloads": [{"id": "../x"}]}))
        self.assertEqual(dispatch.main(["--campaign", str(self.camp), "--registry", str(bad), "validate"], env=self.env), 2)
        self.assertEqual(dispatch.main(["--campaign", str(self.camp), "--registry", str(bad), "discover"], env=self.env), 2)

    def test_next_tasks_claim_hands_a_task_out_once(self) -> None:
        self.write("DISPATCH-QUEUE.json", {"tasks": [{"id": "T1", "status": "READY"}, {"id": "T2", "status": "READY"}]})
        base = ["--campaign", str(self.camp), "--registry", str(self.paths(registry_of(workload("w"))).registry), "next-tasks", "--claim"]
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            dispatch.main([*base, "--slots", "1"], env=self.env, now=NOW, store=self.store)
            dispatch.main([*base, "--slots", "1"], env=self.env, now=NOW + 5, store=self.store)
        self.assertEqual([json.loads(x)["selected"] for x in out.getvalue().replace("}\n{", "}\x00{").split("\x00")], [["T1"], ["T2"]])


LIVE_QUEUE = [  # the shape of the real DISPATCH-QUEUE.json (bare list; version "1.0"; weight "n/a" for epics; blocked_by "C4")
    {"id": "E1", "status": "EPIC_CONTAINER", "version": "epic", "weight": "n/a", "deps": [], "blocked_by": []},
    {"id": "T1", "status": "EXECUTABLE_NOW", "version": "1.0", "weight": "light", "deps": [], "blocked_by": []},
    {"id": "T2", "status": "BLOCKED_BY_DECISION", "version": "1.0", "weight": "light", "deps": [], "blocked_by": ["C4"]},
    {"id": "T3", "status": "WAITING_DEPENDENCY", "version": "1.0", "weight": "medium", "deps": ["T1"], "blocked_by": []},
    {"id": "T4", "status": "EXECUTABLE_NOW", "version": "1.2", "weight": "light", "deps": [], "blocked_by": []},
]


class LiveShapedQueue(Base):
    def loaded(self, state_tasks: list[dict[str, Any]] | None = None) -> dispatch.Loaded:
        self.write("DISPATCH-QUEUE.json", LIVE_QUEUE)
        self.write("CAMPAIGN_STATE.json", {"versions": {"MVP1.0": "in-progress", "MVP1.1": "not-started"}, "tasks": state_tasks or []})
        return load_all(self.paths(registry_of(workload("w"))), self.env, NOW, self.store)

    def test_a_bare_list_queue_is_read_and_something_is_selected(self) -> None:
        ld = self.loaded()
        self.assertEqual({t.id for t in ld.tasks}, {"E1", "T1", "T2", "T3", "T4"})
        sel = select_tasks(ld.tasks, ld.ctx, slots=3)
        self.assertEqual(sel.selected, ["T1"])  # "1.0" matches MVP1.0; the epic, the decision-blocked and the dev-ahead 1.2 do not
        self.assertIn("dependency T1 not done", sel.skipped["T3"])
        self.assertTrue(any("decision 'C4'" in p for p in sel.skipped["T2"]))
        self.assertTrue(any("version MVP1.2" in p for p in sel.skipped["T4"]))
        self.assertIn("(container)", sel.skipped["E1"][0])

    def test_a_residual_slices_task_is_a_new_slice_and_an_unknown_status_names_itself(self) -> None:
        ld = self.loaded([{"id": "T1", "status": "RESIDUAL_SLICES"}, {"id": "T9", "status": "SOMETHING_NEW", "version": "1.0"}])
        sel = select_tasks(ld.tasks, ld.ctx, slots=5)
        self.assertEqual(sel.selected, ["T1"])
        self.assertIn("unknown", sel.skipped["T9"][0])

    def test_the_newer_file_supplies_the_status_and_the_queue_supplies_the_structure(self) -> None:
        state = [{"id": "T3", "status": "WAITING_RESOURCE"}]
        queue = [{"id": "T3", "status": "EXECUTABLE_NOW", "deps": ["T1"], "weight": "heavy"}]
        by = lambda ts: {t.id: t for t in ts}  # noqa: E731
        newer_queue = by(merge_tasks(state, queue, queue_is_newer=True))["T3"]
        newer_state = by(merge_tasks(state, queue, queue_is_newer=False))["T3"]
        self.assertEqual((newer_queue.status, newer_state.status), ("EXECUTABLE_NOW", "WAITING_RESOURCE"))
        self.assertEqual((newer_state.deps, newer_state.weight), (["T1"], "heavy"))
        self.assertEqual((newer_queue.status_source, newer_state.status_source), ("queue", "state"))

    def test_done_in_either_source_is_final_and_versions_normalise(self) -> None:
        merged = merge_tasks([{"id": "T1", "status": "DONE"}], [{"id": "T1", "status": "READY", "version": "1.1"}], queue_is_newer=True)
        self.assertEqual((merged[0].status, merged[0].version), ("DONE", "MVP1.1"))
        self.assertEqual(
            [dispatch.normalise_version(v) for v in ("1.0", "MVP2.1", "epic", "", None)], ["MVP1.0", "MVP2.1", "epic", None, None]
        )


class FinishedLaneJobIsNotEligible(Base):
    def test_a_finished_lane_job_is_not_eligible_and_does_not_keep_the_campaign_active(self) -> None:
        reg = registry_of(workload("sim"))
        sync(reg, self.ctx(), self.store, apply=True)
        ld = load_all(self.paths(reg), self.env, NOW, self.store)
        self.assertEqual(derive_campaign_status(ld.tasks, discover(reg, ld.ctx), reg, ld.lane_jobs, ld.ctx).status, ACTIVE)  # still running
        with lane.registry(self.lane_home) as lr:
            lr["jobs"]["sim"].update(done=True, status="done")
        ld = load_all(self.paths(reg), self.env, NOW, self.store)
        verdicts = discover(reg, ld.ctx)
        self.assertFalse(verdicts[0].eligible)
        self.assertIn("lane job finished", verdicts[0].reasons[0])
        self.assertEqual(derive_campaign_status(ld.tasks, verdicts, reg, ld.lane_jobs, ld.ctx).status, COMPLETE)


class EnvDefaults(Base):
    def test_a_tool_variable_defaults_only_when_unset_and_the_file_exists(self) -> None:
        chrome = dispatch.ENV_DEFAULTS["CHROME_BIN"].replace("{HOME}", "/h")
        have = {chrome}.__contains__
        self.assertEqual(dispatch.with_env_defaults({}, Path("/h"), have)["CHROME_BIN"], chrome)
        self.assertNotIn("CHROME_BIN", dispatch.with_env_defaults({}, Path("/h"), lambda _p: False))
        self.assertEqual(dispatch.with_env_defaults({"CHROME_BIN": "/mine"}, Path("/h"), have)["CHROME_BIN"], "/mine")
        self.assertEqual(dispatch.with_env_defaults({"CHROME_BIN": ""}, Path("/h"), have)["CHROME_BIN"], chrome)

    def test_a_default_satisfies_requires_env(self) -> None:
        w = workload("chrome", requires_env=["CHROME_BIN"])
        ctx = self.ctx()
        self.assertFalse(discover(registry_of(w), ctx)[0].eligible)
        env = Env(ldm=Path(LDM), repo=self.root, home=self.root, environ={"CHROME_BIN": "/c"}, exists=lambda _p: True)
        self.assertTrue(discover(registry_of(w), Context(env=env, now=NOW, current_version="MVP1.0"))[0].eligible)


class ClaimRace(unittest.TestCase):
    """D4: two claimers that both selected the same task before either wrote must not both own it."""

    CHILD = (
        "import sys, time, json; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import dispatch\n"
        "go = Path(sys.argv[3]); camp = Path(sys.argv[2])\n"
        "while not go.exists(): time.sleep(0.001)\n"
        "print(json.dumps(dispatch.claim(camp, ['T1'], float(sys.argv[4]))))\n"
    )

    def test_exactly_one_of_two_concurrent_claimers_owns_the_task(self) -> None:
        import subprocess
        import sys

        with tempfile.TemporaryDirectory() as d:
            camp, go = Path(d) / "camp", Path(d) / "go"
            camp.mkdir()
            here = str(Path(__file__).resolve().parent)
            kids = [
                subprocess.Popen(
                    [sys.executable, "-c", self.CHILD, here, str(camp), str(go), str(NOW + i)], stdout=subprocess.PIPE, text=True
                )
                for i in range(2)
            ]  # fmt: skip
            go.write_text("")
            owned = [json.loads(k.communicate(timeout=60)[0]) for k in kids]
            self.assertEqual(sorted(owned), [[], ["T1"]])

    def test_a_live_claim_is_not_taken_over_but_a_stale_one_is(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            camp = Path(d)
            self.assertEqual(dispatch.claim(camp, ["T1"], NOW), ["T1"])
            self.assertEqual(dispatch.claim(camp, ["T1", "T2"], NOW + 10), ["T2"])
            self.assertEqual(dispatch.claim(camp, ["T1"], NOW + dispatch.CLAIM_TTL_S + 1), ["T1"])


class HostGate(Base):
    """CIB-57: `sync --apply` and `watchdog --mark` are host-local acts, refused (exit 3) on an unacknowledged host; reads are not."""

    deny = staticmethod(lambda kind, resource=None: host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "wrong machine"))

    def run_cli(self, *words: str, check: Any) -> tuple[int, str]:
        base = ["--campaign", str(self.camp), "--registry", str(self.paths(registry_of(workload("w"))).registry)]
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = dispatch.main([*base, *words], env=self.env, now=NOW, store=self.store, host_check=check)
        return rc, out.getvalue()

    def test_sync_apply_is_refused_and_registers_nothing(self) -> None:
        rc, out = self.run_cli("sync", "--apply", check=self.deny)
        self.assertEqual((rc, json.loads(out)["status"], self.lane_jobs()), (3, "NOT_ACKNOWLEDGED", {}))

    def test_sync_apply_registers_on_an_acknowledged_host_and_a_dry_run_needs_no_guard(self) -> None:
        rc, _ = self.run_cli("sync", check=lambda k, r=None: self.fail("a dry run must not need an acknowledgement"))
        self.assertEqual((rc, self.lane_jobs()), (0, {}))
        rc, _ = self.run_cli("sync", "--apply", check=host_guard.allow_all)
        self.assertEqual((rc, list(self.lane_jobs())), (0, ["w"]))

    def test_watchdog_mark_is_refused_but_a_plain_watchdog_reads(self) -> None:
        rc, out = self.run_cli("watchdog", "--mark", check=self.deny)
        self.assertEqual((rc, json.loads(out)["kind"]), (3, "process"))
        rc, _ = self.run_cli("watchdog", check=self.deny)
        self.assertEqual(rc, 0)


class RecoverClaims(Base):
    """CIB-57 (g): a claim is freed, and the fact recorded once, when its worker died without a marker or it outlived CLAIM_TTL_S."""

    def state(self) -> dispatch.DispatchState:
        return dispatch.read_state(dispatch.state_path(self.camp))

    def test_a_dead_producer_without_a_marker_frees_the_claim_now_counts_one_failure_and_records_it_once(self) -> None:
        dispatch.claim(self.camp, ["T1"], NOW)
        out = dispatch.recover_claims(self.camp, NOW + 60, {"T1": "ORPHANED_PRODUCER"})
        self.assertEqual([(r["task"], r["verdict"]) for r in out], [("T1", "LOST_MARKER")])
        st = self.state()
        self.assertEqual((st.claims, st.failures), ({}, {"T1": 1}))
        self.assertEqual(st.flagged["claim:T1"]["verdict"], "LOST_MARKER")
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + 120, {"T1": "ORPHANED_PRODUCER"}), [])  # recorded once, not again
        self.assertEqual(self.state().failures, {"T1": 1})

    def test_an_expired_claim_is_recorded_and_freed_without_counting_a_failure(self) -> None:
        dispatch.claim(self.camp, ["T1"], NOW)
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + dispatch.CLAIM_TTL_S - 1, {}), [])
        out = dispatch.recover_claims(self.camp, NOW + dispatch.CLAIM_TTL_S, {})
        self.assertEqual([(r["task"], r["verdict"]) for r in out], [("T1", "CLAIM_EXPIRED")])
        st = self.state()
        self.assertEqual((st.claims, st.failures, st.flagged["claim:T1"]["verdict"]), ({}, {}, "CLAIM_EXPIRED"))

    def test_a_live_unknown_or_finished_job_keeps_a_young_claim(self) -> None:
        dispatch.claim(self.camp, ["T1", "T2", "T3", "T4"], NOW)
        statuses = {"T1": "RUNNING", "T3": "DONE", "T4": "OVERDUE"}  # T2 has no registered job at all
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + 60, statuses), [])
        self.assertEqual(sorted(self.state().claims), ["T1", "T2", "T3", "T4"])

    def test_the_corpse_of_an_earlier_attempt_does_not_condemn_a_re_offered_task(self) -> None:
        dispatch.claim(self.camp, ["T1"], NOW)
        dispatch.recover_claims(self.camp, NOW + 1, {"T1": "ORPHANED_PRODUCER"}, {"T1": NOW + 0.5})
        dispatch.claim(self.camp, ["T1"], NOW + 100)  # offered again; the old job record still says ORPHANED_PRODUCER
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + 200, {"T1": "ORPHANED_PRODUCER"}, {"T1": NOW + 0.5}), [])
        self.assertEqual(self.state().failures, {"T1": 1})
        dead_again = {"T1": NOW + 150}  # a NEW worker registered after the re-offer and died too
        out = dispatch.recover_claims(self.camp, NOW + 300, {"T1": "ORPHANED_PRODUCER"}, dead_again)
        self.assertEqual([r["verdict"] for r in out], ["LOST_MARKER"])
        self.assertEqual(self.state().failures, {"T1": 2})

    def test_repeated_loss_quarantines_the_task_through_the_existing_failure_limit(self) -> None:
        for i in range(dispatch.MAX_TASK_FAILURES):
            dispatch.claim(self.camp, ["T1"], NOW + i)
            dispatch.recover_claims(self.camp, NOW + i + 1, {"T1": "ORPHANED_PRODUCER"})
        self.assertEqual(self.state().failures["T1"], dispatch.MAX_TASK_FAILURES)

    def make_dead_job(self, tid: str = "J1") -> None:
        import campaign_resume

        dispatch.claim(self.camp, [tid], NOW)
        campaign_resume.register_job(self.camp, tid, pid=os.getpid(), command="worker")
        job = self.camp / ".claude" / "jobs" / f"{tid}.json"
        rec = json.loads(job.read_text(encoding="utf-8"))
        rec["pid"], rec["started"] = os.getpid() + 7_000_000, NOW + 1  # a pid no process has, started after the claim
        job.write_text(json.dumps(rec), encoding="utf-8")

    def cli(self, *words: str, check: Any = None) -> tuple[int, Any]:
        out = io.StringIO()
        reg = str(self.paths(registry_of(workload("w"))).registry)
        with contextlib.redirect_stdout(out):
            rc = dispatch.main(
                ["--campaign", str(self.camp), "--registry", reg, "recover-claims", *words],
                env=self.env, now=NOW + 5, store=self.store, host_check=check,
            )  # fmt: skip
        return rc, json.loads(out.getvalue())

    def test_the_cli_reports_only_by_default_and_writes_nothing(self) -> None:
        self.make_dead_job()
        rc, body = self.cli(check=host_guard.allow_all)
        self.assertEqual((rc, [(r["verdict"], r["applied"]) for r in body]), (0, [("LOST_MARKER", False)]))
        st = self.state()
        self.assertEqual((sorted(st.claims), st.failures, st.flagged), (["J1"], {}, {}))

    def test_the_cli_apply_is_refused_on_an_unacknowledged_host_and_leaves_everything_alone(self) -> None:
        self.make_dead_job()
        deny = lambda kind, resource=None: host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "wrong machine")  # noqa: E731
        rc, body = self.cli("--apply", check=deny)
        self.assertEqual((rc, body["status"]), (3, "NOT_ACKNOWLEDGED"))
        st = self.state()
        self.assertEqual((sorted(st.claims), st.failures), (["J1"], {}))
        rc, body = self.cli("--apply", check=host_guard.allow_all)
        self.assertEqual((rc, [r["verdict"] for r in body], self.state().failures), (0, ["LOST_MARKER"], {"J1": 1}))

    def test_a_marker_that_arrived_before_the_judgement_is_never_mistaken_for_a_loss(self) -> None:
        self.make_dead_job()
        (self.camp / ".claude" / "completions").mkdir(parents=True)
        (self.camp / ".claude" / "completions" / "J1.json").write_text(json.dumps({"id": "J1", "rc": 0}), encoding="utf-8")
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + 5), [])  # judged from the files at that moment, inside the lock
        self.assertEqual(self.state().failures, {})

    def test_a_job_record_without_a_numeric_started_does_not_belong_to_the_claim(self) -> None:
        self.make_dead_job()
        job = self.camp / ".claude" / "jobs" / "J1.json"
        rec = json.loads(job.read_text(encoding="utf-8"))
        del rec["started"]
        job.write_text(json.dumps(rec), encoding="utf-8")
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + 5), [])
        self.assertEqual(dispatch.recover_claims(self.camp, NOW + 5, {"J1": "ORPHANED_PRODUCER"}, {}), [])  # injected form agrees

    def test_lose_reclaim_then_a_genuine_failure_counts_a_second_failure(self) -> None:
        dispatch.claim(self.camp, ["w"], NOW)
        dispatch.recover_claims(self.camp, NOW + 1, {"w": "ORPHANED_PRODUCER"})
        dispatch.claim(self.camp, ["w"], NOW + 100)  # re-offered; the new worker really fails
        self.assertEqual(self.state().flagged["claim:w"]["next_claim_at"], NOW + 100)
        write_marker(self.camp, "w", 1, now=NOW + 150)
        ld = load_all(self.paths(registry_of(workload("w"))), self.env, NOW + 160, self.store)
        res = consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)
        self.assertEqual((res.failed, self.state().failures, self.state().claims), (["w"], {"w": 2}, {}))

    def test_a_late_marker_of_attempt_one_neither_frees_attempt_twos_claim_nor_double_counts(self) -> None:
        dispatch.claim(self.camp, ["w"], NOW)
        dispatch.recover_claims(self.camp, NOW + 1, {"w": "ORPHANED_PRODUCER"})
        dispatch.claim(self.camp, ["w"], NOW + 100)  # attempt 2 holds a live claim
        write_marker(self.camp, "w", 1, now=NOW + 50)  # attempt 1's failure report, finished before attempt 2 was claimed
        ld = load_all(self.paths(registry_of(workload("w"))), self.env, NOW + 160, self.store)
        consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)
        st = self.state()
        self.assertEqual((sorted(st.claims), st.failures), (["w"], {"w": 1}))  # attempt 2 still owns it; attempt 1 is counted once

    def test_a_late_failure_of_an_unflagged_older_attempt_counts_once_but_keeps_the_new_claim(self) -> None:
        dispatch.claim(self.camp, ["w"], NOW + 100)
        write_marker(self.camp, "w", 1, now=NOW + 50)
        ld = load_all(self.paths(registry_of(workload("w"))), self.env, NOW + 160, self.store)
        consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)
        st = self.state()
        self.assertEqual((sorted(st.claims), st.failures), (["w"], {"w": 1}))

    def test_the_report_only_cli_marks_its_verdicts_unreliable_on_an_unacknowledged_host(self) -> None:
        self.make_dead_job()
        deny = lambda kind, resource=None: host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "wrong machine")  # noqa: E731
        with contextlib.redirect_stderr(io.StringIO()) as err:
            rc, body = self.cli(check=deny)
        self.assertEqual((rc, body[0]["host_unacknowledged"]), (0, "wrong machine"))
        self.assertIn("unreliable", err.getvalue())

    def consume_marker(self, finished_at: Any, rc: int = 1) -> None:
        marker = self.camp / ".claude" / "completions" / f"w-{abs(hash(str(finished_at)))}.json"
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps({"id": marker.stem, "workload": "w", "rc": rc, "finished_at": finished_at}), encoding="utf-8")
        ld = load_all(self.paths(registry_of(workload("w"))), self.env, NOW + 900, self.store)
        consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)

    def double_loss(self) -> None:
        dispatch.claim(self.camp, ["w"], NOW)
        dispatch.recover_claims(self.camp, NOW + 1, {"w": "ORPHANED_PRODUCER"})
        dispatch.claim(self.camp, ["w"], NOW + 100)
        dispatch.recover_claims(self.camp, NOW + 101, {"w": "ORPHANED_PRODUCER"})  # attempt 2 lost as well: the flag is rewritten

    def test_double_loss_then_attempt_ones_late_marker_still_totals_two_failures(self) -> None:
        self.double_loss()
        self.assertEqual(self.state().failures, {"w": 2})
        self.consume_marker(NOW + 50)  # attempt 1's own report, inside its window [NOW, NOW+100)
        self.assertEqual(self.state().failures, {"w": 2})

    def test_one_late_marker_discounts_one_loss_only(self) -> None:
        self.double_loss()
        self.consume_marker(NOW + 50)
        self.consume_marker(NOW + 60)  # a second failure report inside the same, already used window is a real, separate failure
        self.assertEqual(self.state().failures, {"w": 3})
        self.consume_marker(NOW + 150)  # attempt 2's own late report: its window is still open
        self.assertEqual(self.state().failures, {"w": 3})

    def test_a_marker_with_a_missing_or_string_finished_at_takes_the_most_recent_open_window_once(self) -> None:
        self.double_loss()
        self.consume_marker(None)
        self.assertEqual(self.state().failures, {"w": 2})  # discounted against attempt 2's window
        self.consume_marker("yesterday")
        self.assertEqual(self.state().failures, {"w": 2})  # and attempt 1's
        self.consume_marker("garbage")
        self.assertEqual(self.state().failures, {"w": 3})  # no open window left: a genuine failure

    def test_the_window_list_is_bounded(self) -> None:
        for i in range(12):
            dispatch.claim(self.camp, ["w"], NOW + i * 10)
            dispatch.recover_claims(self.camp, NOW + i * 10 + 1, {"w": "ORPHANED_PRODUCER"})
        self.assertEqual(len(self.state().flagged["claim:w"]["windows"]), 8)

    def test_a_late_marker_of_an_already_recovered_loss_is_not_a_second_failure(self) -> None:
        dispatch.claim(self.camp, ["w"], NOW)
        dispatch.recover_claims(self.camp, NOW + 1, {"w": "ORPHANED_PRODUCER"})
        self.assertEqual(self.state().failures, {"w": 1})
        write_marker(self.camp, "w", 1, now=NOW + 50)  # the worker's failure report finally arrives
        ld = load_all(self.paths(registry_of(workload("w"))), self.env, NOW + 60, self.store)
        res = consume(self.camp, ld.registry, ld.tasks, ld.lane_jobs)
        self.assertEqual((res.failed, self.state().failures), (["w"], {"w": 1}))


if __name__ == "__main__":
    unittest.main()
