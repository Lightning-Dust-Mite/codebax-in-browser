"""Interleaved extraction-cost summary for the CIB-26 yield-interval tuning arms (reads the raw cancel-load.json files)."""

import json
import statistics as S
import sys
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else "/private/tmp/cbx-cib26-cancel")
ARMS = ("base", "c35", "c40", "c50")


def ext(r):
    m = {x["phase"]: x["perfMs"] for x in r["workerFire"]["marks"]}
    t = {x["phase"]: x["atMs"] for x in r["transitions"]}
    return m["indexing"] - m["extracting"], t["indexing"] - t["extracting"]


def q(v, nd=1):
    v = sorted(v)
    a = S.quantiles(v, n=4, method="inclusive")
    return {
        "n": len(v),
        "min": round(v[0], nd),
        "q1": round(a[0], nd),
        "median": round(S.median(v), nd),
        "q3": round(a[2], nd),
        "max": round(v[-1], nd),
        "iqr": round(a[2] - a[0], nd),
    }


D = {a: [] for a in ARMS}
for k in (1, 2, 3):
    for a in ARMS:
        j = json.load(open(ROOT / f"cib26-tune-{a}-{k}" / "cancel-load.json"))
        assert j["invariants"]["ok"]
        D[a] += [ext(r) for r in j["runs"] if r["phase"] == "extract" and r["phaseAtFire"] == "indexing"]

out = {}
for mi, name in ((0, "M"), (1, "P")):
    b = [x[mi] for x in D["base"]]
    out[name] = {"base": q(b), "base_vals": [round(x, 1) for x in b]}
    for a in ("c35", "c40", "c50"):
        s = [x[mi] for x in D[a]]
        pr = [si / bi for si, bi in zip(s, b, strict=True)]
        out[name][a] = {
            "stats": q(s),
            "medianRatio": round(S.median(s) / S.median(b), 4),
            "pairedRatio": q(pr, 3),
            "pairedMedianRatio": round(S.median(pr), 4),
            "pairedMedianPct": round((S.median(pr) - 1) * 100, 1),
            "job_medians": [round(S.median(s[i * 5 : i * 5 + 5]), 1) for i in range(3)],
            "vals": [round(x, 1) for x in s],
        }
    out[name]["base_job_medians"] = [round(S.median(b[i * 5 : i * 5 + 5]), 1) for i in range(3)]
print(json.dumps(out, indent=1))
json.dump(out, open(ROOT / "summary.json", "w"), indent=1)
