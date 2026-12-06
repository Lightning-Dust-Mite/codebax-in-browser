// One GET of a public github.com blob page, judged by canary.mjs. Usage: node tools/chrome-e2e/live-canary/run.mjs [url]
// Env: CANARY_URL (default below), CANARY_OUT (optional JSON report path). Exit 1 on a structural failure, 2 when github.com was unreachable.

import fs from "node:fs";
import { judgeLive } from "./canary.mjs";

const url = process.argv[2] ?? process.env.CANARY_URL ?? "https://github.com/octocat/Hello-World/blob/master/README";
let report;
try {
  const res = await fetch(url, {
    redirect: "follow",
    headers: { "user-agent": "codebax-live-canary/1 (read-only, one GET)" },
  });
  const html = await res.text();
  report = {
    url,
    finalUrl: res.url,
    fetchedAt: new Date().toISOString(),
    ...judgeLive({ status: res.status, cspHeader: res.headers.get("content-security-policy"), html }),
  };
} catch (e) {
  console.error(`github.com unreachable: ${String(e?.message ?? e)}`);
  process.exit(2);
}
const text = `${JSON.stringify(report, null, 2)}\n`;
if (process.env.CANARY_OUT) fs.writeFileSync(process.env.CANARY_OUT, text);
console.log(text);
process.exit(report.ok ? 0 : 1);
