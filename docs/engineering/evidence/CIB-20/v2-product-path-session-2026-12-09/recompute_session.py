#!/usr/bin/env python3
"""Recompute growth figures and per-kind attribution from the raw session file.

Usage: python3 -I recompute_session.py [dir-with-raw-json]   (default: this directory)
Reads v2-product-path-session.json and v2-product-path-session.growth.json; read-only.
Net growth = mean of last 10 navigations minus mean of first 10 (proposed, unratified
parameters). Attribution excludes nav 1 (startup transient): mean of navs 2-11 vs last 10.
"""
import hashlib
import json
import sys
from collections import defaultdict
from pathlib import Path

d = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent
for n in ("v2-product-path-session.json", "v2-product-path-session.growth.json"):
    print(f"sha256 {hashlib.sha256((d / n).read_bytes()).hexdigest()}  {n}")
s = json.loads((d / "v2-product-path-session.json").read_text())
g = json.loads((d / "v2-product-path-session.growth.json").read_text())
mean = lambda xs: sum(xs) / len(xs)  # noqa: E731

by = defaultdict(dict)
for x in s["samples"]:
    by[x["name"]][x["cycle"]] = x
pre = by["pre"]
print("pre samples:", len(pre), "ok-complete (okCount==len(procs)):",
      sum(1 for x in pre.values() if x["okCount"] == len(x["procs"])))

tree = [pre[c]["mb"] for c in sorted(pre)]
print(f"tree@pre net (last10 - first10): {mean(tree[-10:]) - mean(tree[:10]):+.1f} MB"
      f" (growth.json: {g['judgements']['tree@pre']['netMb']:+.1f}), threshold 10 MB")
post = [by["post_+0s"][c]["mb"] for c in sorted(by["post_+0s"])]
print("post_+0s whole-tree net:", f"{mean(post[-10:]) - mean(post[:10]):+.1f} MB (informational)")
for k, j in g["judgements"].items():
    print(f"growth.json {k}: {j['verdict']} measured={j['measured']} net={j['netMb']}")
print("growth.json verdict:", g["verdict"], "parametersRatified:", g["parametersRatified"])

def kind_totals(sample):
    t = defaultdict(float)
    for p in sample["procs"]:
        if p["status"] == "ok":
            t[p["kind"]] += p["mb"]
    return t

cycles = sorted(pre)
head, tail = cycles[1:11], cycles[-10:]
kinds = sorted({p["kind"] for c in cycles for p in pre[c]["procs"]})
print("\nper-kind pre attribution: mean MB summed per kind, navs 2-11 vs last 10")
for k in kinds:
    a = mean([kind_totals(pre[c]).get(k, 0.0) for c in head])
    b = mean([kind_totals(pre[c]).get(k, 0.0) for c in tail])
    print(f"  {k:14s} {a:7.1f} -> {b:7.1f}  ({b - a:+.1f})")
print("process count per pre sample: min/max (navs 2-100):",
      min(len(pre[c]["procs"]) for c in cycles[1:]), max(len(pre[c]["procs"]) for c in cycles[1:]))
print("navs where kind 'renderer+ext' present in pre:", [c for c in cycles if "renderer+ext" in kind_totals(pre[c])])
