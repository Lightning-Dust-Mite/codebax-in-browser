"""Scorer for SERVED (Tier A) definition precision of the Gate B PARTIAL bucket (ADR-0016 6.2.1; docs/corpus/PARTIAL-BUCKET.md).

One metric is tested: definition precision among SERVED sites of heldout partial repositories, one-sided at 99% (alpha 0.05, a single
test, so no multiplicity step). The bound reuses the audited machinery of `corpus_stats`: the minimum of Clopper-Pearson on an effective
sample size (cluster design effect from served-target and repository clusters, a structural Kish term, a sampling-weight term from the
recorded inclusion probabilities) and the two cluster-bootstrap percentile bounds, also at a stress ICC. It is approximate and labelled so.
Sites the engine abstains on are reported as COVERAGE, never as errors and never pooled with the complete bucket (this module only accepts
repositories of the partial split). Sites whose adjudication is `ambiguous` are counted as errors in the bound. Reference precision and
reference recall are NOT_RUN: the partial tier serves no references. Result wording makes no claim beyond "agreement with agent-adjudicated
labels"; with no labels the verdict is NOT_VERIFIED.
"""

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from corpus_partial_sample import KIND_GROUP, is_synthetic, validate_label
from corpus_stats import (
    CLAIM_SCOPE,
    NOT_VERIFIED,
    PASS,
    STRESS_ICC,
    bootstrap_lower,
    cluster_bootstrap_ratios,
    cp_lower,
    effective_counts,
    effective_n,
    kish_deff,
    linearised_deff,
)

TARGET = 0.99
ALPHA = 0.05
MIN_SERVED_SITES = 300
MIN_CLUSTERS = 100  # distinct served targets
MIN_REPOS = 8
SYNTHETIC_VERDICT = "SYNTHETIC_DRY_RUN_NOT_A_GATE_B_RESULT"
NOT_RUN_REFERENCES = {
    "reference_precision": {"status": "NOT_RUN", "reason": "the partial tier serves no references"},
    "reference_recall": {"status": "NOT_RUN", "reason": "the partial tier serves no references"},
}

Outcome = Mapping[str, Any]  # {"served": bool, "target": {"file", "line", "col_cp"} | None}


def _target_key(repo: str, outcome: Outcome) -> str:
    """Cluster key of a served target: repo-qualified, because targets are repo-relative paths."""
    t = outcome["target"]
    return f"{repo.lower()}|{t['file']}:{t['line']}:{t['col_cp']}"


def judge(outcome: Outcome, label: Mapping[str, Any] | None) -> str:
    """`abstained`, `unlabelled`, `correct`, `wrong` or `unadjudicable` for one sampled site."""
    if not outcome["served"]:
        return "abstained"
    if label is None:
        return "unlabelled"
    truth = label["truth"]
    if truth == "ambiguous":
        return "unadjudicable"
    if truth != "definition":
        return "wrong"  # the engine served a definition where the real config yields none or an external one
    t = outcome["target"]
    same = (t["file"], t["line"], t["col_cp"]) == (label["def_file"], label["def_line"], label["def_col_cp"])
    return "correct" if same else "wrong"


def evaluate_partial(
    sample: Mapping[str, Any],
    outcomes: Mapping[str, Outcome],
    labels: Mapping[str, Mapping[str, Any]],
    split: Mapping[str, Any],
    *,
    dry_run: bool = False,
    resamples: int = 4000,
    seed: int = 20261207,
) -> dict[str, Any]:
    """Score one drawn sample (see `corpus_partial_sample.draw`). `dry_run` is for all-synthetic inputs only and can never PASS."""
    assignments: Mapping[str, str] = split["assignments"]
    if sample["split_digest"] != split["split_digest"]:
        raise ValueError("sample was drawn under a different split")
    if sample["scope"] != "heldout":
        raise ValueError("only the heldout scope is scored; dev is descriptive")
    repos = {s["repo"].lower() for s in sample["sites"]}
    unknown = sorted(r for r in repos if assignments.get(r) != "heldout")
    if unknown:
        raise ValueError(f"sites outside the partial heldout split (no pooling with other buckets): {unknown}")
    synthetic = {r for r in repos if is_synthetic(r)}
    if synthetic and not dry_run:
        raise ValueError(f"synthetic repositories are never scored as heldout: {sorted(synthetic)}")
    if dry_run and synthetic != repos:
        raise ValueError("a dry run must consist of synthetic repositories only")
    for sid, label in labels.items():
        validate_label(label, split["split_digest"])
        if label["provenance"].get("synthetic") and not dry_run:
            raise ValueError(f"{sid}: synthetic labels are accepted only in a dry run")
        if label["site_id"] != sid:
            raise ValueError(f"label key {sid!r} does not match its site_id")

    sites = sample["sites"]
    missing = [s["site_id"] for s in sites if s["site_id"] not in outcomes]
    if missing:
        raise ValueError(f"{len(missing)} sampled sites have no engine outcome (first: {missing[0]})")
    served_w = total_w = 0.0
    by_group: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0])
    counts = {"correct": 0, "wrong": 0, "unadjudicable": 0, "unlabelled": 0, "abstained": 0}
    sym: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    rep: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    w_served: list[float] = []
    weighted_correct = weighted_trials = 0.0
    for s in sites:
        w = 1.0 / s["pi"]
        verdict = judge(outcomes[s["site_id"]], labels.get(s["site_id"]))
        counts[verdict] += 1
        g = by_group[KIND_GROUP[s["kind"]]]
        g[1] += w
        total_w += w
        if verdict == "abstained":
            continue
        served_w += w
        g[0] += w
        if verdict == "unlabelled":
            continue
        ok = 1 if verdict == "correct" else 0  # unadjudicable counts as an error in the bound
        w_served.append(w)
        weighted_trials += w
        weighted_correct += w * ok
        for bucket, key in ((sym, _target_key(s["repo"], outcomes[s["site_id"]])), (rep, s["repo"].lower())):
            bucket[key][0] += ok
            bucket[key][1] += 1

    trials = counts["correct"] + counts["wrong"] + counts["unadjudicable"]
    num = counts["correct"]
    blockers: list[str] = []
    if counts["unlabelled"]:
        blockers.append(f"{counts['unlabelled']} served sampled sites have no label")
    if trials < MIN_SERVED_SITES:
        blockers.append(f"fewer than {MIN_SERVED_SITES} served labelled sites ({trials})")
    if len(sym) < MIN_CLUSTERS:
        blockers.append(f"fewer than {MIN_CLUSTERS} distinct served targets ({len(sym)})")
    live_repos = sum(1 for _, d in rep.values() if d > 0)
    if live_repos < MIN_REPOS:
        blockers.append(f"fewer than {MIN_REPOS} heldout repositories with served sites ({live_repos})")
    if not split.get("labelling_allowed") and not dry_run:
        blockers.append("split does not allow labelling (insufficient frame or members not indexer-confirmed)")

    result: dict[str, Any] = {
        "bucket": "partial",
        "pooled_with_complete": False,
        "claim_scope": CLAIM_SCOPE,
        "split_digest": split["split_digest"],
        "coverage": {
            "sampled_sites": len(sites),
            "served": trials + counts["unlabelled"],
            "abstained": counts["abstained"],
            "weighted_served_fraction": served_w / total_w if total_w else 0.0,
            "by_kind_group": {k: (v[0] / v[1] if v[1] else 0.0) for k, v in sorted(by_group.items())},
            "note": "abstentions are coverage, not errors, and are not pooled with the complete bucket",
        },
        "counts": counts,
        **NOT_RUN_REFERENCES,
    }
    if trials == 0:
        result["definition_precision"] = _metric(None, blockers, trials, num, 0, 0.0, 1.0, 0.0, 0.0)
    else:
        sym_units = [(u, d) for u, d in sym.values()]
        rep_units = [(u, d) for u, d in rep.values()]
        wdeff = max(1.0, trials * math.fsum(w * w for w in w_served) / math.fsum(w_served) ** 2) if w_served else 1.0
        size_weighted = sum(d * d for _, d in sym_units) / trials
        measured = max(linearised_deff(sym_units), linearised_deff(rep_units))
        deff = max(measured, kish_deff(max(size_weighted, 1.0), 0.1)) * wdeff
        deff_stress = max(measured, kish_deff(max(size_weighted, 1.0), STRESS_ICC)) * wdeff
        point = weighted_correct / weighted_trials if weighted_trials else 0.0
        lower = 0.0 if blockers_hard(blockers) else _lower(num, trials, sym_units, rep_units, deff, deff_stress, resamples, seed, point)
        result["definition_precision"] = _metric(lower, blockers, trials, num, len(sym), deff, wdeff, point, num / trials)
        result["definition_precision"]["effective_n"] = effective_n(trials, deff)
    if dry_run:
        result["verdict"] = SYNTHETIC_VERDICT
        result["definition_precision"]["verdict"] = SYNTHETIC_VERDICT
        result["definition_precision"]["strongest_claim"] = None
        result["banner"] = (
            "SYNTHETIC DRY RUN: constructed inputs exercise the code path; this is NOT a Gate B result and supports no claim."
        )
    else:
        result["verdict"] = result["definition_precision"]["verdict"]
    return result


def blockers_hard(blockers: Sequence[str]) -> bool:
    """Unlabelled served sites make the sample incomplete: no bound is produced at all."""
    return any("have no label" in b for b in blockers)


def _lower(
    num: int,
    trials: int,
    sym_units: list[tuple[int, int]],
    rep_units: list[tuple[int, int]],
    deff: float,
    deff_stress: float,
    resamples: int,
    seed: int,
    point_weighted: float,
) -> float:
    """Minimum of the cluster bounds and a CP bound centred on the inclusion-probability-weighted estimate (same effective n)."""
    sym_reps = cluster_bootstrap_ratios(sym_units, resamples, seed)
    rep_reps = cluster_bootstrap_ratios(rep_units, resamples, seed + 1)
    best = 1.0
    for d in (deff, deff_stress):
        s_eff, n_eff = effective_counts(num, trials, d)
        cp = cp_lower(s_eff, n_eff, ALPHA) if n_eff > 0 else 0.0
        # The unweighted counts above can be optimistic when errors sit in heavily subsampled cells: re-centre on the weighted estimate.
        w_fail = min(n_eff, math.ceil((1.0 - point_weighted) * n_eff - 1e-9)) if n_eff > 0 else 0
        cp_w = cp_lower(n_eff - w_fail, n_eff, ALPHA) if n_eff > 0 else 0.0
        best = min(best, cp, cp_w, bootstrap_lower(sym_reps, ALPHA), bootstrap_lower(rep_reps, ALPHA))
    return best


def _metric(
    lower: float | None,
    blockers: list[str],
    trials: int,
    num: int,
    n_clusters: int,
    deff: float,
    wdeff: float,
    point_w: float,
    point_u: float,
) -> dict[str, Any]:
    passed = lower is not None and not blockers and lower >= TARGET
    return {
        "target": TARGET,
        "alpha": ALPHA,
        "method": "min(CP on effective n, cluster bootstrap), approximate",
        "served_labelled_sites": trials,
        "correct": num,
        "served_targets": n_clusters,
        "point_weighted": point_w,
        "point_unweighted": point_u,
        "lower_bound": lower,
        "deff": deff,
        "weight_deff": wdeff,
        "blockers": blockers,
        "verdict": PASS if passed else NOT_VERIFIED,
        "strongest_claim": (
            f"served definition precision >= {TARGET:.4g} (approximate, agreement with agent-adjudicated labels, partial bucket only)"
            if passed
            else f"served definition precision >= {lower:.4f} (approximate); target {TARGET:.4g} NOT_VERIFIED"
            if lower is not None and not blockers
            else "no claim: blockers present or no labelled served sites"
        ),
    }


def describe_fixture_stratum(
    sites: Sequence[Mapping[str, Any]], outcomes: Mapping[str, Outcome], labels: Mapping[str, Mapping[str, Any]], split_digest: str
) -> dict[str, Any]:
    """Descriptive counts per synthetic fixture family (moduleSuffixes, rootDirs, allowJs, sibling_candidates). No bound, no verdict.

    Each site carries `family`. These are constructed traps, not heldout clusters, so they are never fed to `evaluate_partial`.
    """
    fam: dict[str, dict[str, int]] = {}
    for s in sites:
        if not is_synthetic(s["repo"]):
            raise ValueError(f"fixture stratum accepts synthetic repositories only, got {s['repo']!r}")
        label = labels.get(s["site_id"])
        if label is not None:
            validate_label(label, split_digest)
        row = fam.setdefault(s["family"], {"correct": 0, "wrong": 0, "unadjudicable": 0, "unlabelled": 0, "abstained": 0})
        row[judge(outcomes[s["site_id"]], label)] += 1
    return {
        "stratum": "synthetic fixtures (descriptive)",
        "families": dict(sorted(fam.items())),
        "note": "constructed traps; no bound or verdict; never pooled with heldout repositories",
    }
