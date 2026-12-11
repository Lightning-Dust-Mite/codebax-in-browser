#!/usr/bin/env python3
"""Recompute per-kind growth and process facts for the single mvp-1.0-head arm. Usage: python3 -I recompute_mvp10.py
Stdlib only, read-only. Input: ./v2-product-path-session-mvp10-active.json and its .growth.json (unmodified).
Method as in the mvp-1.1 recompute scripts / productPathCompare.mjs perKindGrowth: per-kind MB summed over status-ok
processes of each `pre` sample; mean of navigations 2-11 versus mean of the last 10; tree@pre net as in growth.json."""
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

here = Path(__file__).resolve().parent
stem = "v2-product-path-session-mvp10-active"


def mean(xs):
    return sum(xs) / len(xs)


for n in (f"{stem}.json", f"{stem}.growth.json"):
    print(f"sha256 {hashlib.sha256((here / n).read_bytes()).hexdigest()}  {n}")
s = json.loads((here / f"{stem}.json").read_text())
g = json.loads((here / f"{stem}.growth.json").read_text())
prov = s["provenance"]
print("harness commit:", prov["gitCommit"], "| control:", prov.get("control"), "| extensionIdle:", prov.get("extensionIdle"),
      "| ext tree:", (prov.get("extension") or {}).get("treeSha256"), "| browserPid:", prov.get("browserPid"))
print("chrome:", prov.get("chromeVersion"), "| host:", prov.get("host"), "| node:", prov.get("nodeVersion"))
print("outcome:", s["outcome"], "| perturbations:", len(s["perturbations"]), "| cleanupFailures:", len(s["cleanupFailures"]))
ts = [x["tStartMs"] for x in s["samples"]]
print(f"session span (sample clock): {(max(ts) - min(ts)) / 60000:.1f} min")
print("ledger:", s["ledger"], "| unknown requests:", s["egress"]["unknownRequestsAtFixture"])
by = defaultdict(dict)
for x in s["samples"]:
    by[x["name"]][x["cycle"]] = x
pre = by["pre"]
cycles = sorted(pre)
tree = [pre[c]["mb"] for c in cycles]
net = mean(tree[-10:]) - mean(tree[:10])
print(f"tree@pre net (last10 - first10): {net:+.1f} MB (growth.json {g['judgements']['tree@pre']['netMb']:+.1f})"
      f" | longest increasing run (growth.json): {g['judgements']['tree@pre']['longestIncreasingRun']}")
print("growth.json verdict:", g["verdict"], "| reasons:", g["reasons"], "| ratified:", g["parametersRatified"])
for k, j in g["judgements"].items():
    print(f"  {k}: {j['verdict']} measured={j['measured']} net={j['netMb']}")
print("release:", g["release"], "| offscreenDocumentsSeen:", s["offscreenDocumentsSeen"],
      "| aliveAtEnd:", s["offscreenAliveAtEnd"], "| overlaps:", len(s["offscreenOverlaps"]))
lives = sorted(n["offscreen"]["lifetimeMs"] for n in s["navs"] if n["offscreen"]["lifetimeMs"] is not None)
if lives:
    print(f"offscreen lifetimes: n={len(lives)} median={lives[len(lives)//2]/1000:.2f}s max={lives[-1]/1000:.1f}s")
def kt(sample):
    t = defaultdict(float)
    for p in sample["procs"]:
        if p["status"] == "ok":
            t[p["kind"]] += p["mb"]
    return t
counts = [len(pre[c]["procs"]) for c in cycles[1:]]
print("pre-sample process-count distribution navs 2-N:", dict(sorted(Counter(counts).items())))
print("extensionProcessAbsent:", g["extensionProcessAbsent"])
window = min(10, (len(cycles) - 1) // 2)
head, tail = cycles[1:1 + window], cycles[-window:]
for k in sorted({p["kind"] for c in cycles for p in pre[c]["procs"]}):
    a = mean([kt(pre[c]).get(k, 0.0) for c in head])
    b = mean([kt(pre[c]).get(k, 0.0) for c in tail])
    print(f"  {k:14s} {a:7.1f} -> {b:7.1f}  ({b - a:+.1f})")
ta = mean([sum(kt(pre[c]).values()) for c in head])
tb = mean([sum(kt(pre[c]).values()) for c in tail])
print(f"  {'total':14s} {ta:7.1f} -> {tb:7.1f}  ({tb - ta:+.1f})")
