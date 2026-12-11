import json
import statistics as S


def ext(r):
    m = {x["phase"]: x["perfMs"] for x in r["workerFire"]["marks"]}
    t = {x["phase"]: x["atMs"] for x in r["transitions"]}
    return m["indexing"] - m["extracting"], t["indexing"] - t["extracting"]


def q(v):
    v = sorted(v)
    a = S.quantiles(v, n=4, method="inclusive")
    return {
        "n": len(v),
        "min": round(v[0], 1),
        "q1": round(a[0], 1),
        "median": round(S.median(v), 1),
        "q3": round(a[2], 1),
        "max": round(v[-1], 1),
        "iqr": round(a[2] - a[0], 1),
    }


D = {}
for arm in ("base", "ship"):
    D[arm] = []
    for k in (1, 2, 3):
        j = json.load(open(f"/private/tmp/cbx-cib26-cancel/cib26-il-{arm}-{k}/cancel-load.json"))
        assert j["invariants"]["ok"]
        D[arm] += [ext(r) for r in j["runs"] if r["phase"] == "extract" and r["phaseAtFire"] == "indexing"]

out = {}
for mi, name in ((0, "M"), (1, "P")):
    b = [x[mi] for x in D["base"]]
    s = [x[mi] for x in D["ship"]]
    pr = [si / bi for si, bi in zip(s, b, strict=True)]
    out[name] = {
        "base": q(b),
        "ship": q(s),
        "medianRatio": round(S.median(s) / S.median(b), 4),
        "pairedRatio": q(pr),
        "pairedMedianPct": round((S.median(pr) - 1) * 100, 1),
        "slice_means": {k: [round(S.mean(v[i * 5 : i * 5 + 5][:5]), 1) for i in range(3)] for k, v in (("base", b), ("ship", s))},
        "base_vals": [round(x, 1) for x in b],
        "ship_vals": [round(x, 1) for x in s],
    }
print(json.dumps(out, indent=1))
json.dump(out, open("/private/tmp/cbx-cib26-cancel/il-summary-rerun.json", "w"), indent=1)
