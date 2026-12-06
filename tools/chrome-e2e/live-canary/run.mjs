// One GET of a public github.com blob page, judged by canary.mjs. Usage: node tools/chrome-e2e/live-canary/run.mjs [url]
// Env: CANARY_URL (default below), CANARY_OUT (optional JSON report path, written for EVERY outcome).
// Exit codes: 0 ok; 1 structural drift; 2 github.com unreachable; 3 non-200 status (429/5xx/redirect/404: not drift); 4 URL refused; 5 body too large (not parsed).

import fs from "node:fs";
import { runCanary } from "./canary.mjs";

const url = process.argv[2] ?? process.env.CANARY_URL ?? "https://github.com/octocat/Hello-World/blob/master/README";
const { exitCode, report } = await runCanary({
  url,
  out: process.env.CANARY_OUT ?? null,
  writeFile: (p, text) => fs.writeFileSync(p, text),
});
console.log(JSON.stringify(report, null, 2));
process.exit(exitCode);
