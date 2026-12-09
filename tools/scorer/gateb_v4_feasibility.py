"""EXPLORATORY feasibility probe for the Gate B v4 amendment design (CIB-58). NOT a validation run; nothing here is frozen.

AI-assisted, HUMAN-UNVERIFIED. SYNTHETIC ONLY: reuses `sim_population` (the V3 simulation population and Beta-binomial machinery) and the
frozen `corpus_stats` arithmetic. No label, draw, agreement file, analyzer output or heldout tree is read.

What it shows (one language, TypeScript definition precision, one test at the Bonferroni alpha 0.05/6, S = 4,500, 20 repositories):
the PASS rate of three decision rules under two readings of "the true rate":
- `super`: v3 reading. Repository effects are redrawn each replicate; truth = the superpopulation mean (target or the design alternative).
- `cond`: R4 reading ("among the named repositories"). The repository effects of a replicate are first rescaled so that the realised
  FRAME pooled error rate equals the target (or the design alternative) exactly, then the symbol sample is drawn. Truth = the frame rate.
Rules (all computed on the SAME replicate, so rule differences are not Monte Carlo noise):
- `v3_cp`: the CP-on-effective-counts component of the frozen v3 rule (deff = max(linearised symbol, linearised repository, Kish at
  rho 0.1), also at stress rho 0.3). The two cluster bootstraps are OMITTED for speed (about 45% of the cost): they can only lower a bound,
  so the PASS rate of this proxy is an UPPER bound on the PASS rate of the full v3 rule.
- `cond_cp`: the same without the repository linearised term (repositories are fixed strata under R4).
- `struct_cp`: `cond_cp` plus a structural repository cap n_eff <= R_eff / rho_repo,min (R_eff = Kish effective number of repositories).

LOW RESOLUTION: a few hundred replicates per cell resolve rates of about 0.02 or more; it cannot show a rate of 0.008 is met. It
indicates direction and size only. The pre-registered v4 validation (design doc section 6) is the evidence, this is not.
"""

import argparse
import json
import random
import time
from collections.abc import Sequence
from dataclasses import dataclass

import corpus_stats as cs
import power_analysis as pa
import sim_population as sp

TARGET_ERR = 1.0 - cs.DEFAULT_TARGETS["definition_precision"]
ALPHA = pa.FWER / 6  # Bonferroni alpha of the 6-test family (the planning alpha)
S, N_FRAME, N_REPOS = 4500, 170214, 20
RHO_REPO_MIN_STRUCT = 0.01  # a candidate structural value (one of the v3 C2 values); exploratory
Units = list[tuple[int, int]]


@dataclass(frozen=True)
class Cell:
    mode: str  # "super" or "cond"
    truth: str  # "null" (error rate = target error) or "alt" (1/3 of it)
    rho_symbol: float
    rho_repo: float
    f: float


def _repo_rates(rng: random.Random, mean: float, rho_repo: float, mode: str, frame_weight: Sequence[float]) -> list[float]:
    rates = [sp.beta_rate(rng, mean, rho_repo) for _ in range(N_REPOS)]
    if mode == "cond":  # rescale (with capping) so the frame pooled rate is exactly `mean`
        for _ in range(8):
            pooled = sum(w * r for w, r in zip(frame_weight, rates, strict=True))
            if pooled <= 0.0:
                break
            rates = [min(1.0, r * mean / pooled) for r in rates]
    return rates


def _lin_deff(units: Units) -> float:
    return cs.linearised_deff(units)


def _passes(num: int, den: int, deff: float) -> bool:
    """`cp_lower(s_eff, n_eff, ALPHA) >= target` iff the exact p-value is <= ALPHA (documented equivalence of `cp_pvalue`); much faster."""
    s_eff, n_eff = cs.effective_counts(num, den, deff)
    return n_eff > 0 and cs.cp_pvalue(s_eff, n_eff, cs.DEFAULT_TARGETS["definition_precision"]) <= ALPHA


def _decide(sym: Units, repo: Units, repo_trials: Sequence[int]) -> dict[str, bool]:
    num, den = sum(u for u, _ in sym), sum(d for _, d in sym)
    size_w = sum(d * d for _, d in sym if d > 0) / den
    lin_sym, lin_repo = _lin_deff(sym), _lin_deff(repo)
    kish_nom, kish_str = cs.kish_deff(max(size_w, 1.0), 0.1), cs.kish_deff(max(size_w, 1.0), cs.STRESS_ICC)
    out: dict[str, bool] = {}
    for name, measured in (("v3_cp", max(lin_sym, lin_repo)), ("cond_cp", lin_sym)):
        nominal, stress = max(measured, kish_nom), max(measured, kish_str)
        out[name] = _passes(num, den, nominal) and _passes(num, den, stress)
    r_eff = sum(repo_trials) ** 2 / sum(t * t for t in repo_trials)  # Kish effective number of repositories (by trials)
    cap_deff = max(1.0, den / (r_eff / RHO_REPO_MIN_STRUCT))
    stress = max(lin_sym, kish_str, cap_deff)
    nominal = max(lin_sym, kish_nom, cap_deff)
    out["struct_cp"] = _passes(num, den, nominal) and _passes(num, den, stress)
    return out


def run_cell(cell: Cell, reps: int, seed: int) -> dict[str, float]:
    rates0 = {m: 0.0 for m in cs.METRICS}
    spec = sp.PopulationSpec(
        "TypeScript", tuple(sp.synthetic_repo_sizes(N_REPOS)), N_FRAME, "dev_mixture", cell.f, 1.0, rates0, 0.0, 0.0, 1
    )
    pop = sp.build_population(spec)
    frame_m = [0] * N_REPOS
    for r, m in zip(pop.repo_of, pop.answered, strict=True):
        frame_m[r] += m
    weight = [m / sum(frame_m) for m in frame_m]
    mean = TARGET_ERR * (1.0 if cell.truth == "null" else pa.DESIGN_ALTERNATIVE_FRACTION)
    pi_star = pa.sampling_rate(S, N_FRAME)
    passes = {"v3_cp": 0, "cond_cp": 0, "struct_cp": 0}
    pooled_below_half = 0
    for rep in range(reps):
        rng = random.Random(sp.derive_seed(seed, cell.mode, cell.truth, cell.rho_symbol, cell.rho_repo, cell.f, rep))
        rates = _repo_rates(rng, mean, cell.rho_repo, cell.mode, weight)
        pooled_below_half += sum(w * r for w, r in zip(weight, rates, strict=True)) < 0.5 * TARGET_ERR
        sample = sp.draw_sample(pop, pi_star, sp.derive_seed(seed, "draw", rep))
        sym: Units = []
        repo_tot: dict[int, tuple[int, int]] = {}
        for s in sample:
            if s.answered == 0:
                continue
            wrong = rng.binomialvariate(s.answered, sp.beta_rate(rng, rates[s.repo], cell.rho_symbol))
            sym.append((s.answered - wrong, s.answered))
            u, d = repo_tot.get(s.repo, (0, 0))
            repo_tot[s.repo] = (u + s.answered - wrong, d + s.answered)
        repo = list(repo_tot.values())
        for name, ok in _decide(sym, repo, [d for _, d in repo]).items():
            passes[name] += ok
    result: dict[str, float] = {k: v / reps for k, v in passes.items()}
    result["share_realised_pooled_rate_below_half_target"] = pooled_below_half / reps
    return result


def main() -> None:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("--reps", type=int, default=120)
    ap.add_argument("--seed", type=int, default=20261210)
    args = ap.parse_args()
    started = time.process_time()
    rows = []
    for mode in ("super", "cond"):
        for truth in ("null", "alt"):
            cell = Cell(mode, truth, 0.3, 0.05, 0.5)
            res = run_cell(cell, args.reps, args.seed)
            rows.append({"cell": f"{mode}|{truth}|rs0.3|rr0.05|f0.5", "reps": args.reps, **res})
    report = {"label": "EXPLORATORY, NOT VALIDATION", "cpu_seconds": round(time.process_time() - started, 1), "rows": rows}
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
