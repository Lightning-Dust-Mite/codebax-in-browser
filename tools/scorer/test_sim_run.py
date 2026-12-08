"""Tests for sim_run (the resumable chunked driver). No full run is started; chunks use scaled populations and a cheap rule."""

import contextlib
import io
import json
import subprocess
import tempfile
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
