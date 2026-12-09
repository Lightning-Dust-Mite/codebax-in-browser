"""Summarise tools/bench run-v2 schema-v1 files of the mvp-1.0 re-measure.

usage: python3 analyze_v2_mvp10.py <dir with v2-mvp10-<mode>.json>   (output is analysis.txt in this directory)

Readings of "released at +30 s" (V2: <= control + 10 MB, or the extension process has exited, counted 0):
  literal       control extension process counted 0 at +30 s (the un-pinged `control` exits), so the threshold is 10 MB;
  alive-level   control extension process while still alive (median of `control` at +20 s) plus 10 MB;
  matched       ADR-0002 amendment: per cycle and offset, against the lifecycle-matched `control_keepalive` (never exited).
                An offset whose matched control is not alive is NOT_VERIFIED, never 0. Required: ceil(0.9 * cycles) released.
"""

import json
import math
import statistics as st
import sys
from pathlib import Path
from typing import Any

MODES = ["control", "control_keepalive", "normal", "keepalive", "close_during", "cancel"]
OFFSETS = ["post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"]
BOUND_MB = 10.0

Sample = dict[str, Any]
Cycles = dict[int, dict[str, Sample]]


def ext(s: Sample) -> float | None:
    """Extension-process MB; None when no extension process is measured alive (exited, absent or unmeasured)."""
    procs = [p for p in s["procs"] if p["kind"] == "renderer+ext"]
    if any(p["status"] == "failed" for p in procs):
        return None
    ok = [p["mb"] for p in procs if p["status"] == "ok"]
    return sum(ok) if ok else None


def load(d: Path, mode: str) -> tuple[dict[str, Any], Cycles]:
    m = json.loads((d / f"v2-mvp10-{mode}.json").read_text())
    by: Cycles = {}
    for s in m["samples"]:
        if s["cycle"] >= 1:
            by.setdefault(s["cycle"], {})[s["name"]] = s
    return m, by


def at(by: Cycles, cycle: int, off: str) -> float | None:
    s = by.get(cycle, {}).get(off)
    return None if s is None else ext(s)


def fmt(v: float | None) -> str:
    return "exited" if v is None else f"{v:.0f}"


def main(d: Path) -> None:
    data = {m: load(d, m) for m in MODES if (d / f"v2-mvp10-{m}.json").exists()}
    for mode, (m, by) in data.items():
        p = m["provenance"]
        print(
            f"== {mode}: outcome={m['outcome']} settled={m['settle']['settled']} unreliable={m['settle']['unreliableSamples']} "
            f"cleanupFailures={len(m['cleanupFailures'])} headed={m['headed']} cycles={m['cycles']} "
            f"chrome={p['chromeVersion']} commit={p['gitCommit'][:8]} pyright={p['pyrightBuild']}"
        )
        print("cycle | ext MB at " + " | ".join(OFFSETS))
        for c in sorted(by):
            print(f"{c:5d} | " + " | ".join(fmt(at(by, c, o)) for o in OFFSETS))

    ctrl = data["control"][1]
    c20 = [v for c in ctrl if (v := at(ctrl, c, "post_+20s")) is not None]
    c30 = [at(ctrl, c, "post_+30s") for c in ctrl]
    thr_alive = st.median(c20) + BOUND_MB
    thr_literal = (0.0 if all(v is None for v in c30) else st.median([v for v in c30 if v is not None])) + BOUND_MB
    print(
        f"\nthresholds: alive-level {thr_alive:.0f} MB (control alive median at +20 s {st.median(c20):.0f} + {BOUND_MB:.0f}); "
        f"literal {thr_literal:.0f} MB (control exited at +30 s in {sum(v is None for v in c30)}/{len(c30)} cycles)"
    )
    mc = data["control_keepalive"][1]
    cycles = sorted(mc)
    required = math.ceil(0.9 * len(cycles))
    print(f"matched control: control_keepalive, required {required}/{len(cycles)}")
    print("\nmode | literal@30s | alive-level@30s | matched@30s (released/NOT_VERIFIED) | ext at +45s exited")
    for mode in ["normal", "keepalive", "close_during", "cancel"]:
        if mode not in data:
            print(f"{mode} | NOT_RUN (no result file)")
            continue
        by = data[mode][1]
        cyc = sorted(by)
        vals = [at(by, c, "post_+30s") for c in cyc]
        lit = sum(v is None or v <= thr_literal for v in vals)
        alive = sum(v is None or v <= thr_alive for v in vals)
        released = unverified = 0
        for c in cyc:
            cm = at(mc, c, "post_+30s")
            if cm is None:
                unverified += 1
                continue
            tv = vals[cyc.index(c)]
            released += (0.0 if tv is None else tv) - cm <= BOUND_MB
        verdict = "PASS" if released >= required else ("NOT_VERIFIED" if released + unverified >= required else "FAIL")
        exited = sum(v is None for v in vals)
        print(
            f"{mode} | {lit}/{len(cyc)} | {alive}/{len(cyc)} | {released}/{len(cyc)} {verdict} (NOT_VERIFIED cells {unverified}) | "
            f"{exited}/{len(cyc)}"
        )
        incr = [None if (cm := at(mc, c, "post_+30s")) is None else (v or 0.0) - cm for c, v in zip(cyc, vals, strict=True)]
        print("   incremental over matched control at +30 s:", [None if x is None else round(x) for x in incr])

    ka = data["keepalive"][1]
    ys = [v for c in sorted(ka) if (v := at(ka, c, "post_+45s")) is not None]
    wh = [ka[c]["post_+45s"]["mb"] for c in sorted(ka)]
    diffs = [b - a for a, b in zip(ys[1:], ys[2:], strict=False)]
    print(f"\nkeepalive growth over {len(ys)} cycles: ext +45 s {[round(y) for y in ys]}; whole-browser +45 s {[round(w) for w in wh]}")
    print(
        f"ext cycles 2..: first={ys[1]:.0f} last={ys[-1]:.0f} net={ys[-1] - ys[1]:+.0f} MB; monotonic increase (all steps > 0): "
        f"{all(x > 0 for x in diffs)}; steps {[round(x) for x in diffs]}"
    )


main(Path(sys.argv[1]))
