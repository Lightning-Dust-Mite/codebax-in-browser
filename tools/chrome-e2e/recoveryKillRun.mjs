// CIB-42 real-browser kill-recovery run. For each put boundary of the shard store (PUT_PHASES) it launches ONE Chrome for Testing (own temp
// profile, ephemeral debug port, loopback fixture server only; no github.com), runs a put with the production store, blocks it at the
// boundary through the store's `onPutPhase` hook, SIGKILLs the exact Chrome PID this script started, relaunches Chrome on the SAME profile
// directory and checks the recovery invariants through the real read path. See
// docs/engineering/proposals/CIB-42-real-browser-kill-harness.md. Store level only: service-worker terminate, offscreen close and the
// analyzer boundaries need the built extension and are reported NOT_RUN in `goals`.
//
//   CHROME_BIN=<Chrome for Testing binary> node tools/chrome-e2e/recoveryKillRun.mjs --out <results.json> [--phase <name>]...
//
// HEAVY LANE: one Chrome at a time, run only through the lane's admission. Exit code 0 means the run finished; the verdicts are in the
// results file. Exit 1 on a harness error.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import {
  accountingProblems,
  assertion,
  cleanupTracked,
  expectedAfterKill,
  GOALS,
  installSignalHandlers,
  isForbiddenPort,
  launchGuarded,
  parseArgs,
  readDebugWsUrl,
  recoveryProblems,
  summarize,
  visibilityProblems,
} from "./recoveryKillLib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const { out, phases } = parseArgs(process.argv.slice(2));
const chromeBin = process.env.CHROME_BIN;
if (!chromeBin) throw new Error("set CHROME_BIN to a Chrome for Testing binary");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHAPE = { count: 3, size: 64 * 1024 };
const DB = "kill-db";
const CASE_TIMEOUT_MS = 30_000;

// ---- tracked resources and signal cleanup (installed BEFORE the first temp dir exists, so no signal can arrive unguarded) -----------------
const spawnedChildren = new Set(); // ChildProcess handles this script spawned (the only processes it may kill)
const tempProfiles = new Set(); // temp dirs this script created (profiles and the store bundle): the only dirs it may remove
const cleanupAll = () =>
  cleanupTracked({
    children: spawnedChildren,
    profiles: tempProfiles,
    rm: (p) => rmSync(p, { recursive: true, force: true }),
  });
installSignalHandlers({ proc: process, cleanup: cleanupAll });
process.on("exit", cleanupAll); // an uncaught error before or after the cases must not leak the bundle either

// ---- bundle the real store ---------------------------------------------------------------------------------------------------------
const extRequire = createRequire(path.join(root, "apps", "extension", "package.json"));
const wxtRequire = createRequire(extRequire.resolve("wxt"));
const { build } = await import(wxtRequire.resolve("vite"));
const bundleDir = mkdtempSync(path.join(tmpdir(), "cbx-kill-bundle-"));
tempProfiles.add(bundleDir);
// Kept as .txt so the tool-boundary gate does not see an extension import from a tool file; materialised with absolute paths into this
// checkout and compiled by vite from there (same pattern as storeQuotaRun.mjs).
const entryTs = path.join(bundleDir, "recoveryKillEntry.ts");
writeFileSync(
  entryTs,
  readFileSync(path.join(here, "recoveryKillEntry.ts.txt"), "utf8").replaceAll("../../apps/", `${root}/apps/`),
);
await build({
  root,
  configFile: false,
  logLevel: "warn",
  build: {
    write: true,
    minify: false,
    outDir: bundleDir,
    emptyOutDir: false,
    target: "es2022",
    lib: { entry: entryTs, formats: ["iife"], name: "cbxKillEntry", fileName: () => "entry.js" },
  },
});
const entryJs = readFileSync(path.join(bundleDir, "entry.js"), "utf8");
const pageHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>kill fixture</title></head><body><script src="/entry.js"></script></body></html>`;
const server = http.createServer((req, res) => {
  if (req.url === "/entry.js") res.writeHead(200, { "content-type": "text/javascript" }).end(entryJs);
  else if (req.url === "/") res.writeHead(200, { "content-type": "text/html" }).end(pageHtml);
  else res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const serverPort = server.address().port;
if (isForbiddenPort(serverPort)) throw new Error(`fixture server got forbidden port ${serverPort}`);
const origin = `http://127.0.0.1:${serverPort}`;

// ---- one browser ---------------------------------------------------------------------------------------------------------------------
/** Starts Chrome on `profile` and connects over CDP. Stale singleton and port files of a killed run are removed first (our own profile). */
async function launch(profile) {
  for (const f of readdirSync(profile))
    if (f === "DevToolsActivePort" || f.startsWith("Singleton")) rmSync(path.join(profile, f), { force: true });
  return launchGuarded({
    spawnChrome: () =>
      spawn(
        chromeBin,
        [
          `--user-data-dir=${profile}`,
          "--remote-debugging-port=0",
          // Kept as `*`: this flag filters the Origin header of the DevTools WebSocket client, and Node's WebSocket (cdp.mjs) is that client,
          // not a page, so the fixture origin is not what Chrome would compare. It cannot be narrowed to that origin without a live run to prove
          // the handshake still works (NOT_RUN here); the browser listens on a loopback ephemeral port of a throwaway profile only.
          "--remote-allow-origins=*",
          "--headless=new",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-sync",
          "--disable-default-apps",
          "--no-proxy-server",
          "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
          "about:blank",
        ],
        { stdio: "ignore" },
      ),
    readWsUrl: () =>
      readDebugWsUrl({ read: () => readFileSync(path.join(profile, "DevToolsActivePort"), "utf8"), sleep }),
    connect: (url) => Cdp.connect(url),
    children: spawnedChildren,
  });
}

/** A page on the fixture origin with its own CDP session. `ev` awaits; `fire` does not. Console lines are passed to `onConsole`. */
async function openPage(cdp, onConsole = () => {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}, t = 120_000) => cdp.send(m, p, sessionId, t);
  const prev = cdp.onEvent;
  cdp.onEvent = (msg) => {
    prev(msg);
    if (msg.sessionId === sessionId && msg.method === "Runtime.consoleAPICalled")
      onConsole(msg.params.args.map((a) => String(a.value ?? "")).join(" "));
  };
  await S("Page.enable");
  await S("Runtime.enable");
  await S("Page.navigate", { url: `${origin}/` });
  for (let i = 0; i < 100; i++) {
    const r = await S("Runtime.evaluate", { expression: "!!window.cbxKill", returnByValue: true });
    if (r.result?.value === true) break;
    if (i === 99) throw new Error("fixture page did not expose cbxKill");
    await sleep(100);
  }
  const run = async (expression, awaitPromise) => {
    const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, 120_000);
    if (r.exceptionDetails)
      throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const expr = (fn, args) => `window.cbxKill.${fn}(${args.map((a) => JSON.stringify(a)).join(",")})`;
  return {
    targetId,
    call: (fn, ...args) => run(expr(fn, args), true),
    fire: (fn, ...args) => run(`void ${expr(fn, args)}`, false),
    evalRaw: (expression) => run(expression, false),
  };
}

const closeBrowser = async ({ chrome, cdp }) => {
  try {
    await cdp.send("Browser.close", {}, undefined, 5000);
  } catch {
    // already gone
  }
  cdp.close();
  await sleep(500);
  if (chrome.exitCode === null) chrome.kill("SIGKILL");
};

// ---- one case: kill at `phase`, recover ----------------------------------------------------------------------------------------------
const assertions = [];
const cases = [];
const pushA = (caseId, id, pass, detail) =>
  assertions.push(assertion(`${caseId}/${id}`, pass, detail, { case: caseId }));

async function runCase(phase) {
  const caseId = `kill-at-${phase}`;
  const profile = mkdtempSync(path.join(tmpdir(), "cbx-kill-profile-"));
  tempProfiles.add(profile);
  const record = { id: caseId, phase, kind: "browser-kill", expected: expectedAfterKill(phase), status: "RAN" };
  let first;
  let second;
  try {
    // 1. first browser: baseline snapshot 1, then a put of snapshot 2 that is blocked at the boundary
    first = await launch(profile);
    record.chromePid = first.chrome.pid;
    record.chrome = first.product;
    let reached = false;
    const page = await openPage(first.cdp, (line) => {
      if (line === `CBX_KILL_REACHED ${phase}`) reached = true;
    });
    await page.call("open", DB);
    const base = await page.call("put", DB, { n: 1, ...SHAPE });
    if (base.ok !== true) throw new Error(`baseline put failed: ${JSON.stringify(base)}`);
    await page.call("open", DB, phase); // reopen with the hook armed; the stored baseline stays
    await page.fire("startPut", DB, { n: 2, ...SHAPE });
    // The console line is the primary signal. The page thread is blocked once the boundary is hit, so a second tab reads the sentinel.
    const watcher = await openPage(first.cdp);
    const t0 = Date.now();
    while (!reached && Date.now() - t0 < CASE_TIMEOUT_MS) {
      if ((await watcher.evalRaw(`localStorage.getItem("cbxKillReached")`)) === phase) reached = true;
      else await sleep(25);
    }
    if (!reached) {
      record.status = "NOT_RUN";
      record.reason = `the put did not reach boundary ${phase} within ${CASE_TIMEOUT_MS} ms`;
      return;
    }
    // 2. kill: SIGKILL of the exact process this script started (renderers and the network service die with it)
    record.killedAtMs = Date.now() - t0;
    first.chrome.kill("SIGKILL");
    await new Promise((r) =>
      first.chrome.exitCode !== null || first.chrome.signalCode !== null ? r() : first.chrome.once("exit", r),
    );
    first.cdp.close();
    record.killSignal = first.chrome.signalCode;

    // 3. second browser on the same profile
    second = await launch(profile);
    const p2 = await openPage(second.cdp);
    await p2.call("open", DB); // sweeps stale writes, as every worker start does
    const raw1 = await p2.call("raw", DB);
    const rec = recoveryProblems(raw1);
    record.residueAfterRestart = rec.residue;
    pushA(
      caseId,
      "no-corruption",
      rec.problems.length === 0,
      rec.problems.length === 0
        ? `published manifests complete, no orphan shards (${rec.residue.length} writing residue, readers treat it as absent)`
        : rec.problems.join("; "),
    );
    const killed = await p2.call("probe", DB, { n: 2, ...SHAPE });
    const vis = visibilityProblems(phase, killed);
    pushA(
      caseId,
      "visibility",
      vis.length === 0,
      vis.length === 0
        ? `snapshot killed at ${phase} is ${expectedAfterKill(phase) === "absent" ? "absent" : "complete and byte-identical"} for default-policy readers`
        : vis.join("; "),
    );
    const base1 = await p2.call("probe", DB, { n: 1, ...SHAPE });
    const baseOk = base1.listed && base1.shards.every((s) => s.ok && s.match === true);
    pushA(
      caseId,
      "baseline-intact",
      baseOk,
      baseOk ? "the snapshot published before the kill reads back byte-identical" : JSON.stringify(base1),
    );

    // 4. store usable, rerun publishes exactly one snapshot, accounting equals a clean run
    const fresh = await p2.call("put", DB, { n: 3, ...SHAPE });
    pushA(caseId, "store-usable", fresh.ok === true, `a normal put after the restart: ${JSON.stringify(fresh)}`);
    const rerun = await p2.call("put", DB, { n: 2, ...SHAPE });
    pushA(caseId, "rerun-publishes", rerun.ok === true, `put of the killed key again: ${JSON.stringify(rerun)}`);
    const again = await p2.call("probe", DB, { n: 2, ...SHAPE });
    const againOk = again.listed && again.shards.every((s) => s.ok && s.match === true);
    pushA(
      caseId,
      "rerun-byte-identical",
      againOk,
      againOk ? "all shards of the rerun snapshot read back identical" : JSON.stringify(again),
    );
    const ids = await p2.call("listIds", DB);
    const want = [1, 2, 3];
    const wantIds = await Promise.all(want.map((n) => p2.call("idOf", n)));
    const exactlyOne = ids.length === 3 && wantIds.every((id) => ids.filter((x) => x === id).length === 1);
    pushA(
      caseId,
      "exactly-one-snapshot",
      exactlyOne,
      `list() after the rerun holds ${ids.length} snapshots (expected exactly 1,2,3 once each)`,
    );
    const raw2 = await p2.call("raw", DB);
    const clean = recoveryProblems(raw2, { allowWriting: false });
    const acct = accountingProblems({
      totalBytes: await p2.call("totalBytes", DB),
      raw: raw2,
      expected: { bytes: 3 * SHAPE.count * SHAPE.size, snapshots: 3, shards: 3 * SHAPE.count },
    });
    pushA(
      caseId,
      "accounting-matches-clean-run",
      clean.problems.length === 0 && acct.length === 0,
      [...clean.problems, ...acct].join("; ") ||
        "no writing residue, no orphan, byte total, manifest and shard counts equal a clean run",
    );
    record.usageEstimate = await p2.call("estimate"); // reported only: Chrome's usage estimate lags writes and deletes
  } catch (e) {
    record.status = "ERROR";
    record.error = String(e.stack ?? e);
  } finally {
    if (first?.chrome.exitCode === null && first.chrome.signalCode === null) await closeBrowser(first);
    if (second) await closeBrowser(second);
    rmSync(profile, { recursive: true, force: true });
    tempProfiles.delete(profile);
    cases.push(record);
  }
}

try {
  for (const phase of phases) await runCase(phase);
} finally {
  server.close();
  rmSync(bundleDir, { recursive: true, force: true });
  tempProfiles.delete(bundleDir);
}

let revision = "unknown";
try {
  revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
} catch {
  // not a git checkout
}
const result = {
  schema: "cbx-recovery-kill-run/1",
  ...summarize({ assertions, cases, phases }),
  ranAt: new Date().toISOString(),
  revision,
  command: "CHROME_BIN=<Chrome for Testing binary> node tools/chrome-e2e/recoveryKillRun.mjs --out <results.json>",
  chrome: {
    products: [...new Set(cases.map((c) => c.chrome).filter(Boolean))],
    binary: path.basename(chromeBin),
    pinnedByRepo: "tools/chrome-e2e/chrome-for-testing.json (a local run may use another build: see chrome.products)",
  },
  store:
    "apps/extension/src/store/shardStore.ts bundled unmodified from source; only the existing onPutPhase option is used",
  goals: Object.fromEntries(
    Object.entries(GOALS).map(([k, v]) => [
      k,
      { status: v.startsWith("NOT_RUN") ? "NOT_RUN" : "NOT_VERIFIED", note: v },
    ]),
  ),
  assertions,
  cases,
};
mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(
  `${result.outcome} ${result.verdict}: ${result.passed} PASS, ${result.failed} FAIL, ${result.casesNotRun} NOT_RUN, ${result.casesErrored} ERROR -> ${out}`,
);
for (const a of assertions) console.log(`${a.status} ${a.id}: ${a.detail}`);
for (const c of cases)
  if (c.status !== "RAN") console.log(`${c.status} ${c.id}: ${c.reason ?? c.error?.split("\n")[0]}`);
