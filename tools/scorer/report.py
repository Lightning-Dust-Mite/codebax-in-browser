"""Scorer v3 per-feature report: a deterministic breakdown of one scoring run plus its provenance (CIB-23).

Pure stdlib. Nothing here reads the clock, an analyzer or a repository beyond the label files `score.resolve` already reads:
the timestamp, engine id and corpus-labels identity are passed in. Numbers are labelled NOT_VERIFIED unless the caller
supplies a `run_evidence_id` (the id of a real corpus run); this module never claims a gate was met on its own authority.

Per group (overall, each language, each symbol kind where the labels carry `kind`):
- definition precision = correct / (correct + wrong); abstentions (`null`) and symbols absent from the results are
  counted as `def_unresolved` and never as correct; they lower `def_coverage` only.
- reference precision and recall over `target` sites only. Optional sites and constructor sites are neutral for both
  metrics and only counted (`constructor_refs` is an optional label field listing locators that are also in `optional_refs`).
  Alias sites (`alias_refs`) are scored in the definition metrics (the query must resolve through to the original
  declaration) and are neutral for references only; their count is reported as `alias_sites`.
- `ref_missing_symbols`: symbols whose reference list was `null` or absent (every labelled reference counts as a miss).
"""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import score as scorer

SCORER_VERSION = "scorer-v3-report/1"
REPORT_FORMAT = "scorer-report/1"
UNSPECIFIED_KIND = "unspecified"

# Accuracy gates (ADR-0005 / PROTOCOL.md); never weakened here.
GATES = {"def_precision": 0.99, "ref_precision": 0.99, "ref_recall": 0.95}

# The approved rule (corpus_stats.evaluate) is a confidence LOWER BOUND over main-sample symbols clustered by repository. This report is
# built from labels that carry neither a repository nor a main-sample role per symbol, and no approved mapping is provided, so the bound
# cannot be computed here: a raw ratio at or above its floor is NOT_VERIFIED, never PASS. A ratio below its floor cannot pass the bound
# either (the bound is never above the point estimate), so FAIL is unchanged. Numeric floors and raw ratios are untouched.
CONFIDENCE_UNAVAILABLE = (
    "confidence lower bound not computed: per-symbol repository and main-sample role mappings are not provided (corpus_stats.evaluate rule)"
)

EXTRA = ("symbols", "symbols_unanswered", "optional_sites", "alias_sites", "constructor_sites")
COUNTERS = (*scorer.COUNTERS, *EXTRA)


def _blank() -> dict[str, int]:
    return {k: 0 for k in COUNTERS}


def symbol_counters(root: Path, sym: Mapping[str, Any], res: Mapping[str, Any] | None) -> dict[str, int]:
    """All counters of one label symbol; `res` is None when the engine returned nothing for it."""
    c = _blank()
    base, _ = scorer.score_symbol(root, dict(sym), dict(res or {}))
    c.update(base)
    optional = {scorer.resolve(root, r) for r in sym.get("optional_refs", [])}
    constructors = {scorer.resolve(root, r) for r in sym.get("constructor_refs", [])}
    if not constructors <= optional:
        raise ValueError(f"{sym['id']}: constructor_refs must also be listed in optional_refs")
    c["symbols"] = 1
    c["symbols_unanswered"] = 1 if res is None else 0
    c["optional_sites"] = len(optional)
    c["alias_sites"] = len({scorer.resolve(root, r) for r in sym.get("alias_refs", [])})
    c["constructor_sites"] = len(constructors)
    return c


def _ratio(num: int, den: int) -> float | None:
    return num / den if den else None


def metrics(c: Mapping[str, int]) -> dict[str, Any]:
    """Counters plus the derived ratios and the gate status (never PASS: see CONFIDENCE_UNAVAILABLE)."""
    answered = c["def_correct"] + c["def_wrong"]
    out: dict[str, Any] = dict(c)
    out["def_abstained"] = c["def_unresolved"]
    out["def_precision"] = _ratio(c["def_correct"], answered)
    out["def_coverage"] = _ratio(answered, c["def_total"])
    out["ref_precision"] = _ratio(c["ref_tp"], c["ref_tp"] + c["ref_fp"])
    out["ref_recall"] = _ratio(c["ref_tp"], c["ref_tp"] + c["ref_fn"])
    gates = {}
    for name, floor in GATES.items():
        value = out[name]
        gates[name] = "NO_ANSWERS" if value is None else ("NOT_VERIFIED" if value >= floor else "FAIL")
    out["gates"] = gates
    out["gate_reasons"] = {name: CONFIDENCE_UNAVAILABLE for name, status in gates.items() if status == "NOT_VERIFIED"}
    return out


def build_report(
    root: Path,
    labels: Mapping[str, Any],
    results: Mapping[str, Any],
    *,
    generated_at: str,
    engine_id: str,
    labels_artifact_id: str,
    split: str | None = None,
    lang: str | None = None,
    run_evidence_id: str | None = None,
) -> dict[str, Any]:
    """The report document. `generated_at`, `engine_id` and `labels_artifact_id` must be non-empty and are never defaulted."""
    for name, value in (("generated_at", generated_at), ("engine_id", engine_id), ("labels_artifact_id", labels_artifact_id)):
        if not isinstance(value, str) or not value:
            raise ValueError(f"{name} is required and must be a non-empty string")
    scorer.validate_labels(root, dict(labels))
    if split is not None and split not in scorer.SPLITS:
        raise ValueError(f"unknown split {split!r}")
    groups: dict[str, dict[str, dict[str, int]]] = {"overall": {"all": _blank()}, "language": {}, "kind": {}}
    for sym in labels["symbols"]:
        if split and sym["split"] != split:
            continue
        if lang and sym["lang"] != lang:
            continue
        c = symbol_counters(root, sym, results.get(sym["id"]))
        for axis, key in (("overall", "all"), ("language", sym["lang"]), ("kind", sym.get("kind") or UNSPECIFIED_KIND)):
            acc = groups[axis].setdefault(key, _blank())
            for k in COUNTERS:
                acc[k] += c[k]
    verified = bool(run_evidence_id)
    return {
        "format": REPORT_FORMAT,
        "provenance": {
            "scorer_version": SCORER_VERSION,
            "engine_id": engine_id,
            "labels_artifact_id": labels_artifact_id,
            "generated_at": generated_at,
            "split": split,
            "lang": lang,
            "run_evidence_id": run_evidence_id,
        },
        "verification": "FROM_RUN_EVIDENCE" if verified else "NOT_VERIFIED",
        "gate_thresholds": dict(GATES),
        "overall": metrics(groups["overall"]["all"]),
        "by_language": {k: metrics(v) for k, v in sorted(groups["language"].items())},
        "by_kind": {k: metrics(v) for k, v in sorted(groups["kind"].items())},
    }


def to_json(report: Mapping[str, Any]) -> str:
    """Deterministic JSON text: sorted keys, ASCII, trailing newline."""
    return json.dumps(report, sort_keys=True, indent=1, ensure_ascii=True) + "\n"


def _pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.2f}%"


def to_markdown(report: Mapping[str, Any]) -> str:
    """A short table; numbers carry the report's verification label so a reader cannot take them as a gate result."""
    p = report["provenance"]
    lines = [
        f"Verification: {report['verification']} (numbers are not accuracy claims unless run evidence is named)",
        f"Engine `{p['engine_id']}` | labels `{p['labels_artifact_id']}` | {p['scorer_version']} | {p['generated_at']}",
        "",
        "| group | symbols | def prec | def cov | ref prec | ref recall | abstained defs | unanswered symbols | optional | alias | ctor |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    rows = [("overall", report["overall"])]
    rows += [(f"lang:{k}", v) for k, v in report["by_language"].items()]
    rows += [(f"kind:{k}", v) for k, v in report["by_kind"].items()]
    for name, m in rows:
        lines.append(
            f"| {name} | {m['symbols']} | {_pct(m['def_precision'])} | {_pct(m['def_coverage'])} | {_pct(m['ref_precision'])} "
            f"| {_pct(m['ref_recall'])} | {m['def_abstained']} | {m['symbols_unanswered']} | {m['optional_sites']} "
            f"| {m['alias_sites']} | {m['constructor_sites']} |"
        )
    gates = report["overall"]["gates"]
    lines += ["", f"Gate floors on the overall numbers [{report['verification']}]:", "", "| gate | floor | status |", "|---|---|---|"]
    for name, floor in report["gate_thresholds"].items():
        lines.append(f"| {name} | >= {floor * 100:.0f}% | {gates[name]} |")
    reasons = report["overall"].get("gate_reasons", {})
    if reasons:
        lines += ["", f"NOT_VERIFIED: {next(iter(reasons.values()))}"]
    return "\n".join(lines) + "\n"


def labels_artifact_id(docs: Sequence[Mapping[str, Any]]) -> str:
    """`corpus-labels/1:<corpus_hash>` for a set of validated corpus-labels documents."""
    import corpus_labels_artifact as art

    art.validate_corpus(docs)
    return f"{art.FORMAT}:{art.corpus_hash(docs)}"
