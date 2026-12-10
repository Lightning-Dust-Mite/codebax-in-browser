#!/usr/bin/env python3
"""Recompute the four-way per-kind growth table from the raw product-path session files.

Usage: python3 -I recompute_four_way.py
Stdlib only, no network, read-only. Arms (raw files, all unmodified copies):
  ext run1 : ../v2-product-path-session-2026-12-09/v2-product-path-session.json
  ext rep2 : ../v2-product-path-control-replicate-2026-12-10/v2-product-path-session-rep2.json
  control  : ../v2-product-path-control-replicate-2026-12-10/v2-product-path-session-control.json
  idle     : ./v2-product-path-session-idle.json   (extension loaded, no index request)

Method (PROPOSED, unratified; same as tools/chrome-e2e/productPathCompare.mjs perKindGrowth):
  per-kind MB is summed over status-ok processes of each `pre` sample; mean over navigations
  2-11 (navigation 1 excluded as startup transient) versus mean over the last 10 navigations.
  window = min(10, floor((pre samples - 1) / 2)).
  tree@pre net as in growth.json: mean of last 10 minus mean of first 10 (navigation 1 included).
"""
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

here = Path(__file__).resolve().parent
ev = here.parent
ARMS = [
    ("ext run1", ev / "v2-product-path-session-2026-12-09", "v2-product-path-session"),
    ("ext rep2", ev / "v2-product-path-control-replicate-2026-12-10", "v2-product-path-session-rep2"),
    ("control", ev / "v2-product-path-control-replicate-2026-12-10", "v2-product-path-session-control"),
    ("idle", here, "v2-product-path-session-idle"),
]


def mean(xs):
    return sum(xs) / len(xs)


def kind_totals(sample):
    t = defaultdict(float)
    for p in sample["procs"]:
        if p["status"] == "ok":
            t[p["kind"]] += p["mb"]
    return t


res = {}
for label, d, stem in ARMS:
    print(f"== {label}")
    for n in (f"{stem}.json", f"{stem}.growth.json"):
        print(f"sha256 {hashlib.sha256((d / n).read_bytes()).hexdigest()}  {n}")
    s = json.loads((d / f"{stem}.json").read_text())
    g = json.loads((d / f"{stem}.growth.json").read_text())
    prov = s["provenance"]
    print("harness commit:", prov["gitCommit"], "| control:", prov.get("control"),
          "| extensionIdle:", prov.get("extensionIdle"),
          "| ext tree:", (prov.get("extension") or {}).get("treeSha256"), "| browserPid:", prov.get("browserPid"))
    print("outcome:", s["outcome"], "| perturbations (service-worker stops etc):", len(s["perturbations"]),
          "| cleanupFailures:", len(s["cleanupFailures"]))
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
    lives = [(n["nav"], n["offscreen"]["lifetimeMs"]) for n in s["navs"] if n["offscreen"]["lifetimeMs"] is not None]
    if lives:
        top = max(lives, key=lambda t: t[1])
        print(f"offscreen lifetimes: n={len(lives)} median={sorted(v for _, v in lives)[len(lives) // 2] / 1000:.2f}s "
              f"max={top[1] / 1000:.1f}s at nav {top[0]}")
    else:
        print("offscreen lifetimes: none (no offscreen document created)")
    counts = [len(pre[c]["procs"]) for c in cycles[1:]]
    print("pre-sample process count navs 2-100 min/max:", min(counts), max(counts),
          "| navs with renderer+ext at pre:", [c for c in cycles if "renderer+ext" in kind_totals(pre[c])])
    print("pre-sample process-count distribution navs 2-100:", dict(sorted(Counter(counts).items())),
          "| navs with 9:", [c for c in cycles[1:] if len(pre[c]["procs"]) == 9])
    for nm in ("pre", "post_+0s", "post_+30s"):
        navs_by_status = defaultdict(set)
        for c, x in by[nm].items():
            for p in x["procs"]:
                if p["kind"] == "renderer+ext":
                    navs_by_status[p["status"]].add(c)
        ok_navs = sorted(navs_by_status.get("ok", ()))
        shown = ok_navs if len(ok_navs) <= 4 else f"{len(ok_navs)} navs"
        print(f"renderer+ext at {nm}: navigations with an entry by status:",
              {k: len(v) for k, v in sorted(navs_by_status.items())}, "| navs with an ok entry:", shown)
    print("growth.json extensionProcessAbsent (navigations with no ok extension process):", g["extensionProcessAbsent"])
    window = min(10, (len(cycles) - 1) // 2)
    head, tail = cycles[1:1 + window], cycles[-window:]
    d_by = {}
    for k in sorted({p["kind"] for c in cycles for p in pre[c]["procs"]}):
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

print("\n== differences, MB (descriptive only; n=1 per control arm, attribution NOT_VERIFIED)")
for a, b in (("ext run1", "idle"), ("ext rep2", "idle"), ("idle", "control"), ("ext run1", "control"), ("ext rep2", "control")):
    print(f"{a} - {b}: " + ", ".join(f"{k} {res[a].get(k, 0.0) - res[b].get(k, 0.0):+.1f}"
                                      for k in ("browser", "gpu-process", "renderer", "total")))
