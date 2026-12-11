// Done-check for the lane job (CIB-32 forged messages): exit 0 only when the report is well formed, every stored verdict is what its evidence
// derives, `outcome` is `complete` and there are zero violations. Usage: node tools/chrome-e2e/forgedMessagesCheck.mjs <forged-messages.json>
import fs from "node:fs";
import { reportPasses, reportProblems } from "./forgedMessages.mjs";

let r = null;
try {
  r = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
} catch (e) {
  console.error(`forgedMessagesCheck: cannot read the report: ${e.message}`);
  process.exit(2);
}
if (reportPasses(r)) {
  console.log("forgedMessages: complete, 0 violations");
  process.exit(0);
}
console.error(
  `forgedMessages: NOT passing: outcome ${r?.outcome}, violations ${r?.violations?.length}, problems ${JSON.stringify(reportProblems(r))}`,
);
process.exit(1);
