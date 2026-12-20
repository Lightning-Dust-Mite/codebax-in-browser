"""Deterministic summary of the CIB-30 touch A/B runs (stdlib only).

Usage:
  python3 -I summarize.py [--data DIR] [--admission-log FILE]

Reads DIR/run*.json and writes DIR/summary.json. With --admission-log it also
writes DIR/admission-summary.json from the full (not committed) admission log.
Percentiles are the harness's own per-run values; across runs this reports
min / median / max of those per-run values (no re-sampling).
"""

import argparse
import glob
import json
import os
import re
import statistics

METRICS = ("p50Ms", "p95Ms", "p99Ms", "maxMs")
PARTS = ("total", "read", "touch")
GOAL_MS = 1.0


def spread(values):
    return {
        "values": values,
        "min": min(values),
        "median": statistics.median(values),
        "max": max(values),
    }


def within_goal(p95):
    # The harness timer resolution is 0.1 ms; compare at that resolution.
    return round(p95, 1) <= GOAL_MS


def summarize(data_dir):
    paths = sorted(glob.glob(os.path.join(data_dir, "run[0-9]*.json")))
    runs = []
    for path in paths:
        with open(path, encoding="utf-8") as fh:
            runs.append((os.path.basename(path), json.load(fh)))
    revisions = sorted({r["revision"] for _, r in runs})
    out = {
        "version": "1.0",
        "n": len(runs),
        "revisions": revisions,
        "statistic": "min/median/max over the per-run values; per-run values are "
        "the harness's nearest-rank percentiles over n=1000 (arm) or 2000 (contended) samples",
        "goalP95Ms": GOAL_MS,
        "goalComparison": "P95 rounded to the 0.1 ms timer resolution <= 1 ms",
        "goalVerdict": "NOT_VERIFIED",
        "assertions": [
            {
                "file": name,
                "outcome": r["outcome"],
                "verdict": r["verdict"],
                "passed": r["passed"],
                "failed": r["failed"],
                "assertionIds": len(r["assertions"]),
                "allPass": all(a["status"] == "PASS" for a in r["assertions"]),
                "scenarioErrors": len(r["scenarioErrors"]),
                "ranAt": r["ranAt"],
                "chrome": r["chrome"]["product"],
            }
            for name, r in runs
        ],
        "classes": {},
    }
    classes = sorted(runs[0][1]["scenarios"]["lookup-latency"]["classes"])
    for cls in classes:
        arms_out = {}
        arms = sorted(runs[0][1]["scenarios"]["lookup-latency"]["classes"][cls]["split"])
        for arm in arms:
            parts_out = {}
            for part in PARTS:
                cells = [
                    r["scenarios"]["lookup-latency"]["classes"][cls]["split"][arm][part]
                    for _, r in runs
                ]
                entry = {m: spread([c[m] for c in cells]) for m in METRICS}
                p95s = [c["p95Ms"] for c in cells]
                entry["n"] = [c["n"] for c in cells]
                entry["runsP95WithinGoal"] = sum(1 for p in p95s if within_goal(p))
                entry["runsTotal"] = len(cells)
                parts_out[part] = entry
            arms_out[arm] = parts_out
        classes_out = {"split": arms_out}
        cells = [r["scenarios"]["lookup-latency"]["classes"][cls] for _, r in runs]
        classes_out["combined"] = {m: spread([c[m] for c in cells]) for m in METRICS}
        classes_out["combined"]["runsP95WithinGoal"] = sum(
            1 for c in cells if within_goal(c["p95Ms"])
        )
        classes_out["combined"]["note"] = "all samples of the class, as reported by the harness"
        out["classes"][cls] = classes_out
    return out


def summarize_admission(path):
    admit = []
    refuse = 0
    shadow_refuse_on_admit = 0
    pat = re.compile(r"^(\d{4}-\d\d-\d\dT[\d:]+Z) (ADMIT|REFUSE) heavy \| (.*)$")
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            m = pat.match(line.rstrip("\n"))
            if not m:
                continue
            ts, verdict, rest = m.groups()
            if verdict == "REFUSE":
                refuse += 1
                last_refuse = (ts, rest[:160])
                if refuse == 1:
                    first_refuse = (ts, rest[:160])
            else:
                admit.append(ts)
                if "shadow adaptive: REFUSE" in rest:
                    shadow_refuse_on_admit += 1
    return {
        "dated_refuse_lines": refuse,
        "first_refuse": {"at": first_refuse[0], "detail": first_refuse[1]},
        "last_refuse": {"at": last_refuse[0], "detail": last_refuse[1]},
        "admit_lines": len(admit),
        "admit_timestamps": admit,
        "admit_lines_with_shadow_adaptive_refuse": shadow_refuse_on_admit,
    }


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=here)
    ap.add_argument("--admission-log")
    args = ap.parse_args()
    with open(os.path.join(args.data, "summary.json"), "w", encoding="utf-8") as fh:
        json.dump(summarize(args.data), fh, indent=1, sort_keys=True)
        fh.write("\n")
    if args.admission_log:
        with open(os.path.join(args.data, "admission-summary.json"), "w", encoding="utf-8") as fh:
            json.dump(summarize_admission(args.admission_log), fh, indent=1, sort_keys=True)
            fh.write("\n")


if __name__ == "__main__":
    main()
