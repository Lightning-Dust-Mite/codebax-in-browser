"""Score analyzer output against hand-labeled fixtures.

results.json: {"<symbol id>": {"definitions": {"file:line:col": "file:line:col" | null | "ambiguous"},
                               "references": ["file:line:col", ...] | null}}
Positions are 1-based line, 0-based column in Unicode code points.

Label extras: def_alternatives (any of them is an accepted definition, e.g. overload sets),
optional_refs (ignored both as hits and as false positives), split (dev | heldout).
"""
import json
import re
import sys
from pathlib import Path


def resolve(root: Path, loc: dict) -> str:
    lines = (root / loc["file"]).read_text(encoding="utf-8").splitlines()
    text = lines[loc["line"] - 1]
    hits = [m.start() for m in re.finditer(r"(?<![\w$])" + re.escape(loc["token"]) + r"(?![\w$])", text)]
    return f'{loc["file"]}:{loc["line"]}:{hits[loc["nth"]]}'


COUNTERS = ("def_total", "def_correct", "def_wrong", "def_unresolved", "def_ambiguous",
            "ref_tp", "ref_fp", "ref_fn", "ref_missing_symbols")


def score_symbol(root: Path, sym: dict, res: dict) -> dict:
    c = dict.fromkeys(COUNTERS, 0)
    d = resolve(root, sym["def"])
    ok_defs = {d} | {resolve(root, a) for a in sym.get("def_alternatives", [])}
    optional = {resolve(root, r) for r in sym.get("optional_refs", [])}
    occ = [d] + [resolve(root, r) for r in sym["refs"]]
    wrong = []
    for o in occ:
        c["def_total"] += 1
        pred = res.get("definitions", {}).get(o)
        if pred is None:
            c["def_unresolved"] += 1
        elif pred == "ambiguous":
            c["def_ambiguous"] += 1
        elif pred in ok_defs:
            c["def_correct"] += 1
        else:
            c["def_wrong"] += 1
            wrong.append({"at": o, "got": pred})
    pred_refs = res.get("references")
    fp, fn = [], []
    if pred_refs is None:
        c["ref_missing_symbols"] += 1
        c["ref_fn"] += len(occ) - 1
        fn = occ[1:]
    else:
        want = set(occ[1:])
        got = set(pred_refs) - ok_defs - optional
        c["ref_tp"] += len(want & got)
        c["ref_fp"] += len(got - want)
        c["ref_fn"] += len(want - got)
        fp, fn = sorted(got - want), sorted(want - got)
    c["detail"] = {"wrong_defs": wrong, "false_positives": fp, "false_negatives": fn}
    return c


def score(root: Path, labels: dict, results: dict, split: str | None = None, lang: str | None = None) -> dict:
    total = dict.fromkeys(COUNTERS, 0)
    per_symbol = {}
    for sym in labels["symbols"]:
        if split and sym.get("split", "dev") != split:
            continue
        if lang and sym["lang"] != lang:
            continue
        c = score_symbol(root, sym, results.get(sym["id"], {}))
        per_symbol[sym["id"]] = c.pop("detail") | {k: v for k, v in c.items() if v}
        for k in COUNTERS:
            total[k] += c[k]
    answered = total["def_correct"] + total["def_wrong"]
    tp, fp, fn = total["ref_tp"], total["ref_fp"], total["ref_fn"]
    total["def_precision"] = total["def_correct"] / answered if answered else None
    total["def_coverage"] = answered / total["def_total"] if total["def_total"] else None
    total["ref_precision"] = tp / (tp + fp) if tp + fp else None
    total["ref_recall"] = tp / (tp + fn) if tp + fn else None
    total["per_symbol"] = per_symbol
    return total


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("fixtures")
    ap.add_argument("results")
    ap.add_argument("--lang")
    ap.add_argument("--split", choices=["dev", "heldout"])
    ap.add_argument("--detail", action="store_true")
    a = ap.parse_args()
    fx = Path(a.fixtures)
    labels = json.loads((fx / "labels.json").read_text(encoding="utf-8"))
    results = json.loads(Path(a.results).read_text(encoding="utf-8"))
    r = score(fx, labels, results, a.split, a.lang)
    if not a.detail:
        r.pop("per_symbol")
    print(json.dumps(r, indent=1, ensure_ascii=False))
