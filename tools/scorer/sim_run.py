"""Resumable, chunked, deterministic driver for the Gate B corpus v3 validation plan (PROTOCOL V3 section 9; CIB-58).

SYNTHETIC ONLY: it never opens a label, draw, agreement file, analyzer output or heldout tree.

Heavy work: the FULL runs (V1, V2, V3, V7, V8) are about 150 CPU hours (measured PILOT; docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md
supersedes the protocol's earlier 100 h estimate) and are NOT started by any test or by this module's import. Run
`python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` first (`run --admission` does it for you, retrying
for up to
10 minutes); one heavy lane at a time.

Design:
- A JOB is one cell of one check with a total replication count. A CHUNK is a contiguous replicate range of one job. Every seed is derived
  from
  (base seed, cell, replicate), so a chunked run, a resumed run and a single run give IDENTICAL counts (tested).
- The STATE file (default outside the repository, `~/.cache/codebax-gateb-v3-sim/state.json`) is written atomically after every chunk. It
  records the
  configuration; a resume with a different seed, resample count or chunk size is refused rather than silently mixing runs. Delete nothing
  by hand.
- RESULTS are written to a directory that is gitignored (`corpus/v3/sim-results/`); only a small summary is committed, labelled
  SMOKE/PILOT/FULL.

Commands: `plan`, `pilot`, `smoke`, `run`, `status`, `summary`.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import power_analysis as pa
import sim_validate as sv

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_STATE_DIR = Path.home() / ".cache" / "codebax-gateb-v3-sim"
DEFAULT_RESULTS_DIR = REPO_ROOT / "corpus" / "v3" / "sim-results"
ADMISSION = Path.home() / "coding-agent-environment" / "scripts" / "memory-admission.py"
BASE_SEED = 20261208
FROZEN_B = 4000
ADMISSION_TIMEOUT = 120  # seconds for one admission check
STATE_VERSION = 1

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


def run_job_chunks(
    job: Job, state: dict[str, Any], resamples: int, seed: int, save: Callable[[], None], max_chunks: int | None, deadline: float | None
) -> int:
    """Advance one job by whole chunks, saving after each. Returns the chunks run."""
    entry = state["jobs"].setdefault(job.job_id, {"done": 0, "counts": {}, "cpu_seconds": 0.0})
    size = CHUNK_SIZE[job.check]
    ran = 0
    while entry["done"] < job.total:
        if (max_chunks is not None and ran >= max_chunks) or (deadline is not None and time.time() >= deadline):
            break
        start, stop = entry["done"], min(entry["done"] + size, job.total)
        t0 = time.process_time()
        counts = job.chunk(start, stop, resamples, seed)
        entry["cpu_seconds"] += time.process_time() - t0
        entry["counts"] = sv.merge_counts(entry["counts"], counts)
        entry["done"] = stop
        save()
        ran += 1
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


def cmd_run(args: argparse.Namespace) -> int:
    if args.admission and not admission_admits():
        print("BLOCKED: memory admission did not ADMIT heavy work; nothing was started")
        return 3
    state_path = args.state_dir / "state.json"
    state = load_state(state_path, BASE_SEED, args.resamples, args.allow_revision_change)
    jobs = [j for j in full_jobs(informative=args.informative) if not args.check or j.check in args.check]
    deadline = time.time() + args.max_minutes * 60 if args.max_minutes else None
    chunks = 0
    for job in jobs:
        left = None if args.max_chunks is None else args.max_chunks - chunks
        if left is not None and left <= 0:
            break
        chunks += run_job_chunks(job, state, args.resamples, BASE_SEED, lambda: save_state(state_path, state), left, deadline)
        if deadline is not None and time.time() >= deadline:
            break
    results = collect_results(jobs, state, args.resamples, BASE_SEED, "FULL")
    args.results_dir.mkdir(parents=True, exist_ok=True)
    (args.results_dir / "results.json").write_text(json.dumps([r.to_json() for r in results], indent=1, sort_keys=True) + "\n")
    print(f"ran {chunks} chunks; wrote {len(results)} cell results under {args.results_dir}")
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    state = load_state(args.state_dir / "state.json", BASE_SEED, args.resamples, args.allow_revision_change)
    jobs = full_jobs(informative=args.informative)
    done = sum(state["jobs"].get(j.job_id, {}).get("done", 0) for j in jobs)
    total = sum(j.total for j in jobs)
    cpu = sum(e["cpu_seconds"] for e in state["jobs"].values())
    print(f"replicates done {done}/{total}; cpu hours so far {cpu / 3600.0:.2f}")
    return 0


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
        p.set_defaults(func=func)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
