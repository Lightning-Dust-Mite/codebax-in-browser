"""Resumable, chunked, deterministic driver for the Gate B corpus v3 validation plan (PROTOCOL V3 section 9; CIB-58).

SYNTHETIC ONLY: it never opens a label, draw, agreement file, analyzer output or heldout tree.

Heavy work: the FULL runs (V1, V2, V3, V7, V8) are measured in docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md (Optimization section:
CPU hours per check on the reference and the fast paths) and are NOT started by any test or by this module's import. Run
`python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` first (`run --admission` does it for you, retrying
for up to 10 minutes; `--procs` above 1 always does it before any worker is spawned); one heavy lane at a time.

Design:
- A JOB is one cell of one check with a total replication count. A CHUNK is a contiguous replicate range of one job. Every seed is derived
  from (base seed, cell, replicate), so a chunked, resumed, single or multi-process run gives IDENTICAL counts (tested).
- `--procs N` (1..6) runs chunks of up to N jobs at once in a spawn process pool, ONE chunk in flight per job, so `done` stays a
  contiguous prefix and the state format changes only additively (tolerated by the #329 driver). Workers never touch files; the parent
  merges and saves each finished chunk. Never run two drivers on one state at once (there is no lock).
- By default chunks run inside `sim_validate.use_fast()` (bit-identical values, random stream and counts; `sim_fast`); `--reference` runs
  the reference paths.
- The STATE file (default outside the repository, `~/.cache/codebax-gateb-v3-sim/state.json`) is written atomically after every chunk. It
  records the configuration; a resume with a different seed, resample count or chunk size is refused rather than silently mixing runs, and
  a different git revision needs `--allow-revision-change` (recorded). Each run and the CPU per engine are recorded outside the
  configuration, for `status`. Delete nothing by hand.
- RESULTS are written to a directory that is gitignored (`corpus/v3/sim-results/`); only a small summary is committed, labelled
  SMOKE/PILOT/FULL.

Commands: `plan`, `pilot`, `smoke`, `run`, `status`, `summary`.
"""

import argparse
import concurrent.futures
import contextlib
import json
import multiprocessing
import os
import subprocess
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import power_analysis as pa
import sim_fast
import sim_validate as sv

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_STATE_DIR = Path.home() / ".cache" / "codebax-gateb-v3-sim"
DEFAULT_RESULTS_DIR = REPO_ROOT / "corpus" / "v3" / "sim-results"
ADMISSION = Path.home() / "coding-agent-environment" / "scripts" / "memory-admission.py"
BASE_SEED = 20261208
FROZEN_B = 4000
ADMISSION_TIMEOUT = 120  # seconds for one admission check
STATE_VERSION = 1
MAX_PROCS = 6  # one heavy lane on a 6-core machine; the parent asks memory admission before spawning any worker

# replicates per chunk, sized so that one chunk is a few minutes of CPU (see the run plan; set from the PILOT measurement)
CHUNK_SIZE: Mapping[str, int] = {"V1": 25, "V2": 250, "V3b": 25, "V8": 25}


@dataclass(frozen=True)
class Job:
    job_id: str
    check: str
    cell: str
    total: int
    cell_obj: Any
    kwargs: Mapping[str, Any] | None = None  # forwarded to the chunk runner (tests pass scaled `setups` and a cheap `rule`)

    def chunk(self, start: int, stop: int, resamples: int, seed: int) -> sv.Counts:
        extra = dict(self.kwargs or {})
        if self.check == "V1":
            return sv.run_type1_chunk(self.cell_obj, start, stop, resamples, seed, **extra)
        if self.check == "V2":
            return sv.run_coverage_chunk(self.cell_obj, start, stop, resamples, seed, **extra)
        if self.check == "V3b":
            return sv.run_power_chunk(self.cell_obj, start, stop, resamples, seed, **extra)
        if self.check == "V8":
            return sv.run_negative_control_chunk(self.cell_obj, start, stop, resamples, seed, **extra)
        raise ValueError(f"job {self.job_id}: unknown check {self.check!r}")

    def results(self, counts: Mapping[str, int], resamples: int, seed: int, label: str) -> list[sv.CellResult]:
        if self.check == "V1":
            return [sv.type1_result(self.cell_obj, counts, resamples, seed, label)]
        if self.check == "V2":
            return sv.coverage_results(self.cell_obj, counts, resamples, seed, label)
        if self.check == "V3b":
            return sv.power_results(self.cell_obj, counts, resamples, seed, label)
        return [sv.negative_control_result(self.cell_obj, counts, resamples, seed, label)]


INFORMATIVE_REPLICATIONS = 500  # reported-only cells; not part of the 16-cell criterion


def full_jobs(v1_reps: int = pa.V1_REPLICATIONS, v3_reps: int = 500, v8_runs: int = 1000, informative: bool = False) -> list[Job]:
    """The pre-registered replicated jobs (`informative=True` adds the six reported-only V1 cells):
    V1 (16 cells), V2 (8 data cells, 24 criterion cells), V3(b) (12 cells), V8 (4 controls)."""
    jobs = [Job(f"V1|{c.name}", "V1", c.name, v1_reps, c) for c in sv.v1_grid()]
    if informative:  # rho_symbol 0, 0.5, 1.0: reported as informative, never judged (about 7 CPU hours at 500 replicates)
        jobs += [Job(f"V1|{c.name}", "V1", c.name, INFORMATIVE_REPLICATIONS, c) for c in sv.v1_informative_grid()]
    jobs += [Job(f"V2|{c.name}", "V2", c.name, max(pa.V2_REPLICATIONS.values()), c) for c in sv.v2_grid()]
    jobs += [Job(f"V3b|{c.name}", "V3b", c.name, v3_reps, c) for c in sv.v3_grid()]
    jobs += [Job(f"V8|{c}", "V8", c, v8_runs, c) for c in sv.NEGATIVE_CONTROLS]
    return jobs


# ---------------------------------------------------------------- state


def _config(seed: int, resamples: int) -> dict[str, Any]:
    return {"version": STATE_VERSION, "seed": seed, "resamples": resamples, "chunk_size": dict(CHUNK_SIZE), "revision": sv.revision()}


def load_state(path: Path, seed: int, resamples: int, allow_revision_change: bool = False) -> dict[str, Any]:
    """Load or start a state file. A different seed, resample count, chunk size or git revision is refused (mixing code revisions would mix
    runs of different code); `allow_revision_change` accepts a revision change only, and records it."""
    if not path.exists():
        return {"config": _config(seed, resamples), "jobs": {}}
    state = json.loads(path.read_text())
    stored, now = dict(state.get("config", {})), _config(seed, resamples)
    if stored != now:
        if allow_revision_change and {k: v for k, v in stored.items() if k != "revision"} == {
            k: v for k, v in now.items() if k != "revision"
        }:
            state.setdefault("revision_changes", []).append({"from": stored.get("revision"), "to": now["revision"]})
            state["config"] = now
            return state
        raise SystemExit(f"state {path} was made with a different configuration {stored} (now {now}); refusing to mix runs")
    return state


def save_state(path: Path, state: Mapping[str, Any]) -> None:
    """Atomic write: temp file in the same directory, flushed, then renamed over the state file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with tmp.open("w") as handle:
        handle.write(json.dumps(state, indent=1, sort_keys=True))
        handle.flush()
        os.fsync(handle.fileno())
    tmp.replace(path)


def _engine(fast: bool) -> str:
    return "fast" if fast else "reference"


def run_chunk(job: Job, start: int, stop: int, resamples: int, seed: int, fast: bool) -> tuple[str, int, int, sv.Counts, float]:
    """One chunk, in this process or in a worker: (job id, start, stop, counts, CPU seconds). `fast` runs it inside `sv.use_fast()`
    (bit-identical values, random stream and counts; entered here because the swap does not cross a process boundary)."""
    t0 = time.process_time()
    with sv.use_fast() if fast else contextlib.nullcontext():
        counts = job.chunk(start, stop, resamples, seed)
    return job.job_id, start, stop, counts, time.process_time() - t0


def _entry(state: dict[str, Any], job: Job) -> dict[str, Any]:
    entry = state["jobs"].setdefault(job.job_id, {"done": 0, "counts": {}, "cpu_seconds": 0.0})
    # CPU per engine, for `status`; work done before this field existed was done by the reference code (the merged #329 driver)
    entry.setdefault("cpu_by_engine", {"reference": {"reps": entry["done"], "cpu_seconds": entry["cpu_seconds"]}})
    return entry


def record_chunk(state: dict[str, Any], job: Job, start: int, stop: int, counts: Mapping[str, int], cpu: float, fast: bool) -> None:
    """Merge one finished chunk. `done` stays a contiguous prefix: a chunk is accepted only at the current `done`."""
    entry = _entry(state, job)
    if start != entry["done"]:
        raise RuntimeError(f"job {job.job_id}: chunk [{start}, {stop}) does not start at done={entry['done']}")
    entry["cpu_seconds"] += cpu
    engine = entry["cpu_by_engine"].setdefault(_engine(fast), {"reps": 0, "cpu_seconds": 0.0})
    engine["reps"] += stop - start
    engine["cpu_seconds"] += cpu
    entry["counts"] = sv.merge_counts(entry["counts"], counts)
    entry["done"] = stop


def _next_range(state: dict[str, Any], job: Job) -> tuple[int, int] | None:
    entry = _entry(state, job)
    if entry["done"] >= job.total:
        return None
    return entry["done"], min(entry["done"] + CHUNK_SIZE[job.check], job.total)


def run_job_chunks(
    job: Job,
    state: dict[str, Any],
    resamples: int,
    seed: int,
    save: Callable[[], None],
    max_chunks: int | None,
    deadline: float | None,
    fast: bool = True,
) -> int:
    """Advance one job by whole chunks in this process, saving after each. Returns the chunks run."""
    ran = 0
    while (span := _next_range(state, job)) is not None:
        if (max_chunks is not None and ran >= max_chunks) or (deadline is not None and time.time() >= deadline):
            break
        _, start, stop, counts, cpu = run_chunk(job, span[0], span[1], resamples, seed, fast)
        record_chunk(state, job, start, stop, counts, cpu, fast)
        save()
        ran += 1
    return ran


class WorkerFailed(RuntimeError):
    """A worker process died or a chunk raised; every chunk finished before it is saved, the failed chunk is not."""


def run_parallel(
    jobs: Sequence[Job],
    state: dict[str, Any],
    resamples: int,
    seed: int,
    save: Callable[[], None],
    max_chunks: int | None,
    deadline: float | None,
    procs: int,
    fast: bool = True,
) -> int:
    """Run chunks of up to `procs` jobs at once in a spawn process pool, at most ONE chunk in flight per job, so `done` stays a contiguous
    prefix and the state format changes only additively. Only this (parent) process writes the state, atomically, after every finished
    chunk. Each chunk's counts depend only on (job, start, stop, seed), so the result is independent of `procs` and of completion order.
    After the deadline or `max_chunks` no new chunk is started; chunks already running are finished and saved. Returns the chunks run."""
    if not 1 <= procs <= MAX_PROCS:
        raise ValueError(f"procs must be in 1..{MAX_PROCS}")
    waiting = [j for j in jobs if _next_range(state, j) is not None]
    submitted = ran = 0

    def may_start() -> bool:
        return (max_chunks is None or submitted < max_chunks) and (deadline is None or time.time() < deadline)

    ctx = multiprocessing.get_context("spawn")
    with concurrent.futures.ProcessPoolExecutor(max_workers=procs, mp_context=ctx) as pool:
        running: dict[concurrent.futures.Future[tuple[str, int, int, sv.Counts, float]], Job] = {}

        def start(job: Job) -> None:
            nonlocal submitted
            span = _next_range(state, job)
            assert span is not None
            running[pool.submit(run_chunk, job, span[0], span[1], resamples, seed, fast)] = job
            submitted += 1

        while waiting and len(running) < procs and may_start():
            start(waiting.pop(0))
        failure: BaseException | None = None
        while running:
            finished, _ = concurrent.futures.wait(running, return_when=concurrent.futures.FIRST_COMPLETED)
            for future in finished:
                job = running.pop(future)
                try:
                    _, lo, hi, counts, cpu = future.result()
                except BaseException as exc:  # noqa: BLE001 - recorded and re-raised after the other running chunks are saved
                    failure = failure or exc
                    continue
                record_chunk(state, job, lo, hi, counts, cpu, fast)
                save()
                ran += 1
                if failure is None and may_start():
                    try:
                        if _next_range(state, job) is not None:
                            start(job)
                        elif waiting:
                            start(waiting.pop(0))
                    except concurrent.futures.process.BrokenProcessPool as exc:
                        failure = exc
        if failure is not None:
            raise WorkerFailed(f"{type(failure).__name__}: {failure}") from failure
    return ran


def collect_results(jobs: Sequence[Job], state: Mapping[str, Any], resamples: int, seed: int, label: str) -> list[sv.CellResult]:
    out: list[sv.CellResult] = []
    for job in jobs:
        entry = state["jobs"].get(job.job_id)
        if entry and entry["done"] > 0:
            out += job.results(entry["counts"], resamples, seed, label if entry["done"] >= job.total else "PARTIAL-" + label)
    return out


# ---------------------------------------------------------------- admission


def admission_admits(retry_seconds: int = 600, interval: int = 60) -> bool:
    """`memory-admission.py check --weight heavy`; retried every `interval` seconds for up to `retry_seconds`."""
    deadline = time.time() + retry_seconds
    while True:
        try:
            proc = subprocess.run(
                [sys.executable, str(ADMISSION), "check", "--weight", "heavy"],
                capture_output=True,
                text=True,
                check=False,
                timeout=ADMISSION_TIMEOUT,
            )
        except subprocess.TimeoutExpired:
            print("admission check timed out")
        else:
            print(proc.stdout.strip())
            if proc.returncode == 0:
                return True
        if time.time() >= deadline:
            return False
        time.sleep(interval)


# ---------------------------------------------------------------- commands


def cmd_plan(args: argparse.Namespace) -> int:
    jobs = full_jobs(informative=args.informative)
    per_rep = args.seconds_per_v1_replicate
    cheap = {"V1": per_rep, "V2": per_rep * 0.34, "V3b": per_rep, "V8": per_rep}  # V2: measured 2.7 s vs 8.0 s per V1 replicate (PILOT)
    total = 0.0
    for check in ("V1", "V2", "V3b", "V8"):
        sel = [j for j in jobs if j.check == check]
        reps = sum(j.total for j in sel)
        hours = reps * cheap[check] / 3600.0
        total += hours
        print(f"{check}: jobs={len(sel)} replicates={reps} chunk={CHUNK_SIZE[check]} est_cpu_hours={hours:.1f}")
    print(f"TOTAL replicated jobs (estimate from {per_rep:.1f} s per V1 replicate): {total:.1f} CPU hours")
    print("V3a, V4, V5, V6 and V7 are small and run once (well under one hour)")
    return 0


def cmd_pilot(args: argparse.Namespace) -> int:
    """Timing of the frozen rule at the planned S and frozen B on a few replicates: PILOT, not a result."""
    out: dict[str, Any] = {"label": "PILOT", "resamples": FROZEN_B, "revision": sv.revision(), "measurements": []}
    for cell in (sv.Type1Cell(0.3, 0.0, 0.2, 5), sv.Type1Cell(0.3, 0.05, 0.9, 5)):
        out["measurements"].append({"cell": cell.name, **sv.time_replicate(cell, FROZEN_B, BASE_SEED, reps=args.reps)})
    coverage = sv.CoverageCell(0.3, 0.5, 0.01)
    t0 = time.process_time()
    sv.run_coverage_chunk(coverage, 0, args.reps, FROZEN_B, BASE_SEED)
    out["measurements"].append({"cell": "V2 " + coverage.name, "cpu_seconds_per_replicate": (time.process_time() - t0) / args.reps})
    print(json.dumps(out, indent=1))
    return 0


def smoke_results(resamples: int, seed: int) -> list[sv.CellResult]:
    """Small end-to-end run of every runner: labelled SMOKE, NOT a validation result (R far below the pre-registered counts)."""
    label = "SMOKE"
    out: list[sv.CellResult] = []
    out += sv.run_type1([sv.Type1Cell(0.3, 0.0, 0.5, 5), sv.Type1Cell(0.3, 0.05, 0.5, 1)], 30, resamples, seed, label=label)
    out += sv.run_coverage([sv.CoverageCell(0.3, 0.5, 0.01)], 120, resamples, seed, label=label)
    out += sv.run_power([sv.PowerCell(0.3, 0.0, 0.5)], 12, resamples, seed, label=label)
    out += sv.run_neff_sensitivity([sv.PowerCell(0.3, 0.05, 0.5)], 100, seed, label=label)
    out += sv.run_label_error([0.0, 0.0025, 0.01], 20, resamples, seed, label=label)
    out += sv.run_enumeration([0, 1, 2, 5, 10], resamples, seed, label=label)
    out += sv.run_negative_controls(8, resamples, seed, label=label)
    return out


def cmd_smoke(args: argparse.Namespace) -> int:
    t0 = time.process_time()
    results = smoke_results(args.resamples, BASE_SEED)
    weights = sv.run_sampling_weights_checks()
    holm = {str(n): sv.holm_exact_fwer(n) for n in (1767, 2000, 4000)}
    doc = {
        "label": "SMOKE",
        "statement": (
            "SMOKE run proving the pipeline executes; replications and resamples are far below the pre-registered values; "
            "NOT the V1/V2/V3 result; every 'failed' flag below is computed at the tiny smoke R and is NOT a criterion verdict"
        ),
        "resamples": args.resamples,
        "seed": BASE_SEED,
        "revision": sv.revision(),
        "cpu_seconds": time.process_time() - t0,
        "V4": weights,
        "V6b_holm_exact_fwer_five_independent_nulls": holm,
        "enumeration_checks_small_k": sv.enumeration_checks([r for r in results if r.check == "V7"]),
        "cells": [r.to_json() for r in results],
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(doc, indent=1, sort_keys=True) + "\n")
    print(f"wrote {args.out} ({len(results)} cells, {doc['cpu_seconds']:.0f} CPU s)")
    return 0


def bootstrap_path(fast: bool) -> str:
    if not fast:
        return "reference (binomialvariate)"
    if sim_fast.inline_binomial_matches_stdlib():
        return "fast-inline"
    return "fast-cp, bootstrap fallback to binomialvariate (self-check failed)"


def cmd_run(args: argparse.Namespace) -> int:
    fast = not args.reference
    if (args.admission or args.procs > 1) and not admission_admits():
        print("BLOCKED: memory admission did not ADMIT heavy work; nothing was started (no worker spawned)")
        return 3
    state_path = args.state_dir / "state.json"
    state = load_state(state_path, BASE_SEED, args.resamples, args.allow_revision_change)
    jobs = [j for j in full_jobs(informative=args.informative) if not args.check or j.check in args.check]
    deadline = time.time() + args.max_minutes * 60 if args.max_minutes else None
    run: dict[str, Any] = {
        "revision": sv.revision(),
        "engine": _engine(fast),
        "bootstrap": bootstrap_path(fast),
        "procs": args.procs,
        "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "chunks": 0,
        "replicates": 0,
        "cpu_seconds": 0.0,
        "wall_seconds": 0.0,
    }
    state.setdefault("runs", []).append(run)
    print(f"engine {run['engine']}, bootstrap {run['bootstrap']}, procs {args.procs}, revision {run['revision']}")
    t_wall = time.time()
    before = {j.job_id: dict(state["jobs"].get(j.job_id, {"done": 0, "cpu_seconds": 0.0})) for j in jobs}

    def save() -> None:
        run["wall_seconds"] = time.time() - t_wall
        run["replicates"] = sum(state["jobs"].get(j.job_id, {}).get("done", 0) - before[j.job_id]["done"] for j in jobs)
        run["cpu_seconds"] = sum(state["jobs"].get(j.job_id, {}).get("cpu_seconds", 0.0) - before[j.job_id]["cpu_seconds"] for j in jobs)
        save_state(state_path, state)

    def chunk_saved() -> None:  # called once per merged chunk, so the count is right even when a worker failure ends the run
        run["chunks"] += 1
        save()

    chunks = 0
    try:
        if args.procs > 1:
            chunks = run_parallel(jobs, state, args.resamples, BASE_SEED, chunk_saved, args.max_chunks, deadline, args.procs, fast)
        else:
            for job in jobs:
                left = None if args.max_chunks is None else args.max_chunks - chunks
                if left is not None and left <= 0:
                    break
                chunks += run_job_chunks(job, state, args.resamples, BASE_SEED, chunk_saved, left, deadline, fast)
                if deadline is not None and time.time() >= deadline:
                    break
    except WorkerFailed as exc:
        print(f"FAILED: {exc}; every chunk finished before the failure is saved in {state_path}; rerun the same command to resume")
        return 4
    finally:
        save()
    results = collect_results(jobs, state, args.resamples, BASE_SEED, "FULL")
    args.results_dir.mkdir(parents=True, exist_ok=True)
    (args.results_dir / "results.json").write_text(json.dumps([r.to_json() for r in results], indent=1, sort_keys=True) + "\n")
    print(f"ran {chunks} chunks; wrote {len(results)} cell results under {args.results_dir}")
    return 0


def _per_rep(engine: Mapping[str, Any] | None) -> float | None:
    return engine["cpu_seconds"] / engine["reps"] if engine and engine.get("reps") else None


def status_lines(state: Mapping[str, Any], jobs: Sequence[Job], seed: int, resamples: int) -> list[str]:
    """Read-only progress report: per-job completion, CPU seconds per replicate by engine (reference = the merged #329 code, fast =
    `sv.use_fast`), the measured speedup per check, the recorded runs and revision changes, and the remaining CPU hours."""
    config = state.get("config", {})
    lines = [f"state revision {config.get('revision')}; this code {sv.revision()}"]
    if config.get("seed") != seed or config.get("resamples") != resamples:
        lines.append(f"WARNING: state seed/resamples {config.get('seed')}/{config.get('resamples')} differ from {seed}/{resamples}")
    lines += [f"revision change {c.get('from')} -> {c.get('to')}" for c in state.get("revision_changes", [])]
    by_check: dict[str, dict[str, float]] = {}
    for job in jobs:
        entry = state["jobs"].get(job.job_id, {})
        done = entry.get("done", 0)
        engines = entry.get("cpu_by_engine") or {"reference": {"reps": done, "cpu_seconds": entry.get("cpu_seconds", 0.0)}}
        agg = by_check.setdefault(job.check, {"done": 0, "total": 0, "ref_reps": 0, "ref_cpu": 0.0, "fast_reps": 0, "fast_cpu": 0.0})
        agg["done"] += done
        agg["total"] += job.total
        for name, key in (("reference", "ref"), ("fast", "fast")):
            e = engines.get(name)
            if e:
                agg[f"{key}_reps"] += e["reps"]
                agg[f"{key}_cpu"] += e["cpu_seconds"]
        if done:
            rates = ", ".join(f"{n} {_per_rep(e):.2f} s/rep" for n, e in sorted(engines.items()) if _per_rep(e) is not None)
            lines.append(f"{job.job_id}: {done}/{job.total} ({100.0 * done / job.total:.1f}%) {rates}")
    remaining_cpu = 0.0
    for check, a in by_check.items():
        ref = a["ref_cpu"] / a["ref_reps"] if a["ref_reps"] else None
        fst = a["fast_cpu"] / a["fast_reps"] if a["fast_reps"] else None
        speed = f"speedup {ref / fst:.2f}x" if ref and fst else "speedup n/a (needs both engines on this check)"
        per = fst or ref
        left = a["total"] - a["done"]
        if per is not None:
            remaining_cpu += left * per
        ref_text = "n/a" if ref is None else f"{ref:.2f}"
        fast_text = "n/a" if fst is None else f"{fst:.2f}"
        lines.append(f"{check}: {int(a['done'])}/{int(a['total'])} replicates; reference {ref_text} s/rep, fast {fast_text} s/rep; {speed}")
    for run in state.get("runs", []):
        wall = run.get("wall_seconds") or 0.0
        rate = f"{3600.0 * run['replicates'] / wall:.0f} replicates per wall hour" if wall > 0 else "no wall time"
        head = f"run {run.get('started')} {run.get('engine')} procs {run.get('procs')} rev {str(run.get('revision'))[:8]}"
        lines.append(f"{head}: {run.get('chunks')} chunks, {run.get('replicates')} replicates, {rate}")
    done = sum(a["done"] for a in by_check.values())
    total = sum(a["total"] for a in by_check.values())
    cpu = sum(e.get("cpu_seconds", 0.0) for e in state["jobs"].values())
    lines.append(f"replicates done {int(done)}/{int(total)}; cpu hours so far {cpu / 3600.0:.2f}")
    lines.append(f"remaining at the measured rates (checks without a rate excluded): {remaining_cpu / 3600.0:.1f} CPU hours")
    return lines


def cmd_status(args: argparse.Namespace) -> int:
    """Read-only: never writes the state and never refuses a revision difference (it reports it)."""
    path = args.state_dir / "state.json"
    if not path.exists():
        print(f"no state at {path}")
        return 0
    state = json.loads(path.read_text())
    print("\n".join(status_lines(state, full_jobs(informative=args.informative), BASE_SEED, args.resamples)))
    return 0


def _procs(text: str) -> int:
    value = int(text)
    if not 1 <= value <= MAX_PROCS:
        raise argparse.ArgumentTypeError(f"--procs must be in 1..{MAX_PROCS}")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Gate B v3 validation driver (synthetic only; heavy runs need memory admission).")
    sub = parser.add_subparsers(dest="command", required=True)
    plan = sub.add_parser("plan", help="print the job table and the CPU-hour estimate")
    plan.add_argument("--seconds-per-v1-replicate", type=float, default=8.0)
    plan.add_argument("--informative", action="store_true")
    plan.set_defaults(func=cmd_plan)
    pilot = sub.add_parser("pilot", help="time a few replicates at the planned S and frozen B (PILOT)")
    pilot.add_argument("--reps", type=int, default=2)
    pilot.set_defaults(func=cmd_pilot)
    smoke = sub.add_parser("smoke", help="small end-to-end run of every runner (SMOKE)")
    smoke.add_argument("--resamples", type=int, default=400)
    smoke.add_argument("--out", type=Path, default=REPO_ROOT / "corpus" / "v3" / "SIM-SMOKE-SUMMARY.json")
    smoke.set_defaults(func=cmd_smoke)
    for name, func in (("run", cmd_run), ("status", cmd_status)):
        p = sub.add_parser(name)
        p.add_argument("--state-dir", type=Path, default=DEFAULT_STATE_DIR)
        p.add_argument("--results-dir", type=Path, default=DEFAULT_RESULTS_DIR)
        p.add_argument("--resamples", type=int, default=FROZEN_B)
        p.add_argument("--check", action="append", choices=["V1", "V2", "V3b", "V8"])
        p.add_argument("--max-chunks", type=int)
        p.add_argument("--max-minutes", type=float)
        p.add_argument("--admission", action="store_true", help="require memory-admission ADMIT before starting (retries up to 10 minutes)")
        p.add_argument("--informative", action="store_true", help="also run the six reported-only V1 cells (500 replicates each)")
        p.add_argument(
            "--allow-revision-change", action="store_true", help="resume a state made at another git revision (recorded in the state)"
        )
        p.add_argument(
            "--procs", type=_procs, default=1, help=f"worker processes 1..{MAX_PROCS}; above 1 always asks memory admission first"
        )
        p.add_argument("--reference", action="store_true", help="run the reference code paths instead of the bit-identical fast ones")
        p.set_defaults(func=func)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
