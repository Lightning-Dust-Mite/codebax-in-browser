// Resumable chunked V2 run (CIB-20 100-navigation growth run, split into lane-sized windows).
// usage: node dist/run-chunked.js --dir <state dir> --chrome <exe> --pyright <dir> [--total 100] [--chunk-size 10] [--max-chunks 1]
//        [--mode keepalive] [--headed]
// Each invocation runs at most --max-chunks missing chunks (run-v2 once per chunk), records each accepted chunk in state.json
// and rewrites growth.json. Re-running continues where it stopped; a chunk file that already validates is adopted, not re-run.
// Exit 0 means "this invocation did what it could", NOT "the run is done": a lane done_check must read state.json (all cycles
// recorded) and growth.json (verdict), see benchmarks/mvp1/V2-RESULTS.md. One invocation per --dir at a time (run.lock).
// Exit codes: 0 chunk(s) done or everything already complete, 1 a chunk failed, 2 bad arguments or state.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runChunked } from "./chunk-runner.js";

const runV2 = path.join(path.dirname(fileURLToPath(import.meta.url)), "run-v2.js");

try {
  process.exitCode = runChunked(
    process.argv.slice(2),
    process.env,
    (args) => spawnSync(process.execPath, [runV2, ...args], { stdio: "inherit" }).status,
  );
} catch (e) {
  console.error("run-chunked failed:", e instanceof Error ? e.message : e);
  process.exitCode = 2;
}
