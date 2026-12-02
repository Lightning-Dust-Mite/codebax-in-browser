"""Summarise v2-data/*.json: per-mode matched-baseline deltas. usage: python3 analyze_v2.py v2-data"""
import json, statistics as st, sys
from pathlib import Path

def load(p):
    d = json.loads(p.read_text())
    by = {}
    for s in d["samples"]:
        by.setdefault(s["i"], {})[s["name"]] = s
    return d, by

for p in sorted(Path(sys.argv[1]).glob("*.json")):
    d, by = load(p)
    base = by[0]["baseline_settled"]["MB"]
    print(f"== {p.name}: mode={d['mode']} headed={d['headed']} cycles={d['cycles']} settled_baseline={base} MB")
    names = ["pre", "loaded", "peak", "post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"]
    for n in names:
        v = [c[n]["MB"] for i, c in by.items() if i and n in c]
        if v:
            print(f"  {n:10s} n={len(v):2d} min={min(v):6.1f} median={st.median(v):6.1f} max={max(v):6.1f}")
    steady = [c for i, c in by.items() if i > 1 and "pre" in c and "post_+30s" in c]
    if steady:
        pre = [c["pre"]["MB"] for c in steady]; p30 = [c["post_+30s"]["MB"] for c in steady]
        print(f"  steady cycles (2..): post+30s - pre: min={min(a-b for a,b in zip(p30,pre)):.1f} max={max(a-b for a,b in zip(p30,pre)):.1f} MB")
    ev = [e for e in d["events"] if e["name"] in ("cancel_ack", "closed")]
    for e in ev[:3]:
        print("  event", {k: v for k, v in e.items() if k != "t_ms"})
