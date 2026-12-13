"""CIB-26 cost guard: extraction cost per arm paired by slot against the 25 ms base of the same round.
Usage: python3 -I analyze_cost.py <dir> (reads <dir>/<arm>-C<round>/cancel-load.json)."""

import json
import statistics as S
import sys
from pathlib import Path

ROOT = Path(sys.argv[1])
ARMS = ("fix40", "fix45", "fix50")


def ext(r):
    m = {x["phase"]: x["perfMs"] for x in r["workerFire"]["marks"]}
    t = {x["phase"]: x["atMs"] for x in r["transitions"]}
    return m["indexing"] - m["extracting"], t["indexing"] - t["extracting"]


D = {}
for a in ("base", *ARMS):
    for k in (1, 2, 3):
        j = json.load(open(ROOT / f"{a}-C{k}" / "cancel-load.json"))
        D[(a, k)] = [ext(r) for r in j["runs"] if r["phase"] == "extract" and r["phaseAtFire"] == "indexing"]
for mi, nm in ((0, "M worker marks"), (1, "P polled")):
    print(nm)
    print("  base job medians ms", [round(S.median([x[mi] for x in D[("base", k)]]), 1) for k in (1, 2, 3)])
    for a in ARMS:
        per, allp = [], []
        for k in (1, 2, 3):
            pr = [x[mi] / y[mi] for x, y in zip(D[(a, k)], D[("base", k)], strict=True)]
            per.append(round(S.median(pr), 3))
            allp += pr
        print(f"  {a} n={len(allp)} per-round {per} paired median {S.median(allp):.3f} min {min(allp):.3f} max {max(allp):.3f}")
