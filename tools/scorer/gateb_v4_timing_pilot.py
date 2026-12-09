"""Timing PILOT for the Gate B v4 validation (CIB-58): CPU seconds per replicate of the EXISTING frozen rule on the fast engine.

NOT a validation result and NOT a type-I or power estimate: only wall-free CPU time (`time.process_time`) is reported. AI-assisted,
HUMAN-UNVERIFIED. Synthetic only; no label, draw, agreement file, analyzer output or heldout tree is read. Heavy: run only through the
lane after `memory-admission.py check --weight heavy` ADMITs. A `--max-cpu-seconds` guard stops cleanly (default 330 s, about 5.5 CPU min).

Per v4-shaped cell it reports the full six-test replicate time and, by splitting the time spent inside the grouped bootstrap by cluster
count, the share used by the symbol bootstrap, by the repository bootstrap (about 20 clusters) and by everything else (CP bisection,
Holm, simulation). "Everything else + symbol bootstrap" estimates a v4 rule that drops the repository bootstrap (design doc M1).
"""

import argparse
import json
import platform
import time
from collections.abc import Sequence

import sim_population as sp
import sim_validate as sv

SEED = 20261211  # pilot seed: excluded from every confirmatory seed (design doc, seed policy)
CELLS = [sv.Type1Cell(rs, rr, f, 5) for rs in (0.1, 0.3, 1.0) for rr in (0.0, 0.05, 0.2) for f in (0.2, 0.9)]


def timed_replicates(cell: sv.Type1Cell, reps: int) -> dict[str, float]:
    spent = {"symbol_bootstrap": 0.0, "repo_bootstrap": 0.0}

    def bootstrap(clusters: sv.Units, resamples: int, seed: int) -> list[float]:
        t0 = time.process_time()
        out = sv.grouped_bootstrap_ratios(clusters, resamples, seed)
        spent["symbol_bootstrap" if len(clusters) > 100 else "repo_bootstrap"] += time.process_time() - t0
        return out

    nulls = sv.null_keys(cell)
    rates = {lang: sv.error_rates(nulls, lang) for lang in sv.LANGUAGES}
    for setup in sv.LANGUAGES.values():
        sv._population(setup, cell.target_share, 1)  # warm the population cache (excluded from the timing)
    total = 0.0
    for rep in range(reps):
        t0 = time.process_time()
        outcomes = sv.simulate_outcomes(sv.LANGUAGES, rates, cell.rho_symbol, cell.rho_repo, cell.target_share, SEED, tag=(cell.name, rep))
        sv.evaluate_frozen(outcomes, resamples=4000, seed=sp.derive_seed(SEED, cell.name, rep, "bootstrap"), bootstrap=bootstrap)
        total += time.process_time() - t0
    per = total / reps
    return {
        "cpu_s_per_replicate": per,
        "symbol_bootstrap_s": spent["symbol_bootstrap"] / reps,
        "repo_bootstrap_s": spent["repo_bootstrap"] / reps,
        "other_s": per - (spent["symbol_bootstrap"] + spent["repo_bootstrap"]) / reps,
        "est_without_repo_bootstrap_s": per - spent["repo_bootstrap"] / reps,
    }


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Gate B v4 timing pilot (CPU seconds per replicate; not a result)")
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--v2-reps", type=int, default=10)
    ap.add_argument("--max-cpu-seconds", type=float, default=330.0)
    args = ap.parse_args(argv)
    started = time.process_time()
    rows: list[dict[str, object]] = []
    stopped = False
    for cell in CELLS:
        if time.process_time() - started > args.max_cpu_seconds:
            stopped = True
            break
        rows.append({"cell": cell.name, "reps": args.reps, **timed_replicates(cell, args.reps)})
    t0 = time.process_time()
    sv.run_coverage_chunk(sv.CoverageCell(0.3, 0.5, 0.01), 0, args.v2_reps, 4000, SEED)
    v2 = (time.process_time() - t0) / args.v2_reps
    report = {
        "label": "PILOT (timing only, not a result)",
        "revision": sv.revision(),
        "host": f"{platform.machine()} {platform.system()} {platform.release()} python {platform.python_version()}",
        "pilot_seed": SEED,
        "stopped_by_cpu_guard": stopped,
        "cpu_seconds_total": round(time.process_time() - started, 1),
        "six_test_cells": rows,
        "v2_single_metric_cpu_s_per_replicate": v2,
    }
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
