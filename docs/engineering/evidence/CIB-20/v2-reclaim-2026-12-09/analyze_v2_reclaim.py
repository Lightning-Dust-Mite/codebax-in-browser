"""Summarise tools/bench run-v2 schema-v1 files. usage: python3 analyze_v2_reclaim.py <dir with v2-reclaim-*.json>

Criteria as registered in benchmarks/mvp1/V2-RESULTS.md and CIB-20:
  released = extension-process (kind renderer+ext) footprint at +30 s <= control ext footprint + 10 MB,
  or the process has exited (counted 0). Release criterion: released in >= 9/10 cycles; no monotonic growth.
"""

import json
import statistics as st
import sys
from pathlib import Path
from typing import Any

NAMES = ["pre", "peak", "post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"]
FILES = {
    "control": "control",
    "normal": "normal",
    "keepalive": "keepalive",
    "close_during": "close-during",
    "cancel": "cancel",
}

Sample = dict[str, Any]
Cycles = dict[int, dict[str, Sample]]


def ext(s: Sample) -> float:
    return sum(p["mb"] for p in s["procs"] if p["kind"] == "renderer+ext" and p["status"] == "ok")


def load(d: str, mode: str) -> tuple[dict[str, Any], Cycles]:
    m = json.loads((Path(d) / f"v2-reclaim-{FILES[mode]}.json").read_text())
    by: Cycles = {}
    for s in m["samples"]:
        by.setdefault(s["cycle"], {})[s["name"]] = s
    return m, by


def count(flags: dict[int, bool], first: int = 1) -> str:
    sel = [v for c, v in flags.items() if c >= first]
    return f"{sum(sel)}/{len(sel)}"


def main(d: str) -> None:
    data = {m: load(d, m) for m in FILES}
    cby = data["control"][1]
    cyc_c = [c for c in sorted(cby) if c >= 1]
    ctrl30 = [ext(cby[c]["post_+30s"]) for c in cyc_c]
    ctrl20 = [ext(cby[c]["post_+20s"]) for c in cyc_c]
    # Two readings of "<= control + 10 MB": literal (control counted 0 once its extension process has exited, as at
    # +30 s) and alive-level (control extension process while still alive, +20 s). V2-RESULTS used the alive level (31).
    thr_literal = st.median(ctrl30) + 10
    thr = st.median(ctrl20) + 10
    print(f"control ext @+20s: {ctrl20}; @+30s: {ctrl30}")
    print(f"thresholds: alive-level {thr} MB (V2-RESULTS typed-rerun reading); literal {thr_literal} MB (control exited -> 0)")
    for mode, (m, by) in data.items():
        prov = m["provenance"]
        print(
            f"\n== {mode}: outcome={m['outcome']} settled={m['settle']['settled']} "
            f"unreliable={m['settle']['unreliableSamples']} cleanupFailures={len(m['cleanupFailures'])} "
            f"chrome={prov['chromeVersion']} commit={prov['gitCommit'][:8]} headed={m['headed']}"
        )
        print("cycle | " + " | ".join(f"ext/whole {n}" for n in NAMES))
        for c in sorted(by):
            if c == 0:
                continue
            cells = [f"{ext(by[c][n]):.0f}/{by[c][n]['mb']:.0f}" if n in by[c] else "-" for n in NAMES]
            print(f" {c:2d} | " + " | ".join(cells))
        if mode == "control":
            continue
        cyc = [c for c in sorted(by) if c >= 1]
        rel30 = {c: ext(by[c]["post_+30s"]) <= thr for c in cyc}
        rel20 = {c: ext(by[c]["post_+20s"]) <= thr for c in cyc}
        rel10 = {c: ext(by[c]["post_+10s"]) <= thr for c in cyc}
        rel_lit = {c: ext(by[c]["post_+30s"]) <= thr_literal for c in cyc}
        print(
            f"released (alive-level thr) @30s: {count(rel30)} (cycles 2..: {count(rel30, 2)}); "
            f"@20s: {count(rel20)}; @10s: {count(rel10)}"
        )
        exited = sum(ext(by[c]["post_+30s"]) == 0 for c in cyc)
        print(f"released (literal thr) @30s: {count(rel_lit)}; ext exited (0 MB) at +30s: {exited}/{len(cyc)}")
        print("whole-browser +45s per cycle:", [round(by[c]["post_+45s"]["mb"]) for c in cyc])
        print("ext +45s per cycle:", [round(ext(by[c]["post_+45s"])) for c in cyc])
        print("whole pre per cycle:", [round(by[c]["pre"]["mb"]) for c in cyc])
        ys = [by[c]["post_+45s"]["mb"] for c in cyc if c > 1]
        diffs = [b - a for a, b in zip(ys, ys[1:], strict=False)]
        mono = all(x > 0 for x in diffs)
        print(f"whole +45s cycles 2..: first={ys[0]} last={ys[-1]} net={ys[-1] - ys[0]:+.0f} monotonic_increase={mono} steps={diffs}")
        print("ext pre per cycle:", [ext(by[c]["pre"]) for c in cyc])


main(sys.argv[1])
