"""Summarise v2-ts-data/*.json (schema v1) written by tools/bench run-v2.ts. usage: python3 analyze_v2_ts.py v2-ts-data"""

import json
import statistics as st
import sys
from pathlib import Path

NAMES = ["pre", "loaded", "peak", "post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"]


def ext_mb(sample: dict) -> float:
    return sum(p["mb"] for p in sample["procs"] if p["kind"] == "renderer+ext" and p["status"] == "ok")


for path in sorted(Path(sys.argv[1]).glob("*.json")):
    d = json.loads(path.read_text())
    by: dict[int, dict[str, dict]] = {}
    for s in d["samples"]:
        by.setdefault(s["cycle"], {})[s["name"]] = s
    unreliable = sum(1 for s in d["samples"] if s["failedCount"] > 0 or s["okCount"] == 0)
    print(f"== {path.name}: mode={d['mode']} headed={d['headed']} cycles={d['cycles']} outcome={d['outcome']} unreliable_samples={unreliable}")
    for n in NAMES:
        tot = sorted(c[n]["mb"] for i, c in by.items() if i > 1 and n in c)
        ext = sorted(ext_mb(c[n]) for i, c in by.items() if i > 1 and n in c)
        if tot:
            print(f"  {n:10s} n={len(tot):2d} total min={tot[0]:6.1f} med={st.median(tot):6.1f} max={tot[-1]:6.1f} | ext-process {ext}")
