"""CIB-26 cancel acknowledgement summary per cancel job. Usage: python3 -I analyze_cancel.py <dir>"""

import json
import statistics as S
import sys
from pathlib import Path

ROOT = Path(sys.argv[1])
for d in sorted(ROOT.glob("cancel-*/cancel-load.json")):
    j = json.load(open(d))
    rs = j["runs"]
    ex = [r for r in rs if r["phase"] == "extract"]
    ack = [r["dueToAckMs"] for r in ex if r["ackOutcome"] == "acked" and r["dueToAckMs"] is not None]
    bad = [(r["afterMs"], r["ackOutcome"], r["dueToAckMs"]) for r in ex if r["ackOutcome"] != "acked"]
    print(
        d.parent.name,
        "outcome",
        j["outcome"],
        "runs",
        len(rs),
        "extract",
        len(ex),
        "acked",
        len(ack),
        "median",
        round(S.median(ack), 1) if ack else None,
        "max",
        max(ack) if ack else None,
        ">250",
        sum(a > 250 for a in ack),
        ">150",
        sum(a > 150 for a in ack),
        "nonacked",
        bad,
        "outOfPhase",
        j["outOfPhaseRuns"],
        "disagree",
        j["phaseDisagreementRuns"],
        "offscreenCreates",
        [r["offscreenCreateCalls"] for r in rs if r["offscreenCreateCalls"]][:3],
        "inv",
        {k: v for k, v in j["invariants"].items()},
    )
