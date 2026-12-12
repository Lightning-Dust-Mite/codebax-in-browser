"""Gate B v4 repository-concentration FULL-RULE probe (CIB-58, finding F1). DRAFT, NOT a validation run, nothing here is frozen.

AI-assisted, HUMAN-UNVERIFIED. SYNTHETIC ONLY: no label, draw, agreement file, analyzer output or heldout tree is read. Implements the
design of
`docs/engineering/proposals/CIB-58-gate-b-f1-concentration-probe-DRAFT.md`: on 10 fixed concentrated frames (repository error rates fixed,
one or
two repositories carry all errors, frame pooled rate exactly at the 1% target) it counts, on the SAME simulated samples, the passes of

- `m1`: v3 single-metric rule minus the repository terms (CP on effective counts at nominal and stress ICC with the symbol linearised deff
and
  the Kish term, and the symbol cluster bootstrap);
- `m2`: `m1` plus the structural cap n_eff <= R_eff / rho_max (rho_max 0.01; R_eff = Kish effective repository count by trials);
- `v3`: the frozen-rule analogue WITH the repository linearised deff and the repository bootstrap (control; expected 0 passes: a pass
flags a
  harness fault, outcome O4).

Decision per DRAFT section 3: a frame FAILS a rule iff its pass count reaches `power_analysis.critical_count(reps, 0.05/6, 0.01/10)`. A
secondary
power check (conditional alternative, one third of the permitted error, rho_repo in {0, 0.05, 0.2}) is reported with its one-sided 99% CP
lower
bound against 0.70 (rho_symbol 0.3). Heavy: run only in the lane after `memory-admission.py check --weight heavy` prints ADMIT.
"""

import argparse
import json
import multiprocessing
import random
import time
from collections.abc import Sequence
from functools import lru_cache
from typing import Any

import corpus_stats as cs
import gateb_v4_feasibility as gf
import power_analysis as pa
import sim_population as sp
import sim_validate as sv

SEED = 20261212  # fresh seed: excludes exploratory 20261210 and pilot/probe 20261211; a re-run needs a NEW declared seed
ALPHA = gf.ALPHA  # single-test Bonferroni alpha 0.05 / 6
TARGET = cs.DEFAULT_TARGETS["definition_precision"]
RHO_MAX = 0.01
RHO_SYMBOL = 0.3
F_SHARE = 0.5
N_FRAMES_LEVEL = 10  # frame-family level 0.01 / 10
FRAME_RANKS: tuple[tuple[str, tuple[int, ...]], ...] = (
    ("rank0", (0,)), ("rank1", (1,)), ("ranks8+9", (8, 9)), ("rank10", (10,)), ("rank12", (12,)),
    ("rank14", (14,)), ("rank15", (15,)), ("rank16", (16,)), ("rank17", (17,)), ("rank18", (18,)),
)  # fmt: skip
POWER_RHO_REPO = (0.0, 0.05, 0.2)
POWER_THRESHOLD = 0.70
RULES = ("m1", "m2", "v3")
Units = list[tuple[int, int]]


@lru_cache(maxsize=1)
def _population() -> tuple[sp.Population, tuple[float, ...], tuple[int, ...]]:
    spec = sp.PopulationSpec(
        "TypeScript", tuple(sp.synthetic_repo_sizes(gf.N_REPOS)), gf.N_FRAME, "dev_mixture", F_SHARE, 1.0,
        dict.fromkeys(cs.METRICS, 0.0), 0.0, 0.0, 1,
    )  # fmt: skip
    pop = sp.build_population(spec)
    frame_m = [0] * gf.N_REPOS
    for r, m in zip(pop.repo_of, pop.answered, strict=True):
        frame_m[r] += m
    total = sum(frame_m)
    weight = tuple(m / total for m in frame_m)
    order = tuple(sorted(range(gf.N_REPOS), key=lambda i: -weight[i]))
    return pop, weight, order


def frame_definitions() -> list[dict[str, Any]]:
    """The fixed concentrated frames: offending repositories (by frame-share rank), their share, and the rate that puts the pooled rate at
    target."""
    _, weight, order = _population()
    frames = []
    for label, ranks in FRAME_RANKS:
        idxs = [order[k] for k in ranks]
        share = sum(weight[i] for i in idxs)
        rate = gf.TARGET_ERR / share
        if rate > 1.0:
            raise ValueError(f"frame {label}: required error rate {rate:.3f} exceeds 1")
        frames.append({"label": label, "repos": idxs, "share": share, "rate": rate})
    return frames


def _cp_ok(num: int, den: int, deff: float) -> bool:
    s_eff, n_eff = cs.effective_counts(num, den, deff)
    return n_eff > 0 and cs.cp_pvalue(s_eff, n_eff, TARGET) <= ALPHA


def decide(sym: Units, repo: Units, resamples: int, boot_seed: int) -> dict[str, bool]:
    """Pass/fail of the three rules on one simulated sample (single metric, single test at the Bonferroni alpha)."""
    num, den = sum(u for u, _ in sym), sum(d for _, d in sym)
    if den == 0:
        return dict.fromkeys(RULES, False)
    size_w = max(sum(d * d for _, d in sym if d > 0) / den, 1.0)
    lin_sym, lin_repo = cs.linearised_deff(sym), cs.linearised_deff(repo)
    kish_nom, kish_str = cs.kish_deff(size_w, 0.1), cs.kish_deff(size_w, cs.STRESS_ICC)
    repo_trials = [d for _, d in repo if d > 0]
    r_eff = sum(repo_trials) ** 2 / sum(t * t for t in repo_trials)
    cap_deff = max(1.0, den / (r_eff / RHO_MAX))
    sym_boot = cs.bootstrap_pvalue(sv.grouped_bootstrap_ratios(sym, resamples, boot_seed), TARGET) <= ALPHA

    def cp(measured: float, cap: float = 1.0) -> bool:
        return _cp_ok(num, den, max(measured, kish_nom, cap)) and _cp_ok(num, den, max(measured, kish_str, cap))

    m1 = sym_boot and cp(lin_sym)
    m2 = sym_boot and cp(lin_sym, cap_deff)
    v3 = False
    if sym_boot and cp(max(lin_sym, lin_repo)):
        v3 = cs.bootstrap_pvalue(sv.grouped_bootstrap_ratios(repo, resamples, boot_seed + 1), TARGET) <= ALPHA
    return {"m1": m1, "m2": m2, "v3": v3}


def _sample(rates: Sequence[float], rho_symbol: float, seed: int, rep: int, tag: str) -> tuple[Units, Units]:
    pop, _, _ = _population()
    rng = random.Random(sp.derive_seed(seed, tag, rep))
    sample = sp.draw_sample(pop, pa.sampling_rate(gf.S, gf.N_FRAME), sp.derive_seed(seed, "draw", tag, rep))
    sym: Units = []
    repo_tot: dict[int, tuple[int, int]] = {}
    for s in sample:
        if s.answered == 0:
            continue
        wrong = rng.binomialvariate(s.answered, sp.beta_rate(rng, rates[s.repo], rho_symbol))
        sym.append((s.answered - wrong, s.answered))
        u, d = repo_tot.get(s.repo, (0, 0))
        repo_tot[s.repo] = (u + s.answered - wrong, d + s.answered)
    return sym, list(repo_tot.values())


def run_frame(args: tuple[str, int, int, int]) -> dict[str, Any]:
    """Pass counts of the three rules on one concentrated frame. `args` = (frame label, reps, resamples, seed); picklable for a Pool."""
    label, reps, resamples, seed = args
    frame = next(f for f in frame_definitions() if f["label"] == label)
    rates = [0.0] * gf.N_REPOS
    for i in frame["repos"]:
        rates[i] = frame["rate"]
    passes: dict[str, int] = dict.fromkeys(RULES, 0)
    for rep in range(reps):
        sym, repo = _sample(rates, RHO_SYMBOL, seed, rep, f"conc-{label}")
        for name, ok in decide(sym, repo, resamples, sp.derive_seed(seed, "boot", label, rep)).items():
            passes[name] += ok
    return {"label": label, "share": frame["share"], "rate": frame["rate"], "reps": reps, "passes": passes}


def run_power(args: tuple[float, int, int, int]) -> dict[str, Any]:
    """Pass rate of the three rules at the design alternative (conditional truth, repository effects redrawn and rescaled), one rho_repo."""
    rho_repo, reps, resamples, seed = args
    _, weight, _ = _population()
    mean = gf.TARGET_ERR * pa.DESIGN_ALTERNATIVE_FRACTION
    passes: dict[str, int] = dict.fromkeys(RULES, 0)
    for rep in range(reps):
        rng = random.Random(sp.derive_seed(seed, "power-rates", rho_repo, rep))
        rates = gf._repo_rates(rng, mean, rho_repo, "cond", weight)
        sym, repo = _sample(rates, RHO_SYMBOL, seed, rep, f"power-{rho_repo}")
        for name, ok in decide(sym, repo, resamples, sp.derive_seed(seed, "pboot", rho_repo, rep)).items():
            passes[name] += ok
    lower99 = {k: (cs.cp_lower(v, reps, 0.01) if v else 0.0) for k, v in passes.items()}
    return {"rho_repo": rho_repo, "reps": reps, "passes": passes, "lower99": lower99}


def assess(frames: Sequence[dict[str, Any]], power: Sequence[dict[str, Any]], reps: int) -> dict[str, Any]:
    """Verdict fields from the pinned criteria: per-frame FAIL iff count >= critical count; O4 iff the v3 control passes anywhere."""
    critical = pa.critical_count(reps, ALPHA, 0.01 / N_FRAMES_LEVEL)
    failed = {r: [f["label"] for f in frames if f["passes"][r] >= critical] for r in ("m1", "m2")}
    power_ok = {r: all(p["lower99"][r] >= POWER_THRESHOLD for p in power) if power else None for r in ("m1", "m2")}
    clear = {r: not failed[r] for r in failed}
    satisfied = {r: clear[r] and power_ok[r] is True for r in failed}
    # DRAFT section 3 outcomes, a complete partition checked in this order: O4, O1, O2, O5, O3.
    if any(f["passes"]["v3"] > 0 for f in frames):
        outcome = "O4_harness_fault"
    elif satisfied["m1"]:
        outcome = "O1_m1_adequate"
    elif satisfied["m2"]:
        outcome = "O2_only_m2_satisfies_founder_claim_scope"
    elif clear["m1"] or clear["m2"]:
        outcome = "O5_power_shortfall_apply_C5"
    else:
        outcome = "O3_concentration_failure_apply_C1_new_seed"
    return {"critical_count": critical, "frames_failed": failed, "power_meets_threshold": power_ok, "outcome": outcome}


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--reps", type=int, default=2500, help="replicates per concentrated frame")
    ap.add_argument("--power-reps", type=int, default=500, help="replicates per power cell (0 skips the power check)")
    ap.add_argument("--procs", type=int, default=1)
    ap.add_argument("--resamples", type=int, default=4000, help="bootstrap resamples (frozen B = 4000; lower only for tests)")
    ap.add_argument("--out", default="-", help="JSON output path ('-' = stdout)")
    args = ap.parse_args(argv)
    started = time.time()
    frame_jobs = [(label, args.reps, args.resamples, args.seed) for label, _ in FRAME_RANKS]
    power_jobs = [(rr, args.power_reps, args.resamples, args.seed) for rr in POWER_RHO_REPO] if args.power_reps > 0 else []
    with multiprocessing.Pool(args.procs) as pool:
        frames = pool.map(run_frame, frame_jobs, chunksize=1)
        power = pool.map(run_power, power_jobs, chunksize=1)
    report = {
        "label": "DRAFT FULL-RULE CONCENTRATION PROBE, NOT VALIDATION, HUMAN-UNVERIFIED, SYNTHETIC",
        "seed": args.seed, "reps": args.reps, "power_reps": args.power_reps, "resamples": args.resamples,
        "wall_seconds": round(time.time() - started, 1), "frames": frames, "power": power,
        "assessment": assess(frames, power, args.reps),
    }  # fmt: skip
    text = json.dumps(report, indent=1)
    if args.out == "-":
        print(text)
    else:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
