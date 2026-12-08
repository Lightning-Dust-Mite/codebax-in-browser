"""Tests for sim_run (the resumable chunked driver). No full run is started; chunks use scaled populations and a cheap rule."""

import contextlib
import io
import json
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import power_analysis as pa
import sim_run as sr
import sim_validate as sv

SMALL = {
    "TypeScript": sv.LanguageSetup("TypeScript", 700, 25_000, 12),
    "Python": sv.LanguageSetup("Python", 700, 25_000, 12),
}
B = 400


def small_job(total: int = 6) -> sr.Job:
    cell = sv.Type1Cell(0.3, 0.05, 0.5, 5)
    return sr.Job(f"V1|{cell.name}", "V1", cell.name, total, cell, {"setups": SMALL, "rule": sv.iid_cp_rule})


def crash_rule(outcomes: object, resamples: int, seed: int) -> dict[str, bool]:
    """Kills the worker process that runs it (worker-crash test); module level so a spawned worker can import it."""
    os._exit(17)


CRASH_MARKER_ENV = "SIM_RUN_TEST_CRASH_MARKER"


def crash_after_marker_rule(outcomes: object, resamples: int, seed: int) -> dict[str, bool]:
    """Waits until the parent has SAVED another chunk (the test's save hook creates the marker file named in the environment), then
    kills the worker: the order "one chunk saved, then a crash" is deterministic, not a race. Gives up after 120 s (the test then fails)."""
    marker = Path(os.environ[CRASH_MARKER_ENV])
    deadline = time.monotonic() + 120.0
    while not marker.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    os._exit(17)


def seed_rule(outcomes: object, resamples: int, seed: int) -> dict[str, bool]:
    """Seed-revealing rule: the 16 low bits of each replicate's bootstrap seed become pass flags, so the counts depend on every seed a
    chunk used (a seed that depended on the worker, the slot or the order would change them). Module level for spawned workers."""
    return {f"bit{i}": bool(seed >> i & 1) for i in range(16)}


def seed_jobs() -> list[sr.Job]:
    cells = [sv.Type1Cell(0.3, 0.05, 0.5, 5), sv.Type1Cell(0.1, 0.0, 0.9, 1), sv.Type1Cell(0.3, 0.0, 0.2, 5)]
    return [sr.Job(f"V1|{c.name}", "V1", c.name, 4, c, {"setups": SMALL, "rule": seed_rule}) for c in cells]


def small_jobs() -> list[sr.Job]:
    """Four small jobs of three kinds with the frozen rule (V1, V3b, V8), several chunks each."""
    v1 = [sv.Type1Cell(0.3, 0.05, 0.5, 5), sv.Type1Cell(0.1, 0.0, 0.9, 1)]
    jobs = [sr.Job(f"V1|{c.name}", "V1", c.name, 4, c, {"setups": SMALL}) for c in v1]
    power = sv.PowerCell(0.1, 0.0, 0.9)
    jobs.append(sr.Job(f"V3b|{power.name}", "V3b", power.name, 3, power, {"setups": SMALL}))
    jobs.append(sr.Job("V8|a_precision_0.98", "V8", "a_precision_0.98", 3, "a_precision_0.98", {"setups": SMALL}))
    return jobs


def strip_cpu(state: dict) -> dict:
    return {k: (e["done"], e["counts"]) for k, e in state["jobs"].items()}


class Jobs(unittest.TestCase):
    def test_the_pre_registered_job_table(self) -> None:
        jobs = sr.full_jobs()
        by = {c: [j for j in jobs if j.check == c] for c in ("V1", "V2", "V3b", "V8")}
        self.assertEqual([len(by[c]) for c in ("V1", "V2", "V3b", "V8")], [16, 8, 12, 4])
        self.assertTrue(all(j.total == pa.V1_REPLICATIONS for j in by["V1"]))
        self.assertTrue(all(j.total == max(pa.V2_REPLICATIONS.values()) for j in by["V2"]))
        self.assertEqual(len({j.job_id for j in jobs}), len(jobs))
        self.assertEqual(sr.FROZEN_B, 4000)

    def test_plan_prints_hours_without_running_anything(self) -> None:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), mock.patch.object(sv, "run_type1_chunk", side_effect=AssertionError("must not run")):
            self.assertEqual(sr.main(["plan"]), 0)
        self.assertIn("TOTAL replicated jobs", buf.getvalue())
        self.assertIn("V1: jobs=16 replicates=32000", buf.getvalue())


class Chunking(unittest.TestCase):
    def test_chunked_resumed_and_single_runs_agree_exactly(self) -> None:
        job = small_job(6)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(sr.CHUNK_SIZE, {"V1": 2}):
            path = Path(tmp) / "state.json"
            state = sr.load_state(path, 5, B)
            sr.run_job_chunks(job, state, B, 5, lambda: sr.save_state(path, state), max_chunks=1, deadline=None)
            self.assertEqual(state["jobs"][job.job_id]["done"], 2)
            resumed = sr.load_state(path, 5, B)  # a fresh process: nothing in memory
            sr.run_job_chunks(job, resumed, B, 5, lambda: sr.save_state(path, resumed), max_chunks=None, deadline=None)
            self.assertEqual(resumed["jobs"][job.job_id]["done"], 6)
            single = job.chunk(0, 6, B, 5)
            self.assertEqual(resumed["jobs"][job.job_id]["counts"], single)
            self.assertEqual(sr.run_job_chunks(job, resumed, B, 5, lambda: None, None, None), 0)  # finished: nothing left to do

    def test_a_resume_with_another_configuration_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            sr.save_state(path, {"config": sr._config(5, B), "jobs": {}})
            sr.load_state(path, 5, B)
            for seed, resamples in ((6, B), (5, 4000)):
                with self.assertRaises(SystemExit):
                    sr.load_state(path, seed, resamples)

    def test_state_is_written_atomically(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "deep" / "state.json"
            sr.save_state(path, {"a": 1})
            self.assertEqual(json.loads(path.read_text()), {"a": 1})
            self.assertEqual(sorted(p.name for p in path.parent.iterdir()), ["state.json"])  # no temp file left behind

    def test_results_of_an_unfinished_job_are_labelled_partial(self) -> None:
        job = small_job(6)
        state = {"jobs": {job.job_id: {"done": 2, "counts": job.chunk(0, 2, B, 5), "cpu_seconds": 0.0}}}
        (r,) = sr.collect_results([job], state, B, 5, "FULL")
        self.assertEqual(r.label, "PARTIAL-FULL")
        state["jobs"][job.job_id] = {"done": 6, "counts": job.chunk(0, 6, B, 5), "cpu_seconds": 0.0}
        self.assertEqual(sr.collect_results([job], state, B, 5, "FULL")[0].label, "FULL")

    def test_deadline_stops_between_chunks(self) -> None:
        job = small_job(6)
        state: dict = {"jobs": {}}
        with mock.patch.dict(sr.CHUNK_SIZE, {"V1": 2}):
            self.assertEqual(sr.run_job_chunks(job, state, B, 5, lambda: None, None, deadline=0.0), 0)


class Parallel(unittest.TestCase):
    """Deterministic multiprocessing: 1, 4 and 6 processes and the in-process loop give identical states (counts per job)."""

    def run_with(self, procs: int, jobs: list[sr.Job], fast: bool = True) -> dict:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(sr.CHUNK_SIZE, {"V1": 1, "V3b": 2, "V8": 2}):
            path = Path(tmp) / "state.json"
            state = sr.load_state(path, 5, B)
            if procs == 0:
                for job in jobs:
                    sr.run_job_chunks(job, state, B, 5, lambda: sr.save_state(path, state), None, None, fast)
            else:
                sr.run_parallel(jobs, state, B, 5, lambda: sr.save_state(path, state), None, None, procs, fast)
            on_disk = json.loads(path.read_text())
            self.assertEqual(strip_cpu(on_disk), strip_cpu(state))  # the parent saved every chunk it merged
            return state

    def test_process_count_does_not_change_counts(self) -> None:
        jobs = small_jobs()
        serial = self.run_with(0, jobs, fast=False)  # the reference code in this process
        self.assertTrue(all(serial["jobs"][j.job_id]["done"] == j.total for j in jobs))
        for procs in (1, 4, 6):
            self.assertEqual(strip_cpu(self.run_with(procs, jobs)), strip_cpu(serial), procs)

    def test_process_count_does_not_change_seed_revealing_counts(self) -> None:
        jobs = seed_jobs()
        serial = self.run_with(0, jobs, fast=False)
        for procs in (2, 3, 6):
            self.assertEqual(strip_cpu(self.run_with(procs, jobs)), strip_cpu(serial), procs)

    def test_the_seed_revealing_counts_do_depend_on_the_seed(self) -> None:
        jobs = seed_jobs()
        with mock.patch.dict(sr.CHUNK_SIZE, {"V1": 1}):
            at = {s: {"jobs": {}} for s in (5, 6)}
            for seed, state in at.items():
                for job in jobs:
                    sr.run_job_chunks(job, state, B, seed, lambda: None, None, None)
        self.assertNotEqual(strip_cpu(at[5]), strip_cpu(at[6]))  # so a wrong seed in any worker cannot go unnoticed

    def test_engines_are_recorded_per_job(self) -> None:
        state = self.run_with(2, small_jobs()[:2])
        for entry in state["jobs"].values():
            self.assertEqual(entry["cpu_by_engine"]["fast"]["reps"], entry["done"])
            self.assertEqual(entry["cpu_by_engine"]["reference"]["reps"], 0)

    def test_a_worker_crash_keeps_every_finished_chunk_and_resumes(self) -> None:
        good = small_job(4)
        bad_cell = sv.Type1Cell(0.1, 0.0, 0.2, 5)
        bad = sr.Job(f"V1|{bad_cell.name}", "V1", bad_cell.name, 2, bad_cell, {"setups": SMALL, "rule": crash_rule})
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(sr.CHUNK_SIZE, {"V1": 2}):
            path = Path(tmp) / "state.json"
            state = sr.load_state(path, 5, B)
            sr.run_job_chunks(good, state, B, 5, lambda: sr.save_state(path, state), 1, None)  # one chunk finished before the crash
            with self.assertRaises(sr.WorkerFailed):
                sr.run_parallel([good, bad], state, B, 5, lambda: sr.save_state(path, state), None, None, 2)
            saved = json.loads(path.read_text())
            self.assertGreaterEqual(saved["jobs"][good.job_id]["done"], 2)  # nothing finished was lost
            self.assertEqual(saved["jobs"].get(bad.job_id, {}).get("done", 0), 0)  # the crashed chunk is not recorded
            resumed = sr.load_state(path, 5, B)
            sr.run_parallel([good], resumed, B, 5, lambda: sr.save_state(path, resumed), None, None, 2)
            self.assertEqual(resumed["jobs"][good.job_id]["counts"], good.chunk(0, 4, B, 5))

    def test_the_run_log_counts_chunks_also_when_a_worker_fails(self) -> None:
        good = small_job(4)
        bad_cell = sv.Type1Cell(0.1, 0.0, 0.2, 5)
        bad = sr.Job(f"V1|{bad_cell.name}", "V1", bad_cell.name, 2, bad_cell, {"setups": SMALL, "rule": crash_after_marker_rule})
        real_save = sr.save_state
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "good-chunk-saved"

            def save_then_mark(path: Path, state: dict) -> None:
                real_save(path, state)
                if state["jobs"].get(good.job_id, {}).get("done", 0) >= 2:
                    marker.touch()  # releases the crashing worker only after a good chunk is on disk

            admit = mock.patch.object(sr, "admission_admits", return_value=True)
            with mock.patch.dict(sr.CHUNK_SIZE, {"V1": 2}), mock.patch.dict(os.environ, {CRASH_MARKER_ENV: str(marker)}), \
                    mock.patch.object(sr, "full_jobs", return_value=[good, bad]), mock.patch.object(sr, "save_state", save_then_mark), \
                    admit, contextlib.redirect_stdout(io.StringIO()):  # fmt: skip
                rc = sr.main(["run", "--procs", "2", "--resamples", str(B), "--state-dir", tmp, "--results-dir", tmp])
            self.assertEqual(rc, 4)
            self.assertTrue(marker.exists())
            saved = json.loads((Path(tmp) / "state.json").read_text())
        run = saved["runs"][-1]
        self.assertEqual(run["chunks"] * 2, run["replicates"])  # unconditional: the log matches what was merged
        self.assertGreaterEqual(run["replicates"], 2)
        self.assertEqual(run["replicates"], saved["jobs"][good.job_id]["done"])
        self.assertEqual(saved["jobs"].get(bad.job_id, {}).get("done", 0), 0)

    def test_a_chunk_that_does_not_start_at_done_is_refused(self) -> None:
        job = small_job(4)
        state: dict = {"jobs": {}}
        with self.assertRaises(RuntimeError):
            sr.record_chunk(state, job, 2, 4, {"reps": 2}, 0.0, True)

    def test_deadline_and_max_chunks_start_nothing_new(self) -> None:
        jobs = small_jobs()
        state: dict = {"jobs": {}}
        self.assertEqual(sr.run_parallel(jobs, state, B, 5, lambda: None, None, 0.0, 2), 0)
        self.assertEqual(sr.run_parallel(jobs, state, B, 5, lambda: None, 0, None, 2), 0)
        with self.assertRaises(ValueError):
            sr.run_parallel(jobs, state, B, 5, lambda: None, None, None, sr.MAX_PROCS + 1)

    def test_more_than_one_process_always_asks_admission_and_spawns_nothing_when_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(sr, "admission_admits", return_value=False) as admits, \
                mock.patch.object(sr, "run_parallel", side_effect=AssertionError("must not spawn")):  # fmt: skip
            with contextlib.redirect_stdout(io.StringIO()):
                rc = sr.main(["run", "--procs", "4", "--state-dir", tmp, "--results-dir", tmp])
            self.assertEqual(rc, 3)
            admits.assert_called_once()
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_procs_is_capped(self) -> None:
        for bad in ("0", str(sr.MAX_PROCS + 1)):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                sr.main(["run", "--procs", bad])


class Status(unittest.TestCase):
    def test_status_reads_another_revision_without_writing_and_reports_speedup(self) -> None:
        job = sr.full_jobs()[0]
        old_entry = {"done": 100, "counts": {"reps": 100, "fwer": 0}, "cpu_seconds": 800.0}
        state = {"config": {**sr._config(sr.BASE_SEED, sr.FROZEN_B), "revision": "0000old"}, "jobs": {job.job_id: old_entry}}
        sr.record_chunk(state, job, 100, 125, {"reps": 25, "fwer": 0}, 50.0, True)  # the old entry migrates to "reference"
        self.assertEqual(state["jobs"][job.job_id]["cpu_by_engine"]["reference"], {"reps": 100, "cpu_seconds": 800.0})
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            sr.save_state(path, state)
            before = path.read_bytes()
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                self.assertEqual(sr.main(["status", "--state-dir", tmp]), 0)
            self.assertEqual(path.read_bytes(), before)  # read-only
        out = buf.getvalue()
        self.assertIn("state revision 0000old", out)
        self.assertIn(f"{job.job_id}: 125/2000", out)
        self.assertIn("speedup 4.00x", out)  # 8.0 s per replicate on the reference path, 2.0 s on the fast one


class Revision(unittest.TestCase):
    def test_a_state_from_another_revision_is_refused_unless_explicitly_allowed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            old = {**sr._config(5, B), "revision": "0000old"}
            sr.save_state(path, {"config": old, "jobs": {"j": {"done": 1, "counts": {}, "cpu_seconds": 0.0}}})
            with self.assertRaises(SystemExit):
                sr.load_state(path, 5, B)
            state = sr.load_state(path, 5, B, allow_revision_change=True)
            self.assertEqual(state["revision_changes"], [{"from": "0000old", "to": sv.revision()}])
            self.assertEqual(state["jobs"]["j"]["done"], 1)
            with self.assertRaises(SystemExit):  # the override never excuses another seed or resample count
                sr.load_state(path, 6, B, allow_revision_change=True)

    def test_informative_cells_are_opt_in(self) -> None:
        base, extra = sr.full_jobs(), sr.full_jobs(informative=True)
        self.assertEqual(len(extra) - len(base), 6)
        added = [j for j in extra if j.job_id not in {b.job_id for b in base}]
        self.assertTrue(all(j.cell_obj.informative and j.total == sr.INFORMATIVE_REPLICATIONS for j in added))


class Admission(unittest.TestCase):
    def test_a_hanging_admission_check_times_out_and_does_not_admit(self) -> None:
        def hang(*args: object, **kwargs: object) -> None:
            self.assertEqual(kwargs["timeout"], sr.ADMISSION_TIMEOUT)
            raise subprocess.TimeoutExpired("memory-admission", sr.ADMISSION_TIMEOUT)

        with mock.patch.object(sr.subprocess, "run", side_effect=hang), contextlib.redirect_stdout(io.StringIO()):
            self.assertFalse(sr.admission_admits(retry_seconds=0))

    def test_run_is_blocked_without_admission_and_creates_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(sr, "admission_admits", return_value=False):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = sr.main(["run", "--admission", "--state-dir", tmp, "--results-dir", tmp, "--max-chunks", "1"])
            self.assertEqual(rc, 3)
            self.assertIn("BLOCKED", buf.getvalue())
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_parser_rejects_unknown_commands_and_checks(self) -> None:
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            sr.main(["run", "--check", "V9"])


class RepositoryHygiene(unittest.TestCase):
    def test_results_directory_is_gitignored_and_state_is_outside_the_repository(self) -> None:
        ignore = (sr.REPO_ROOT / ".gitignore").read_text()
        self.assertIn("corpus/v3/sim-results/", ignore)
        self.assertNotIn(str(sr.REPO_ROOT), str(sr.DEFAULT_STATE_DIR))
        self.assertTrue(str(sr.DEFAULT_RESULTS_DIR).startswith(str(sr.REPO_ROOT / "corpus" / "v3")))


if __name__ == "__main__":
    unittest.main()
