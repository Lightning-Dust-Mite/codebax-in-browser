// Host-run GitHub adapter canary (CIB-44). Usage: node tools/chrome-e2e/live-canary/adapterRun.mjs
// Env: ADAPTER_CANARY_OUT (JSON report path, written for EVERY outcome). Anonymous; at most 8 GETs, 3 s apart; stops at the first 403/429/5xx.
// Exit codes: 0 all match; 1 mismatch (selector/anchor drift or unexpected status); 2 unreachable; 3 rate limited (not drift, no retry);
// 4 target refused; 5 body too large; 6 blocked (api quota unreadable or below the scheduler's reserve).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { runAdapterCanary } from "./adapterCanary.mjs";

const git = (...args) => {
  try {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};
const { exitCode, report } = await runAdapterCanary({
  provenance: {
    gitCommit: git("rev-parse", "HEAD"),
    node: process.version,
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
  },
});
if (process.env.ADAPTER_CANARY_OUT)
  fs.writeFileSync(process.env.ADAPTER_CANARY_OUT, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
process.exit(exitCode);
