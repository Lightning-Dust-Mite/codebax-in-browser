"""CIB-26 yield retune on a 1.0 head: paired extraction cost per arm against the 25 ms MessageChannel base build of the same tree.
Usage: python3 -I analyze.py <dir>   (reads <dir>/<arm>-<round>/cancel-load.json)"""

import json
import statistics as S
import sys
from pathlib import Path

ROOT = Path(sys.argv[1])
ARMS = ("base", "c40a", "c40b", "c45", "c50", "c40uv")
ROUNDS = (1, 2, 3)


def ext(r):
    m = {x["phase"]: x["perfMs"] for x in r["workerFire"]["marks"]}
    t = {x["phase"]: x["atMs"] for x in r["transitions"]}
    return m["indexing"] - m["extracting"], t["indexing"] - t["extracting"]


D = {a: {} for a in ARMS}
for a in ARMS:
    for k in ROUNDS:
        p = ROOT / f"{a}-{k}" / "cancel-load.json"
        if not p.exists():
            continue
        j = json.load(open(p))
        D[a][k] = [ext(r) for r in j["runs"] if r["phase"] == "extract" and r["phaseAtFire"] == "indexing"]


def ratios(num, den, mi):
    out = []
    for k in ROUNDS:
        if k in D[num] and k in D[den]:
            out += [n[mi] / d[mi] for n, d in zip(D[num][k], D[den][k], strict=False)]
    return out


def q(v):
    s = sorted(v)
    qs = S.quantiles(s, n=4, method="inclusive") if len(s) > 1 else [s[0]] * 3
    return [round(s[0], 3), round(qs[0], 3), round(S.median(s), 3), round(qs[2], 3), round(s[-1], 3)]


res = {}
for a in ARMS:
    for mi, nm in ((0, "M"), (1, "P")):
        vals = [x[mi] for k in ROUNDS for x in D[a].get(k, [])]
        if not vals:
            continue
        row = {
            "n": len(vals),
            "median_ms": round(S.median(vals), 1),
            "job_medians": {k: round(S.median([x[mi] for x in D[a][k]]), 1) for k in D[a]},
        }
        if a != "base":
            pr = ratios(a, "base", mi)
            row["paired_median_ratio"] = round(S.median(pr), 4)
            row["paired_min_q1_med_q3_max"] = q(pr)
            # per-round paired median (spread across rounds = noise)
            row["per_round_ratio"] = {
                k: round(S.median([n[mi] / d[mi] for n, d in zip(D[a][k], D["base"][k], strict=False)]), 3) for k in D[a] if k in D["base"]
            }
        res[f"{a}/{nm}"] = row
# A/A noise floor: c40a vs c40b paired
for mi, nm in ((0, "M"), (1, "P")):
    if D["c40a"] and D["c40b"]:
        pr = ratios("c40b", "c40a", mi)
        res[f"AA c40b/c40a/{nm}"] = {"paired_median_ratio": round(S.median(pr), 4), "paired_min_q1_med_q3_max": q(pr), "n": len(pr)}
print(json.dumps(res, indent=1))
json.dump(res, open(ROOT / "summary.json", "w"), indent=1)
