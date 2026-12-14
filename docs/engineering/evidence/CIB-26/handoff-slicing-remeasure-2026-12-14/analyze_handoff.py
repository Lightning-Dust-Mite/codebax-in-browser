"""CIB-26 handoff slicing re-measure. Usage: python3 -I analyze_handoff.py <dir>
reads <dir>/<arm>-L<k>-<a|b>/cancel-load.json (cancel) and <dir>/<arm>-C<round>/cancel-load.json (cost)."""

import json
import statistics as S
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(sys.argv[1])
ARMS = ("ctl45", "new45")


def load(p):
    return json.load(open(p))


def cls(r):
    if r["ackOutcome"] != "acked":
        return "timeout"
    if r["dueToAckMs"] <= 250:
        return "<=250"
    return "250-500" if r["dueToAckMs"] <= 500 else ">500"


def cancel():
    rows = defaultdict(list)
    inv = []
    for p in sorted(ROOT.glob("*-L*/cancel-load.json")):
        arm = p.parent.name.split("-")[0]
        j = load(p)
        inv.append(
            (
                p.parent.name,
                j["outcome"],
                j["invariants"],
                j["outOfPhaseRuns"] if not isinstance(j["outOfPhaseRuns"], list) else len(j["outOfPhaseRuns"]),
            )
        )
        for r in j["runs"]:
            if r["phase"] == "extract":
                rows[(arm, r["afterMs"])].append(r)
    print("== job invariants (name outcome invariants outOfPhaseRuns)")
    for x in inv:
        print(" ", *x)
    print(
        "== per arm/offset: n | <=250 250-500 >500 timeout | in-phase(extracting at fire) n/<=250 | "
        "out-of-phase n/<=250 | offscreen created | median max ms"
    )
    for (arm, off), rs in sorted(rows.items()):
        c = defaultdict(int)
        for r in rs:
            c[cls(r)] += 1
        ip = [r for r in rs if r["phaseAtFire"] == "extracting"]
        op = [r for r in rs if r["phaseAtFire"] != "extracting"]
        ms = [r["dueToAckMs"] for r in rs if r["dueToAckMs"] is not None]
        print(
            arm,
            off,
            len(rs),
            "|",
            c["<=250"],
            c["250-500"],
            c[">500"],
            c["timeout"],
            "|",
            len(ip),
            sum(cls(r) == "<=250" for r in ip),
            "|",
            len(op),
            sum(cls(r) == "<=250" for r in op),
            "|",
            sum(1 for r in rs if r["offscreenCreateCalls"]),
            "|",
            round(S.median(ms), 1),
            max(ms),
        )
    print("== per arm, end offsets 900-1100 (AC1 set) by phase at fire")
    for arm in ARMS:
        for lo, hi, nm in ((900, 1100, "900-1100"), (750, 750, "750")):
            rs = [r for (a, o), v in rows.items() if a == arm and lo <= o <= hi for r in v]
            by = defaultdict(lambda: defaultdict(int))
            for r in rs:
                by[r["phaseAtFire"]][cls(r)] += 1
            print(arm, nm, "n", len(rs), {k: dict(v) for k, v in by.items()})
    print("== falsification: runs with offscreen created, or ack >250 (arm offset phaseAtFire ack offscreen fireLateMs inboundMs)")
    for (arm, off), rs in sorted(rows.items()):
        for r in rs:
            if r["offscreenCreateCalls"] or cls(r) != "<=250":
                print(
                    arm,
                    off,
                    r["phaseAtFire"],
                    r["ackOutcome"],
                    r["dueToAckMs"],
                    r["offscreenCreateCalls"],
                    r["fireLateMs"],
                    r["split"]["inboundMs"],
                    ([x["phase"] for x in (r["workerFire"] or {"marks": []})["marks"]] or [None])[-1],
                )
    print("== fireLate>60 / inbound>100 counts among offscreen-created runs per arm")
    for arm in ARMS:
        oc = [r for (a, o), v in rows.items() if a == arm for r in v if r["offscreenCreateCalls"]]
        print(
            arm,
            "n",
            len(oc),
            "fireLate>60",
            sum((r["fireLateMs"] or 0) > 60 for r in oc),
            "inbound>100",
            sum((r["split"]["inboundMs"] or 0) > 100 for r in oc),
            "inbound null",
            sum(r["split"]["inboundMs"] is None for r in oc),
        )
    print("== AC3: cancel before lease (offscreenCreatesAtFire==0 and phaseAtFire extracting) with offscreen created later")
    for arm in ARMS:
        rs = [r for (a, o), v in rows.items() if a == arm for r in v]
        pre = [r for r in rs if r["phaseAtFire"] == "extracting"]
        print(
            arm,
            "in-phase",
            len(pre),
            "offscreen created",
            sum(1 for r in pre if r["offscreenCreateCalls"]),
            "contexts>0",
            sum(1 for r in pre if r["offscreenContexts"]),
        )


def ext(r):
    m = {x["phase"]: x["perfMs"] for x in r["workerFire"]["marks"]}
    t = {x["phase"]: x["atMs"] for x in r["transitions"]}
    return m["indexing"] - m["extracting"], t["indexing"] - t["extracting"]


def cost():
    D = {}
    for a in ("base", *ARMS):
        for k in (1, 2, 3):
            p = ROOT / f"{a}-C{k}" / "cancel-load.json"
            if not p.exists():
                print("MISSING", p.parent.name)
                return
            j = load(p)
            rs = [r for r in j["runs"] if r["phase"] == "extract"]
            D[(a, k)] = [ext(r) for r in rs if r["phaseAtFire"] == "indexing"]
            print(a, k, j["outcome"], "extract runs", len(rs), "in indexing at fire", len(D[(a, k)]))
    for mi, nm in ((0, "M worker marks"), (1, "P polled")):
        print(nm)
        print("  job medians ms", {a: [round(S.median([x[mi] for x in D[(a, k)]]), 1) for k in (1, 2, 3)] for a in ("base", *ARMS)})
        for a, b in (("ctl45", "base"), ("new45", "base"), ("new45", "ctl45")):
            per, allp = [], []
            for k in (1, 2, 3):
                pr = [x[mi] / y[mi] for x, y in zip(D[(a, k)], D[(b, k)], strict=True)]
                per.append(round(S.median(pr), 3))
                allp += pr
            print(f"  {a}/{b} n={len(allp)} per-round {per} paired median {S.median(allp):.3f} min {min(allp):.3f} max {max(allp):.3f}")


if any(ROOT.glob("*-L*/cancel-load.json")):
    cancel()
if any(ROOT.glob("*-C*/cancel-load.json")):
    cost()
