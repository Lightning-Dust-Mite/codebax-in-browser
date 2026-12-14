"""CIB-26 handoff slicing 1.0 re-measure, extra tables. Usage: python3 -I analyze_extra.py <dir>
Reads <dir>/<arm>-L<k>-<a|b>/cancel-load.json and prints the 900-1150 ms AC1 breakdown and the falsification checks."""

import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(sys.argv[1])
ARMS = ("ctl45", "new45")


def load_rows():
    rows = defaultdict(list)
    for p in sorted(ROOT.glob("*-L*/cancel-load.json")):
        arm = p.parent.name.split("-")[0]
        for r in json.load(open(p))["runs"]:
            if r["phase"] == "extract":
                rows[arm].append(r)
    return rows


def bucket(r):
    if r["ackOutcome"] != "acked":
        return "timeout"
    ms = r["dueToAckMs"]
    return "<=250" if ms <= 250 else ("250-500" if ms <= 500 else ">500")


def main():
    rows = load_rows()
    print("== AC1 by arm and offset range, by phase at fire (phase: {bucket: n})")
    for arm in ARMS:
        for lo, hi in ((900, 1100), (900, 1150)):
            rs = [r for r in rows[arm] if lo <= r["afterMs"] <= hi]
            by = defaultdict(lambda: defaultdict(int))
            for r in rs:
                by[r["phaseAtFire"]][bucket(r)] += 1
            tot = defaultdict(int)
            for r in rs:
                tot[bucket(r)] += 1
            ms = [r["dueToAckMs"] for r in rs if r["dueToAckMs"] is not None]
            print(arm, f"{lo}-{hi}", "n", len(rs), dict(tot), "max", max(ms), {k: dict(v) for k, v in by.items()})
    print("== all extract cancels per arm (n, offscreen created, fireLate max/>60, inbound max/>100/null, max ack)")
    for arm in ARMS:
        rs = rows[arm]
        fl = [r["fireLateMs"] or 0 for r in rs]
        ib = [r["split"]["inboundMs"] for r in rs]
        ibv = [x for x in ib if x is not None]
        ms = [r["dueToAckMs"] for r in rs if r["dueToAckMs"] is not None]
        print(
            arm,
            len(rs),
            sum(1 for r in rs if r["offscreenCreateCalls"]),
            max(fl),
            sum(x > 60 for x in fl),
            max(ibv),
            sum(x > 100 for x in ibv),
            len(ib) - len(ibv),
            max(ms),
        )
    print("== slow acks (> 250 ms): arm offset phaseAtFire ack fireLateMs inboundMs outboundMs-if-present")
    for arm in ARMS:
        for r in rows[arm]:
            if bucket(r) != "<=250":
                print(arm, r["afterMs"], r["phaseAtFire"], r["dueToAckMs"], r["fireLateMs"], r["split"])
    print("== new45 runs with offscreen created")
    for r in rows["new45"]:
        if r["offscreenCreateCalls"]:
            print(r["afterMs"], r["phaseAtFire"], r["dueToAckMs"], r["fireLateMs"], r["split"])
    print("== new45 runs with fireLate>60 or inbound>100")
    for r in rows["new45"]:
        if (r["fireLateMs"] or 0) > 60 or (r["split"]["inboundMs"] or 0) > 100:
            print(r["afterMs"], r["phaseAtFire"], r["dueToAckMs"], r["fireLateMs"], r["split"]["inboundMs"], r["offscreenCreateCalls"])
    print("== in-phase (extracting at fire) cancels: n, with offscreen created")
    for arm in ARMS:
        ip = [r for r in rows[arm] if r["phaseAtFire"] == "extracting"]
        print(arm, len(ip), sum(1 for r in ip if r["offscreenCreateCalls"]))
    print("== out-of-phase new45 cancels with offscreen created")
    print(sum(1 for r in rows["new45"] if r["phaseAtFire"] != "extracting" and r["offscreenCreateCalls"]))


main()
