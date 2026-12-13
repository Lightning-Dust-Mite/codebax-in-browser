"""CIB-26 race re-measure: per arm and extract offset, cancels acked within 250 ms.
Usage: python3 -I analyze.py <dir> (reads <dir>/<arm>-L<k>/cancel-load.json)."""

import json
import statistics as S
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(sys.argv[1])
rows = defaultdict(list)
for p in sorted(ROOT.glob("*-L*/cancel-load.json")):
    arm = p.parent.name.split("-")[0]
    j = json.load(open(p))
    for r in j["runs"]:
        if r["phase"] == "extract":
            rows[(arm, r["afterMs"])].append(r)
print("arm offset n within250 timeouts acked>250 offscreenCreated median_ms max_ms outOfPhase | inPhase n within250 max")
for (arm, off), rs in sorted(rows.items()):
    ok = [r for r in rs if r["ackOutcome"] == "acked" and r["dueToAckMs"] <= 250]
    to = [r for r in rs if r["ackOutcome"] != "acked"]
    late = [r for r in rs if r["ackOutcome"] == "acked" and r["dueToAckMs"] > 250]
    oc = sum(1 for r in rs if r["offscreenCreateCalls"])
    ms = [r["dueToAckMs"] for r in rs if r["dueToAckMs"] is not None]
    oop = sum(1 for r in rs if r["phaseAtFire"] != "extracting")
    ip = [r for r in rs if r["phaseAtFire"] == "extracting"]
    ipok = [r for r in ip if r["ackOutcome"] == "acked" and r["dueToAckMs"] <= 250]
    ipmax = max([r["dueToAckMs"] for r in ip if r["dueToAckMs"] is not None], default=0)
    print(arm, off, len(rs), len(ok), len(to), len(late), oc, round(S.median(ms), 1), max(ms), oop, "| in-phase", len(ip), len(ipok), ipmax)
