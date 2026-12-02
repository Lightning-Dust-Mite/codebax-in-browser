"""usage: python3 -I summarize.py <run out dir>  -- aggregate counts and cause histogram from run_pyright_fs.mjs output."""
import collections, json, sys
from pathlib import Path

d = Path(sys.argv[1])
s = json.loads((d / "summary.json").read_text())
tot = {"def": collections.Counter(), "ref": collections.Counter()}
print("native", s["nativeVersion"])
for r in s["repos"]:
    for k in tot:
        tot[k].update(r["counts"][k])
    b = r["browser"]
    print(f'{r["repo"]:28} files={r["files"]:4} def={dict(r["counts"]["def"])} ref={dict(r["counts"]["ref"])} '
          f'ready={b["workerReadyMs"]:.0f}ms snap={b["setSnapshotMs"]:.0f}ms heap={b["peakJsHeapSampledBytes"]/1e6:.0f}MB')
print("TOTAL def", dict(tot["def"]), sum(tot["def"].values()))
print("TOTAL ref", dict(tot["ref"]), sum(tot["ref"].values()))
causes = collections.Counter()
for f in sorted(d.glob("*.diffs.json")):
    for x in json.loads(f.read_text()):
        causes[(x["kind"], x["cat"], x["cause"])] += 1
for k, v in causes.most_common():
    print(v, k)
