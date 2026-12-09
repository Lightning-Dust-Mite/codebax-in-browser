"""Summarise tools/bench run-v2 schema-v1 files. usage: python3 analyze_v2_reclaim.py <dir with v2-reclaim-*.json>

Criteria as registered in benchmarks/mvp1/V2-RESULTS.md and CIB-20:
  released = extension-process (kind renderer+ext) footprint at +30 s <= control ext footprint at +30 s + 10 MB, or process exited (counts 0);
  release criterion: released in >= 9/10 cycles; no monotonic growth across cycles.
"""
import json
import statistics as st
import sys
from pathlib import Path

NAMES = ["pre", "peak", "post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"]
FILES = {"control": "control", "normal": "normal", "keepalive": "keepalive", "close_during": "close-during", "cancel": "cancel"}


def ext(s):
    return sum(p["mb"] for p in s["procs"] if p["kind"] == "renderer+ext" and p["status"] == "ok")


def load(d, mode):
    m = json.loads((Path(d) / f"v2-reclaim-{FILES[mode]}.json").read_text())
    by = {}
    for s in m["samples"]:
        by.setdefault(s["cycle"], {})[s["name"]] = s
    return m, by


def main(d):
    data = {m: load(d, m) for m in FILES}
    cm, cby = data["control"]
    cyc_c = [c for c in sorted(cby) if c >= 1]
    ctrl30 = [ext(cby[c]["post_+30s"]) for c in cyc_c]
    ctrl20 = [ext(cby[c]["post_+20s"]) for c in cyc_c]
    # Two readings of "<= control + 10 MB": literal (control counted 0 once its extension process has exited, as at +30 s)
    # and alive-level (control extension process while still alive, +20 s). The alive-level one is what V2-RESULTS used (31 MB).
    thr_literal = st.median(ctrl30) + 10
    thr = st.median(ctrl20) + 10
    print(f"control ext @+20s: {ctrl20}; @+30s: {ctrl30}")
    print(f"thresholds: alive-level {thr} MB (primary, as in V2-RESULTS); literal {thr_literal} MB (control exited -> 0)")
    for mode, (m, by) in data.items():
        print(f"\n== {mode}: outcome={m['outcome']} settled={m['settle']['settled']} unreliable={m['settle']['unreliableSamples']} cleanupFailures={len(m['cleanupFailures'])} chrome={m['provenance']['chromeVersion']} commit={m['provenance']['gitCommit'][:8]} headed={m['headed']}")
        print("cycle | " + " | ".join(f"ext/whole {n}" for n in NAMES))
        for c in sorted(by):
            if c == 0:
                continue
            print(f" {c:2d} | " + " | ".join(f"{ext(by[c][n]):.0f}/{by[c][n]['mb']:.0f}" if n in by[c] else "-" for n in NAMES))
        if mode == "control":
            continue
        cyc = [c for c in sorted(by) if c >= 1]
        rel30 = {c: ext(by[c]["post_+30s"]) <= thr for c in cyc}
        rel20 = {c: ext(by[c]["post_+20s"]) <= thr for c in cyc}
        relL = {c: ext(by[c]["post_+30s"]) <= thr_literal for c in cyc}
        rel10 = {c: ext(by[c]["post_+10s"]) <= thr for c in cyc}
        print(f"released (alive-level thr) @30s: {sum(rel30.values())}/{len(cyc)} (cycles 2..: {sum(v for c, v in rel30.items() if c > 1)}/{len(cyc)-1}); @20s: {sum(rel20.values())}/{len(cyc)}; @10s: {sum(rel10.values())}/{len(cyc)}")
        print(f"released (literal thr) @30s: {sum(relL.values())}/{len(cyc)}; ext exited (0 MB) at +30s: {sum(ext(by[c]['post_+30s']) == 0 for c in cyc)}/{len(cyc)}")
        base = by[1]  # reclamation delta peak -> +30 s
        print("whole-browser +45s per cycle:", [round(by[c]["post_+45s"]["mb"]) for c in cyc])
        print("ext +45s per cycle:", [round(ext(by[c]["post_+45s"])) for c in cyc])
        print("whole pre per cycle:", [round(by[c]["pre"]["mb"]) for c in cyc])
        ys = [by[c]["post_+45s"]["mb"] for c in cyc if c > 1]
        diffs = [b - a for a, b in zip(ys, ys[1:])]
        print(f"whole +45s cycles 2..: first={ys[0]} last={ys[-1]} net={ys[-1]-ys[0]:+.0f} monotonic_increase={all(x > 0 for x in diffs)} steps={diffs}")
        ps = [ext(by[c]["pre"]) for c in cyc]
        print("ext pre per cycle:", ps)


main(sys.argv[1])

