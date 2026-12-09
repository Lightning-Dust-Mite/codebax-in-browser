#!/usr/bin/env python3
"""Recompute growth figures and per-kind attribution for the three product-path sessions.

Usage: python3 -I recompute_three_way.py
Reads, read-only: run 1 (extension) from ../v2-product-path-session-2026-12-09/, and the
control and extension replicate (rep2) raw files from this directory.
Window definitions (PROPOSED, unratified):
  tree@pre net  = mean of last 10 navigations minus mean of first 10 (as growth.json).
  per-kind      = per-kind MB summed per pre sample (status ok only); mean over navs 2-11
                  vs mean over the last 10 (navigation 1 excluded as startup transient).
"""
import hashlib
import json
from collections import defaultdict
from pathlib import Path

here = Path(__file__).resolve().parent
run1 = here.parent / "v2-product-path-session-2026-12-09"
SESSIONS = [
    ("ext run1", run1, "v2-product-path-session"),
    ("ext rep2", here, "v2-product-path-session-rep2"),
    ("control", here, "v2-product-path-session-control"),
]
mean = lambda xs: sum(xs) / len(xs)  # noqa: E731


def kind_totals(sample):
    t = defaultdict(float)
    for p in sample["procs"]:
        if p["status"] == "ok":
            t[p["kind"]] += p["mb"]
    return t


res = {}
for label, d, stem in SESSIONS:
    print(f"== {label}")
    for n in (f"{stem}.json", f"{stem}.growth.json"):
        print(f"sha256 {hashlib.sha256((d / n).read_bytes()).hexdigest()}  {n}")
    s = json.loads((d / f"{stem}.json").read_text())
    g = json.loads((d / f"{stem}.growth.json").read_text())
    prov = s["provenance"]
    print("harness commit:", prov["gitCommit"], "| extension:", (prov.get("extension") or {}).get("treeSha256"),
          "| control:", prov.get("control"))
    by = defaultdict(dict)
    for x in s["samples"]:
        by[x["name"]][x["cycle"]] = x
    pre = by["pre"]
    cycles = sorted(pre)
    tree = [pre[c]["mb"] for c in cycles]
    net = mean(tree[-10:]) - mean(tree[:10])
    print(f"tree@pre net (last10 - first10): {net:+.1f} MB (growth.json {g['judgements']['tree@pre']['netMb']:+.1f})")
    print("growth.json verdict:", g["verdict"], "| reasons:", g["reasons"], "| ratified:", g["parametersRatified"])
    for k, j in g["judgements"].items():
        print(f"  {k}: {j['verdict']} measured={j['measured']} net={j['netMb']}")
    print("release:", g["release"])
    print("pre samples:", len(pre), "process count navs 2-100 min/max:",
          min(len(pre[c]["procs"]) for c in cycles[1:]), max(len(pre[c]["procs"]) for c in cycles[1:]))
    print("navs with renderer+ext in pre:", [c for c in cycles if "renderer+ext" in kind_totals(pre[c])])
    print("ledger:", s["ledger"])
    head, tail = cycles[1:11], cycles[-10:]
    kinds = sorted({p["kind"] for c in cycles for p in pre[c]["procs"]})
    d_by = {}
    for k in kinds:
        a = mean([kind_totals(pre[c]).get(k, 0.0) for c in head])
        b = mean([kind_totals(pre[c]).get(k, 0.0) for c in tail])
        d_by[k] = b - a
        print(f"  {k:14s} {a:7.1f} -> {b:7.1f}  ({b - a:+.1f})")
    ta = mean([sum(kind_totals(pre[c]).values()) for c in head])
    tb = mean([sum(kind_totals(pre[c]).values()) for c in tail])
    d_by["total"] = tb - ta
    print(f"  {'total':14s} {ta:7.1f} -> {tb:7.1f}  ({tb - ta:+.1f})")
    res[label] = d_by

print("\n== per-kind growth (navs 2-11 vs last 10), MB")
rows = ["browser", "gpu-process", "renderer", "renderer+ext", "utility", "other", "total"]
print(f"{'kind':14s}" + "".join(f"{label:>10s}" for label in res))
for k in rows:
    print(f"{k:14s}" + "".join(f"{res[label].get(k, 0.0):+10.1f}" for label in res))
