// Single-session product-path runner (CIB-20 V2). ONE Chrome for Testing launch, the BUILT product extension loaded unpacked, N navigations
// (default 100) to a local fixture that answers as github.com, each triggering the product's index job and so the analyzer offscreen
// lifecycle (index request -> download -> analysis -> release). Writes a measurement JSON and, through tools/bench, a growth analysis.
// It asserts nothing about pass/fail beyond writing them. Growth parameters are PROPOSED, not ratified (parametersRatified: false).
//
// usage: node productPathRun.mjs --out <session.json> [--navigations N] [--headed] [--max-minutes M] [--no-extension | --extension-idle | --cancel] [--sample-storage]
//        --no-extension is the CONTROL: same Chrome for Testing, flags, TLS fixture, navigation schedule and sampling, but no
//        --load-extension and no index/indexStatus messaging. It records the same per-process samples and growth analysis (judged on
//        tree@pre only) and only informs attribution of the whole-browser growth; it is not a pass criterion.
//        --extension-idle is the IDLE ARM: the built extension is loaded exactly as in the normal mode (same --load-extension, its content
//        script runs on every page), same schedule, fixture and sampling, but NO index/indexStatus message is ever sent. Judged on
//        tree@pre like the control; it separates "extension present" from "extension indexing".
//        --sample-storage (OPT-IN, default off in every mode) records, after each navigation, navigator.storage.estimate() (usage, quota) as
//        `storage` on the post_+0s sample and the navigation record: from the extension's service worker when the extension is loaded and that
//        worker is running (never woken for this), else from the page origin; a failed reading is null and never aborts the run. In
//        extension modes it ATTACHES a CDP session to the service worker, a perturbation: such a run is not comparable with unsampled runs.
//        node productPathRun.mjs --plan            (prints the runtime estimate and lane window advice; no browser)
// env:   CHROME_BIN (Chrome for Testing; branded Chrome 137+ ignores --load-extension)
//        EXT_DIR (default: the built apps/extension/.output/chrome-mv3 of this checkout)
//        BENCH_DIST (tools/bench/dist, built with `pnpm --filter @codebax/bench build`; default: next to this tool)
// Nothing leaves the machine: --host-resolver-rules maps the three GitHub names to a local TLS server and every other name fails. The
// fixture certificate is self-signed and the browser runs with --ignore-certificate-errors (recorded as a perturbation). Debugger
// attachment: browser-level target discovery plus ONE page session; no session is attached to the service worker or offscreen document.

import { execFile, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Cdp } from "./cdp.mjs";
import { pickIsolatedContext } from "./ghLib.mjs";
import { summariseCancel } from "./productPathCancel.mjs";
import {
  answerFixtureRequest,
  blobHref,
  buildChromeArgs,
  ESTIMATE,
  egressVerdict,
  estimateMinutes,
  FORBIDDEN_PORTS,
  LifecycleTracker,
  modeProvenance,
  PARAMS,
  parsePidRows,
  parseRunArgs,
  runSession,
  sessionIdentities,
  treeHash,
  treeOf,
  windowAdvice,
} from "./productPathLib.mjs";

const execFileP = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const cli = parseRunArgs(process.argv.slice(2));
const { control, extensionIdle, sampleStorage, cancel, navigations } = cli;
const plan = { ...PARAMS, navigations };

if (cli.plan) {
  const est = estimateMinutes(plan);
  console.log(
    JSON.stringify(
      {
        plan,
        estimateConstants: ESTIMATE,
        estimateNote: "arithmetic from constants, NOT_VERIFIED until a smoke run measures them",
        window: windowAdvice(est),
      },
      null,
      1,
    ),
  );
  process.exit(0);
}

const need = (k, v) => {
  if (v === undefined || v === null || v === "") throw new Error(`missing ${k}`);
  return v;
};
const CHROME_BIN = need("CHROME_BIN", process.env.CHROME_BIN);
const EXT_DIR = control
  ? null
  : path.resolve(process.env.EXT_DIR ?? path.join(repoRoot, "apps", "extension", ".output", "chrome-mv3"));
const BENCH_DIST = path.resolve(process.env.BENCH_DIST ?? path.join(repoRoot, "tools", "bench", "dist"));
const OUT = path.resolve(need("--out", cli.out));
const HEADED = cli.headed;
const maxMinutes = cli.maxMinutes;
for (const f of ["sample-once.js", "analyze-session.js"])
  if (!fs.existsSync(path.join(BENCH_DIST, f)))
    throw new Error(`${path.join(BENCH_DIST, f)} is missing: build the bench first`);
if (!control && !fs.existsSync(path.join(EXT_DIR, "manifest.json")))
  throw new Error(`${EXT_DIR}/manifest.json is missing: build the extension first`);

const t0 = performance.now();
const clock = { now: () => performance.now() - t0, sleep: sleepMs };
const tracker = new LifecycleTracker();
const identities = sessionIdentities(navigations);
const cleanups = [];
let stopRequested = null;
const log = (m) => console.log(`[${(clock.now() / 1000).toFixed(1)}s] ${m}`);

function treeEntries(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else
        out.push({
          path: path.relative(dir, p),
          sha256: crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"),
        });
    }
  };
  walk(dir);
  return out;
}

const tryExec = (cmd, args) => {
  try {
    return spawnSync(cmd, args, { encoding: "utf8", timeout: 10_000 }).stdout.trim() || "unknown";
  } catch {
    return "unknown";
  }
};

// ---- the fixture site (TLS, self-signed) ----------------------------------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-product-path-"));
cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
const gen = spawnSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "2",
    "-subj",
    "/CN=fixture.invalid",
    "-keyout",
    path.join(tmp, "k.pem"),
    "-out",
    path.join(tmp, "c.pem"),
  ],
  { encoding: "utf8" },
);
if (gen.status !== 0) throw new Error(`openssl could not create the fixture certificate: ${gen.stderr}`);
const ledger = { api: 0, page: 0, tarball: 0, favicon: 0, unknown: [] };
let apiSinceTake = 0;
const server = https.createServer(
  { key: fs.readFileSync(path.join(tmp, "k.pem")), cert: fs.readFileSync(path.join(tmp, "c.pem")) },
  (req, res) => {
    const a = answerFixtureRequest(
      { method: req.method ?? "GET", host: req.headers.host, url: req.url ?? "/" },
      identities,
    );
    if (a.kind === "api") {
      ledger.api += 1;
      apiSinceTake += 1;
    } else if (a.kind === "unknown") {
      if (ledger.unknown.length < 50)
        ledger.unknown.push({ t: Math.round(clock.now()), host: req.headers.host, method: req.method, url: req.url });
    } else ledger[a.kind] += 1;
    res.writeHead(a.status, Object.fromEntries(a.headers.map((h) => [h.name, h.value])));
    res.end(a.body);
  },
);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
cleanups.push(() => server.close());
const serverPort = server.address().port;
if (FORBIDDEN_PORTS.includes(serverPort)) throw new Error(`fixture server got forbidden port ${serverPort}`);

// ---- the browser ----------------------------------------------------------------------------------------------------------------------
const profile = path.join(tmp, "profile");
const args = buildChromeArgs({ headed: HEADED, profile, extDir: EXT_DIR, serverPort });
const chrome = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "ignore"] });
let chromeExited = false;
chrome.on("exit", () => {
  chromeExited = true;
});
cleanups.push(async () => {
  const rows = parsePidRows(spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout);
  const mine = treeOf(chrome.pid, rows); // our own browser tree only
  for (const p of mine) {
    try {
      process.kill(p, "SIGTERM");
    } catch {}
  }
  for (let i = 0; i < 50 && mine.some((p) => alive(p)); i++) await sleepMs(100);
  for (const p of mine.filter((p) => alive(p))) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
  const left = mine.filter((p) => alive(p));
  if (left.length > 0) throw new Error(`browser processes survived SIGKILL: ${left.join(",")}`);
});
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, () => (stopRequested = `interrupted by ${sig}`));

async function waitFor(what, fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepMs(150);
  }
}

let cdp;
let result;
let provenance = {};
const perturbations = [
  "--ignore-certificate-errors with a self-signed fixture certificate (browser-wide), and --host-resolver-rules mapping three GitHub names to the local fixture server",
  "one page target is attached over CDP with Runtime, Page and ServiceWorker domains enabled; no session is attached to the service worker or the offscreen document",
  "browser-level target discovery (Target.setDiscoverTargets) is on for the whole session",
  ...(control
    ? [
        "CONTROL: the extension is not loaded (no --load-extension) and no index or indexStatus message is sent; the measurement is the harness and fixture baseline only",
      ]
    : extensionIdle
      ? [
          "EXTENSION-IDLE: the extension is loaded (--load-extension) and its content script runs on each page, but no index or indexStatus message is sent",
        ]
      : [
          "the job status is polled (message kind indexStatus) every 500 ms while a job runs, as the product's card does",
          ...(cancel
            ? [
                "--cancel (opt-in cancel arm): CANCEL_PARAMS.delayMs after each job starts, an indexCancel message is sent and its reply time is the ack latency (it includes the CDP round trip); the terminal status is then polled, and productPathCancel.mjs judges cancel versus completion, ack and 30 s release",
              ]
            : []),
        ]),
  ...(sampleStorage
    ? [
        "--sample-storage: after each navigation navigator.storage.estimate() is read, from a short-lived CDP session attached to the extension's RUNNING service worker when the extension is loaded (a stopped worker gives null and is not woken), from the page origin otherwise; the attach perturbs the worker lifecycle, so this run is not comparable with unsampled runs",
      ]
    : []),
  HEADED ? "headed browser" : "headless=new browser",
];
try {
  const portFile = path.join(profile, "DevToolsActivePort");
  const wsUrl = await waitFor(
    "DevToolsActivePort",
    () => {
      if (chromeExited) throw new Error("chrome exited early");
      if (!fs.existsSync(portFile)) return null;
      const [p, p2] = fs.readFileSync(portFile, "utf8").trim().split("\n");
      return p2 ? `ws://127.0.0.1:${p}${p2}` : null;
    },
    45_000,
  );
  if (FORBIDDEN_PORTS.includes(Number(new URL(wsUrl).port)))
    throw new Error("browser debugging port is a forbidden port");
  cdp = await Cdp.connect(wsUrl);
  const version = await cdp.send("Browser.getVersion");
  const manifest = control ? null : JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  const hash = control ? null : treeHash(treeEntries(EXT_DIR));
  provenance = {
    harness: "chrome-e2e productPathRun.mjs (single session)",
    gitCommit: tryExec("git", ["-C", repoRoot, "rev-parse", "HEAD"]),
    chromeProduct: version.product,
    chromeVersion: tryExec(CHROME_BIN, ["--version"]),
    ...modeProvenance(cli),
    ...(cancel ? { cancel: true } : {}),
    extension: control ? null : { name: manifest.name, version: manifest.version, ...hash },
    nodeVersion: process.version,
    host: {
      arch: os.arch(),
      cpu: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      memGb: Math.round(os.totalmem() / 2 ** 30),
      os: tryExec("sw_vers", ["-productVersion"]),
    },
    browserPid: chrome.pid,
    fixture: {
      mappedHosts: ["github.com", "api.github.com", "codeload.github.com"],
      tls: "self-signed",
      everyOtherName: "NOTFOUND",
    },
    parametersRatified: false,
  };

  const page = { sessionId: null, contexts: [], versions: new Map() };
  // Target discovery: the offscreen document is seen created and destroyed without attaching to it.
  cdp.onEvent = (msg) => {
    const t = clock.now();
    if (msg.method === "Target.targetCreated" || msg.method === "Target.targetInfoChanged")
      tracker.onTargetInfo(msg.params.targetInfo, t);
    else if (msg.method === "Target.targetDestroyed") tracker.onTargetDestroyed(msg.params.targetId, t);
    else if (msg.method === "Runtime.executionContextCreated" && msg.sessionId === page.sessionId)
      page.contexts.push(msg.params.context);
    else if (msg.method === "Runtime.executionContextsCleared" && msg.sessionId === page.sessionId)
      page.contexts.length = 0;
    else if (msg.method === "ServiceWorker.workerVersionUpdated")
      for (const v of msg.params.versions) page.versions.set(v.versionId, v);
  };
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  page.sessionId = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  for (const m of ["Runtime.enable", "Page.enable", "ServiceWorker.enable"]) await cdp.send(m, {}, page.sessionId);

  const evalPage = async (expression, extra = {}) => {
    const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, ...extra }, page.sessionId, 60_000);
    if (r.exceptionDetails)
      throw new Error(`evaluate failed: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
    return r.result.value;
  };
  const isolatedId = () =>
    control
      ? null
      : (pickIsolatedContext(page.contexts, { extensionId: "", extensionName: manifest.name })?.id ?? null);
  const send = async (message) => {
    const ctx = await waitFor("the extension's isolated world", isolatedId, 20_000);
    return evalPage(`chrome.runtime.sendMessage(${JSON.stringify(message)})`, { contextId: ctx, awaitPromise: true });
  };
  const workerVersion = () =>
    [...page.versions.values()].filter((v) => String(v.scriptURL).startsWith("chrome-extension://")).at(-1);

  const driver = {
    alive: () => !chromeExited,
    workerState: () => {
      const v = workerVersion();
      return v === undefined
        ? "unknown"
        : v.runningStatus === "running"
          ? "running"
          : v.runningStatus === "stopped"
            ? "stopped"
            : "unknown";
    },
    async recycleWorker() {
      const v = workerVersion();
      if (v === undefined) return;
      await cdp.send("ServiceWorker.stopWorker", { versionId: v.versionId }, page.sessionId).catch(() => {});
      await waitFor("the worker to stop", () => workerVersion()?.runningStatus === "stopped", 10_000).catch(() => {});
    },
    async navigate(id) {
      const href = blobHref(id);
      await cdp.send("Page.navigate", { url: href }, page.sessionId, 30_000);
      await waitFor(
        `page ${id.nav}`,
        async () =>
          (await evalPage(`location.href === ${JSON.stringify(href)} && document.readyState === "complete"`).catch(
            () => false,
          )) === true,
        30_000,
      );
      if (!control) await waitFor("the extension's isolated world", isolatedId, 20_000);
    },
    async requestIndex(id) {
      const r = await send({ kind: "index", href: blobHref(id), observed: id.sha });
      if (r?.ok === true && r.status === "started" && typeof r.jobId === "string")
        return { status: "started", jobId: r.jobId };
      return { status: r?.ok === false ? "refused" : "error", reason: String(r?.reason ?? r?.status ?? "no reply") };
    },
    async pollTerminal(jobId, timeoutMs) {
      const end = Date.now() + timeoutMs;
      let unknown = 0;
      while (Date.now() < end) {
        const r = await send({ kind: "indexStatus", jobId }).catch(() => null);
        if (r?.ok === true && r.status === "job" && ["complete", "partial", "cancelled", "failed"].includes(r.phase))
          return { phase: r.phase };
        unknown = r?.ok === true && r.status === "unknown" ? unknown + 1 : 0;
        if (unknown >= 3) return null;
        await sleepMs(500);
      }
      return null;
    },
    async cancelIndex(jobId) {
      const r = await send({ kind: "indexCancel", jobId });
      return r?.ok === true && r.status === "cancel" && typeof r.outcome === "string" ? { outcome: r.outcome } : null;
    },
    async sampleStorage() {
      const expr = "navigator.storage.estimate().then((e) => ({ usageBytes: e.usage, quotaBytes: e.quota }))";
      const read = async (sessionId) => {
        const r = await cdp.send(
          "Runtime.evaluate",
          { expression: expr, returnByValue: true, awaitPromise: true },
          sessionId,
          10_000,
        );
        if (r.exceptionDetails) throw new Error(`storage estimate failed: ${r.exceptionDetails.text}`);
        return r.result.value;
      };
      if (control) return { source: "page-origin", ...(await read(page.sessionId)) };
      const { targetInfos } = await cdp.send("Target.getTargets");
      const sw = targetInfos.find(
        (t) => t.type === "service_worker" && String(t.url).startsWith("chrome-extension://"),
      );
      if (sw === undefined) return null; // worker stopped: reading would wake it, which the measurement must not do
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: sw.targetId, flatten: true });
      try {
        return { source: "extension-service-worker", ...(await read(sessionId)) };
      } finally {
        await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      }
    },
    takeApiCalls: () => {
      const n = apiSinceTake;
      apiSinceTake = 0;
      return n;
    },
  };
  const sample = async (name, cycle) => {
    const { stdout } = await execFileP(
      "node",
      [path.join(BENCH_DIST, "sample-once.js"), "--pid", String(chrome.pid), "--name", name, "--cycle", String(cycle)],
      { timeout: 60_000 },
    );
    return JSON.parse(stdout);
  };

  const deadline = Date.now() + maxMinutes * 60_000;
  const writeJson = (m) => {
    const body = {
      schemaVersion: 1,
      kind: "product-path-session",
      plan,
      provenance,
      perturbations: m.perturbations.length === 0 ? perturbations : [...perturbations, ...m.perturbations],
      ledger,
      egress: egressVerdict(ledger),
      cleanupFailures: [],
      ...m,
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(`${OUT}.tmp`, `${JSON.stringify(body, null, 1)}\n`);
    fs.renameSync(`${OUT}.tmp`, OUT);
    return body;
  };
  log(`session start: ${navigations} navigations, ${os.arch()}, ${version.product}`);
  result = await runSession({
    plan,
    identities,
    driver,
    sample,
    clock,
    tracker,
    persist: writeJson,
    control,
    extensionIdle,
    sampleStorage,
    cancel,
    shouldStop: () => {
      if (stopRequested === null && Date.now() > deadline) stopRequested = `exceeded --max-minutes ${maxMinutes}`;
      return stopRequested;
    },
    log,
  });
  result = {
    ...result,
    offscreenOverlaps: tracker.overlaps,
    offscreenDocumentsSeen: tracker.documentCount,
    offscreenAliveAtEnd: tracker.alive,
  };
} catch (e) {
  result = {
    outcome: "error",
    error: e instanceof Error ? e.message : String(e),
    navs: result?.navs ?? [],
    samples: result?.samples ?? [],
    perturbations: [],
  };
}

const cleanupFailures = [];
cdp?.close();
for (const c of cleanups.reverse())
  try {
    await c();
  } catch (e) {
    cleanupFailures.push({ label: "cleanup", message: e instanceof Error ? e.message : String(e) });
  }
const final = {
  schemaVersion: 1,
  kind: "product-path-session",
  plan,
  provenance,
  perturbations: [...perturbations, ...(result.perturbations ?? [])],
  ledger,
  egress: egressVerdict(ledger),
  cleanupFailures,
  ...result,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(final, null, 1)}\n`);
log(`measurement written: ${OUT} (outcome ${final.outcome}${final.error ? `: ${final.error}` : ""})`);
const growthOut = `${OUT.replace(/\.json$/, "")}.growth.json`;
const analyzeArgs = [path.join(BENCH_DIST, "analyze-session.js"), OUT, "--out", growthOut];
if (control || extensionIdle) analyzeArgs.push("--series", "tree@pre"); // no extension indexing happens in the control or the idle arm: judge the whole tree only
const an = spawnSync("node", analyzeArgs, { encoding: "utf8" });
console.log(an.stderr.trim() || an.stdout.trim());
let cancelOk = true;
if (cancel) {
  const summary = summariseCancel(final);
  fs.writeFileSync(`${OUT.replace(/\.json$/, "")}.cancel.json`, `${JSON.stringify(summary, null, 1)}\n`);
  console.log(`cancel arm: ${summary.verdict} ${JSON.stringify(summary.counts)}`);
  cancelOk = summary.verdict === "PASS"; // fail closed: NOT_VERIFIED is not a success
}
process.exitCode = final.outcome === "complete" && an.status === 0 && cancelOk ? 0 : 1;
