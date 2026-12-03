"""Native panel evidence (tools/panel-driver output) to `score.py` results plus a coverage table (CIB-21, ADR-0001 falsifier 1).

Input: the `panel-evidence.json` written by `tools/panel-driver/run.mjs` (one record per query, raw panel text kept verbatim).
Output: `{packet_id: {"definitions": {site: PRED}, "references": [...] | None}}`, the shape `score.py` reads, and a coverage table
that says WHY native did not answer, so a low recall is never mistaken for a wrong answer:

- `answered`: the panel gave a usable result for this query.
- `cross-file-scope-abstained`: the panel's scope is not "In this file". The panel shows no file path or column there, so the
  prediction abstains (see native_panel.py). Cross-file coverage is therefore measured as an abstention rate, and following the
  panel's cross-file link to its search page is DEFERRED (code search needs a login on github.com, which this job must not use).
- `no-definition`, `ambiguous-line`: the panel showed no definition, or the definition line did not carry the name exactly once.
- `no-panel`, `fetch-failed`, `unparseable-panel`: the click produced no symbols panel, the page never loaded (status carried
  through), or the panel text did not parse (the raw text stays in the evidence).
"""

import json
import sys
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from native_panel import SCOPE_THIS_FILE, Panel, definition_pred, parse_panel, references_pred

FORMAT = "native-panel-evidence/1"


def _outcome_def(panel: Panel, pred: Any) -> str:
    if pred is not None:
        return "answered"
    if not panel.definitions:
        return "no-definition"
    if panel.definition_scope != SCOPE_THIS_FILE:
        return "cross-file-scope-abstained"
    return "ambiguous-line"


def _outcome_refs(panel: Panel, pred: Any) -> str:
    if pred is not None:
        return "answered"
    if panel.reference_count is None:
        return "no-references-section"
    return "cross-file-scope-abstained" if panel.reference_scope != SCOPE_THIS_FILE else "ambiguous-line"


def to_results(evidence: Mapping[str, Any]) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """Results for `score.py` and coverage `{"def": {reason: n}, "refs": {reason: n}, "queries": n}`."""
    if evidence.get("format") != FORMAT:
        raise ValueError(f"unexpected evidence format {evidence.get('format')!r}")
    results: dict[str, dict[str, Any]] = {}
    cov: dict[str, Counter[str]] = {"def": Counter(), "refs": Counter()}
    records: Sequence[Mapping[str, Any]] = evidence["queries"]
    for q in records:
        entry = results.setdefault(q["packet_id"], {"definitions": {}, "references": None})
        kind = q["kind"]
        if q["status"] != "panel":
            reason = "no-panel" if q["status"] == "no-panel" else "fetch-failed"
            cov[kind][f"{reason}:{q['status']}" if reason == "fetch-failed" else reason] += 1
            if kind == "def":
                entry["definitions"][q["site"]] = None
            continue
        try:
            panel = parse_panel(q["panelText"])
        except ValueError:
            cov[kind]["unparseable-panel"] += 1
            if kind == "def":
                entry["definitions"][q["site"]] = None
            continue
        if kind == "def":
            pred = definition_pred(panel, q["file"])
            entry["definitions"][q["site"]] = pred
            cov["def"][_outcome_def(panel, pred)] += 1
        elif kind == "refs":
            pred = references_pred(panel, q["file"])
            entry["references"] = pred
            cov["refs"][_outcome_refs(panel, pred)] += 1
        else:
            raise ValueError(f"unknown query kind {kind!r}")
    return results, {"def": dict(cov["def"]), "refs": dict(cov["refs"]), "queries": len(records)}


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: panel_evidence.py <panel-evidence.json> <out dir>", file=sys.stderr)
        return 2
    evidence = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
    results, coverage = to_results(evidence)
    out = Path(argv[2])
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(results, indent=1) + "\n", encoding="utf-8")
    (out / "coverage.json").write_text(json.dumps(coverage, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(coverage))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
