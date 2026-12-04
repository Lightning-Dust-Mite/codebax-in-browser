"""Score analyzer output against hand-labeled fixtures.

results.json: {"<symbol id>": {"definitions": {"file:line:col": PRED, ...},
                               "references": ["file:line:col", ...] | null}}
PRED is null (abstained), "file:line:col" (one answer), a list of such strings (several candidates),
or the legacy string "ambiguous" (candidates unknown).
Positions are 1-based line, 0-based column in Unicode code points.

Scoring rules (each exists to stop a way of looking better than the analyzer is):
- Definition metrics are computed over USAGE occurrences only. The declaration occurrence is excluded
  because any tool that echoes the declaration back would otherwise earn a free correct answer
  (reported separately as decl_echo_correct).
- A list of candidates is correct only if EVERY candidate is an accepted definition; if any candidate is
  wrong the occurrence counts as wrong. The legacy string "ambiguous" cannot be judged and counts as wrong
  (conservative) and is also reported as def_ambiguous_unjudged.
- Abstention (null) lowers coverage, never precision.
- Label extras: def_alternatives (accepted extra definitions, e.g. the OTHER overload signatures AND the
  implementation: pyright and the TypeScript language service return all declarations, so any non-empty
  subset of the group is accepted and the scorer cannot test overload binding), optional_refs (neutral both
  as hit and as false positive), alias_refs (import/re-export alias tokens and their later uses: the definition
  query from such a site must resolve THROUGH to the original declaration and counts in the definition metrics,
  while the site is neutral for references: not required, and not a false positive when reported;
  ADR-0004 rows 21 and 22), split (dev | heldout, validated).
"""

import json
import re
from pathlib import Path
from typing import Any

SPLITS = {"dev", "heldout"}


def resolve(root: Path, loc: dict) -> str:
    text = (root / loc["file"]).read_text(encoding="utf-8").split("\n")[loc["line"] - 1].rstrip("\r")
    hits = [m.start() for m in re.finditer(r"(?<![\w$])" + re.escape(loc["token"]) + r"(?![\w$])", text)]
    return f"{loc['file']}:{loc['line']}:{hits[loc['nth']]}"


def validate_labels(root: Path, labels: dict) -> None:
    """Fail loudly on malformed labels (silent defaults would hide mistakes)."""
    seen = set()
    for sym in labels["symbols"]:
        sid = sym["id"]
        if sid in seen:
            raise ValueError(f"duplicate symbol id {sid}")
        seen.add(sid)
        if sym.get("split") not in SPLITS:
            raise ValueError(f"{sid}: split must be one of {sorted(SPLITS)}, got {sym.get('split')!r}")
        d = resolve(root, sym["def"])
        refs = [resolve(root, r) for r in sym["refs"]]
        alts = {resolve(root, a) for a in sym.get("def_alternatives", [])}
        opt = {resolve(root, r) for r in sym.get("optional_refs", [])}
        alias_list = [resolve(root, r) for r in sym.get("alias_refs", [])]
        alias = set(alias_list)
        if d in refs or len(set(refs)) != len(refs) or len(alias) != len(alias_list):
            raise ValueError(f"{sid}: refs and alias_refs must be unique and exclude the definition")
        if set(refs) & opt or set(refs) & alts or d in alts or d in opt:
            raise ValueError(f"{sid}: refs, optional_refs, def_alternatives and def must be disjoint")
        if alias & set(refs) or alias & opt or alias & alts or d in alias:
            raise ValueError(f"{sid}: alias_refs must be disjoint from refs, optional_refs, def_alternatives and def")


COUNTERS = (
    "def_total",
    "def_correct",
    "def_wrong",
    "def_unresolved",
    "def_ambiguous_unjudged",
    "decl_echo_correct",
    "ref_tp",
    "ref_fp",
    "ref_fn",
    "ref_missing_symbols",
)


def _candidates(pred):
    if pred is None:
        return None
    if isinstance(pred, str):
        return [pred]
    return list(dict.fromkeys(pred))  # dedupe, keep order


def score_symbol(root: Path, sym: dict, res: dict) -> tuple[dict[str, int], dict[str, Any]]:
    """Counters for one symbol plus the per-symbol detail (wrong definitions, reference false positives/negatives)."""
    c: dict[str, int] = {k: 0 for k in COUNTERS}
    d = resolve(root, sym["def"])
    ok_defs = {d} | {resolve(root, a) for a in sym.get("def_alternatives", [])}
    optional = {resolve(root, r) for r in sym.get("optional_refs", [])}
    uses = [resolve(root, r) for r in sym["refs"]]
    alias = {resolve(root, r) for r in sym.get("alias_refs", [])}
    defs = res.get("definitions", {})
    echo = _candidates(defs.get(d))
    if echo and all(x in ok_defs for x in echo):
        c["decl_echo_correct"] += 1
    wrong = []
    for o in [*uses, *sorted(alias)]:
        c["def_total"] += 1
        pred = defs.get(o)
        cands = _candidates(pred)
        if cands is None:
            c["def_unresolved"] += 1
        elif pred == "ambiguous":
            c["def_ambiguous_unjudged"] += 1
            c["def_wrong"] += 1
            wrong.append({"at": o, "got": "ambiguous (candidates unknown)"})
        elif all(x in ok_defs for x in cands):
            c["def_correct"] += 1
        else:
            c["def_wrong"] += 1
            wrong.append({"at": o, "got": cands})
    pred_refs = res.get("references")
    fp, fn = [], []
    if pred_refs is None:
        c["ref_missing_symbols"] += 1
        c["ref_fn"] += len(uses)
        fn = list(uses)
    else:
        want = set(uses)
        got = set(pred_refs) - ok_defs - optional - alias
        c["ref_tp"] += len(want & got)
        c["ref_fp"] += len(got - want)
        c["ref_fn"] += len(want - got)
        fp, fn = sorted(got - want), sorted(want - got)
    detail = {"wrong_defs": wrong, "false_positives": fp, "false_negatives": fn}
    return c, detail


def _ratio(num, den):
    return num / den if den else None


def score(root: Path, labels: dict, results: dict, split: str | None = None, lang: str | None = None) -> dict[str, Any]:
    validate_labels(root, labels)
    if split is not None and split not in SPLITS:
        raise ValueError(f"unknown split {split!r}")
    total: dict[str, int] = {k: 0 for k in COUNTERS}
    per_symbol = {}
    for sym in labels["symbols"]:
        if split and sym["split"] != split:
            continue
        if lang and sym["lang"] != lang:
            continue
        c, detail = score_symbol(root, sym, results.get(sym["id"], {}))
        per_symbol[sym["id"]] = detail | {k: v for k, v in c.items() if v}
        for k in COUNTERS:
            total[k] += c[k]
    result: dict[str, Any] = dict(total)
    answered = total["def_correct"] + total["def_wrong"]
    tp, fp, fn = total["ref_tp"], total["ref_fp"], total["ref_fn"]
    result["def_precision"] = _ratio(total["def_correct"], answered)
    result["def_coverage"] = _ratio(answered, total["def_total"])
    result["ref_precision"] = _ratio(tp, tp + fp)
    result["ref_recall"] = _ratio(tp, tp + fn)
    # A null ratio means "no answers": never treat it as a pass.
    result["status"] = {k: ("NO_ANSWERS" if result[k] is None else "OK") for k in ("def_precision", "ref_precision", "ref_recall")}
    result["per_symbol"] = per_symbol
    return result


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("fixtures")
    ap.add_argument("results")
    ap.add_argument("--lang")
    ap.add_argument("--split", choices=sorted(SPLITS))
    ap.add_argument("--detail", action="store_true")
    ap.add_argument("--report-json", help="write the v3 per-feature report (JSON) to this path")
    ap.add_argument("--report-md", help="write the v3 per-feature report (Markdown table) to this path")
    ap.add_argument("--engine-id")
    ap.add_argument("--generated-at", help="timestamp to record (never read from the clock)")
    ap.add_argument("--labels-artifact-id", help="corpus-labels artifact id, e.g. corpus-labels/1:<corpus_hash>")
    ap.add_argument("--run-evidence-id", help="id of a real corpus run; without it the report says NOT_VERIFIED")
    a = ap.parse_args()
    fx = Path(a.fixtures)
    labels = json.loads((fx / "labels.json").read_text(encoding="utf-8"))
    results = json.loads(Path(a.results).read_text(encoding="utf-8"))
    r = score(fx, labels, results, a.split, a.lang)
    if a.report_json or a.report_md:
        import report

        doc = report.build_report(
            fx,
            labels,
            results,
            generated_at=a.generated_at or "",
            engine_id=a.engine_id or "",
            labels_artifact_id=a.labels_artifact_id or "",
            split=a.split,
            lang=a.lang,
            run_evidence_id=a.run_evidence_id,
        )
        if a.report_json:
            Path(a.report_json).write_text(report.to_json(doc), encoding="utf-8")
        if a.report_md:
            Path(a.report_md).write_text(report.to_markdown(doc), encoding="utf-8")
    if not a.detail:
        r.pop("per_symbol")
    print(json.dumps(r, indent=1, ensure_ascii=False))
