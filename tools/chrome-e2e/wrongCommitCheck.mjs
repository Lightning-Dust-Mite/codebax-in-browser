// Done-check for the lane job cib25-wrong-commit (CIB-25): recomputed from the report, never from a stored flag.
// Usage: node tools/chrome-e2e/wrongCommitCheck.mjs <report.json>. Exit 0 only when every live wrong-commit case is a PASS.
import fs from "node:fs";
import { judgeWrongCommitReport } from "./wrongCommitReport.mjs";

let r = null;
try {
  r = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
} catch (e) {
  console.error(`wrongCommitCheck: cannot read the report: ${e.message}`);
  process.exit(2);
}
const v = judgeWrongCommitReport(r);
if (v.ok) {
  console.log("wrongCommit: all live cases PASS");
  process.exit(0);
}
console.error(`wrongCommit: NOT passing: ${v.problems.join("; ")}`);
process.exit(1);
