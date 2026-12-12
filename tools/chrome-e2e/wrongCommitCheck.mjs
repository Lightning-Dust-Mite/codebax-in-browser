// Done-check for the lane job cib25-wrong-commit (CIB-25): recomputed from the report, never from a stored flag.
// Usage: node tools/chrome-e2e/wrongCommitCheck.mjs <report.json>. Exit 0 only when every wrong-commit case is a PASS.
// The report is routed by shape: a live github.com report (liveWrongCommit.mjs) to judgeLiveReport, a fixture report to judgeWrongCommitReport.
import fs from "node:fs";
import { checkWrongCommitReport } from "./wrongCommitCheckLib.mjs";

let r = null;
try {
  r = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
} catch (e) {
  console.error(`wrongCommitCheck: cannot read the report: ${e.message}`);
  process.exit(2);
}
const v = checkWrongCommitReport(r);
if (v.ok) {
  console.log(`wrongCommit (${v.kind}): all cases PASS`);
  process.exit(0);
}
console.error(`wrongCommit (${v.kind}): NOT passing: ${v.problems.join("; ")}`);
process.exit(1);
