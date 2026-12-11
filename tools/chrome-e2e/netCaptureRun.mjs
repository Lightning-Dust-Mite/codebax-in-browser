// Network-capture driver (CIB-32): a real Chrome for Testing, the BUILT extension loaded unpacked (read-only input), a throwaway profile under
// /private/tmp, and a loopback HTTPS server standing in for the GitHub hosts (host-resolver MAP; every other name fails to resolve).
// CDP `Network` is enabled on every target (netCaptureSession.mjs, Target.setAutoAttach flatten, Network.enable before resume) and the
// server logs what reaches it. Four phases:
//   idle    the extension installed, one fixture github.com page open, nothing triggered, IDLE_MS (default 60000): zero requests from any context
//   lookup  one production `shard` message from the content-script world: only declared hosts, no credential header, none from the
//           offscreen / analyzer context
//   analysis  the fixture snapshot of run.mjs analysed through the production path (the service-worker harness of swHarness.ts, bundled by
//           bundle.mjs: lifecycle -> offscreen document via chrome.offscreen -> real analyzer -> store), with the offscreen document (and any
//           analyzer worker) attached: it makes 0 requests; every request of any context is to a declared host, no credential header
//   download  one production `index` job from the content-script world on a COLD offscreen document: the tarball GET to codeload (answered
//           by the loopback server from a small fixture commit), verified extraction, analysis and the store write. Every request comes from
//           the service worker, to a declared host, no credential header; the new offscreen document is attached paused-before-resume
// Output: OUT_DIR/net-capture.json (schema in netCapture.mjs). Exit 0 only when the report is `complete` with zero violations.
// HEAVY (a real browser, ~3 min): register it on the lane (tools/campaign/lane.py); do not run it ad hoc.
//
// env: CHROME_BIN EXT_DIR (the built extension directory, read-only) PORT TLS_PORT (free ports; never 9333/9339/9340/3333/9350, 9561-9564)
//      SW_BUNDLE (optional: a bundle.mjs output; built into OUT_DIR when unset)
//      JOB (default "run") OUT_DIR (default /private/tmp/cbx-cib32-netcap/<JOB>) IDLE_MS FETCHER_SRC (default apps/extension/src/fetcher.ts of this checkout)
// Usage: node tools/chrome-e2e/netCaptureRun.mjs
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import { assertPortsFree } from "./chromeGuard.mjs";
import { FILES, IDENTITY } from "./fixture.mjs";
import { buildBlobPage, fixtureApiAnswer } from "./ghLib.mjs";
import { evalIn, findIsolatedContext } from "./isolated.mjs";
import { buildReport, declaredHosts, MIN_IDLE_MS, makePhaseClock, NetRecorder } from "./netCapture.mjs";
import { CaptureSession } from "./netCaptureSession.mjs";
import { tarGz } from "./tarball.mjs";

const need = (k) => {
  const v = process.env[k];
  if (v === undefined || v === "") throw new Error(`missing env ${k}`);
  return v;
};
const RESERVED = [9333, 9339, 9340, 3333, 9350, 9561, 9562, 9563, 9564, 9571, 9572, 9573, 9574];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = path.dirname(fileURLToPath(import.meta.url));
const KY = {
  owner: "sindresorhus",
  repo: "ky",
  sha: "3541888878c4d303a8bc2ad61815f4e048f55a5d",
  repoId: 311385786,
};

/** The file the fixture page shows, and the commit tarball the loopback server answers the codeload GET with (a small self-contained project). */
const PAGE_PATH = "source/core/Ky.ts";
const PAGE_SOURCE = "// net capture fixture\nexport {};\n";
const TARBALL_PATH = `/${KY.owner}/${KY.repo}/tar.gz/${KY.sha}`;
const tarballBody = () => tarGz(`${KY.repo}-${KY.sha}`, { ...FILES, [PAGE_PATH]: PAGE_SOURCE });
const TERMINAL = ["complete", "partial", "cancelled", "failed"];
const DOWNLOAD_TIMEOUT_MS = 120_000;

function treeSha(dir) {
  const lines = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else
        lines.push(`${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}  ${path.relative(dir, p)}`);
    }
  };
  walk(dir);
  return { treeSha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex"), files: lines.length };
}

function makeCert() {
  const dir = fs.mkdtempSync("/private/tmp/cbx-netcap-tls-");
  execFileSync(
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
      "/CN=github.com",
      "-keyout",
      path.join(dir, "tls.key"),
      "-out",
      path.join(dir, "tls.crt"),
    ],
    { stdio: "ignore" },
  );
  return dir;
}

/** One local HTTPS server for github.com, api.github.com and codeload.github.com; every request is logged (host header, no values). */
async function startServer({ tlsDir, port, page, spec, serverLog }) {
  const https = await import("node:https");
  const tarball = tarballBody();
  const srv = https.createServer(
    { key: fs.readFileSync(path.join(tlsDir, "tls.key")), cert: fs.readFileSync(path.join(tlsDir, "tls.crt")) },
    (req, res) => {
      const host = String(req.headers.host ?? "")
        .replace(/:\d+$/, "")
        .toLowerCase();
      serverLog.push({ t: Date.now(), host, method: req.method, path: String(req.url).split("?")[0] });
      const url = `https://${host}${req.url}`;
      if (host === "codeload.github.com" && req.method === "GET" && String(req.url).split("?")[0] === TARBALL_PATH) {
        res.writeHead(200, { "content-type": "application/x-gzip", "access-control-allow-origin": "*" });
        res.end(tarball);
        return;
      }
      if (url === page.url) {
        res.writeHead(200, Object.fromEntries(page.headers.map((h) => [h.name, h.value])));
        res.end(page.html);
        return;
      }
      const a = fixtureApiAnswer(req.method, url, spec);
      res.writeHead(a?.status ?? 404, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
      });
      res.end(JSON.stringify(a?.body ?? { message: "not part of the fixture" }));
    },
  );
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  return srv;
}

async function main() {
  const CHROME_BIN = need("CHROME_BIN");
  const EXT_DIR = path.resolve(need("EXT_DIR"));
  const PORT = Number(need("PORT"));
  const TLS_PORT = Number(need("TLS_PORT"));
  const JOB = process.env.JOB ?? "run";
  const OUT_DIR = path.resolve(process.env.OUT_DIR ?? `/private/tmp/cbx-cib32-netcap/${JOB}`);
  const IDLE_MS = Number(process.env.IDLE_MS ?? MIN_IDLE_MS);
  const FETCHER_SRC = path.resolve(process.env.FETCHER_SRC ?? path.join(here, "../../apps/extension/src/fetcher.ts"));
  for (const p of [PORT, TLS_PORT])
    if (RESERVED.includes(p)) throw new Error(`port ${p} is reserved for another session`);
  if (PORT === TLS_PORT) throw new Error("PORT and TLS_PORT must differ");
  await assertPortsFree({ PORT, TLS_PORT });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let SW_BUNDLE = process.env.SW_BUNDLE ? path.resolve(process.env.SW_BUNDLE) : null;
  if (SW_BUNDLE === null) {
    SW_BUNDLE = path.join(OUT_DIR, "sw-harness.js");
    execFileSync("node", [path.join(here, "bundle.mjs"), SW_BUNDLE], { stdio: "ignore" });
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  const { allowed, problems: hostProblems } = declaredHosts({
    fetcherSource: fs.readFileSync(FETCHER_SRC, "utf8"),
    manifest,
  });
  const tree = treeSha(EXT_DIR);
  const build = { dir: EXT_DIR, name: manifest.name, extensionTreeSha256: tree.treeSha256, fileCount: tree.files };
  try {
    build.head = execFileSync("git", ["-C", EXT_DIR, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    build.head = null;
  }

  const page = buildBlobPage({ ...KY, path: PAGE_PATH, source: PAGE_SOURCE });
  const serverLog = [];
  const tlsDir = makeCert();
  const profile = fs.mkdtempSync("/private/tmp/cbx-netcap-profile-");
  const startedAt = new Date().toISOString();
  const captureErrors = [];
  const phases = [];
  let srv = null;
  let chrome = null;
  let cdp = null;
  let env = {};
  let setup = { enabledContexts: [], observedContexts: [], attach: [], pageNavigationSeen: false };
  const recorder = new NetRecorder();
  let session = null;
  try {
    srv = await startServer({
      tlsDir,
      port: TLS_PORT,
      page,
      spec: { owner: KY.owner, repo: KY.repo, repoId: KY.repoId, shas: [KY.sha] },
      serverLog,
    });
    const args = [
      "--headless=new",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${PORT}`,
      "--remote-allow-origins=*",
      `--load-extension=${EXT_DIR}`,
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--no-proxy-server",
      `--host-resolver-rules=MAP github.com 127.0.0.1:${TLS_PORT}, MAP api.github.com 127.0.0.1:${TLS_PORT}, MAP codeload.github.com 127.0.0.1:${TLS_PORT}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
      "--ignore-certificate-errors",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--window-size=1280,800",
      "about:blank",
    ];
    chrome = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "ignore"] });
    let exited = false;
    chrome.on("exit", () => {
      exited = true;
    });
    let ws = null;
    for (let i = 0; i < 100 && ws === null && !exited; i++) {
      try {
        ws = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
      } catch {
        await sleep(300);
      }
    }
    if (ws === null) throw new Error("chrome did not expose the debug port");
    cdp = await Cdp.connect(ws);
    const version = await cdp.send("Browser.getVersion");
    env = { chrome: version.product, userAgent: version.userAgent, debugPort: PORT, tlsPort: TLS_PORT };

    session = new CaptureSession({ cdp, recorder });
    await session.start();

    // The extension's id: its service worker target (the manifest name is read back from it, so a foreign extension cannot pass).
    let extensionId = null;
    for (let i = 0; i < 80 && extensionId === null; i++) {
      const { targetInfos } = await cdp.send("Target.getTargets");
      const sw = targetInfos.find(
        (t) => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url),
      );
      if (sw) extensionId = new URL(sw.url).host;
      else await sleep(250);
    }
    if (extensionId === null) throw new Error("the extension's service worker target was not found");
    recorder.setExtensionId(extensionId);
    env.extensionId = extensionId;
    await session.sweep();

    // The fixture page: opened and settled BEFORE the idle window (its own document request is the capture canary, outside every phase).
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    let pageSession = null;
    for (let i = 0; i < 50 && pageSession === null; i++) {
      await session.settle();
      pageSession = session.sessionFor.get(targetId) ?? null;
      if (pageSession === null) await sleep(100);
    }
    if (pageSession === null) throw new Error("the fixture page target was not attached");
    await cdp.send("Page.navigate", { url: page.url }, pageSession);
    await sleep(3000);
    const iso = await findIsolatedContext({ cdp, pageSession, sleep, extensionId });
    if (iso === null) throw new Error("the extension's isolated world was not found on the fixture page");
    await sleep(2000);
    await session.settle();
    setup = {
      enabledContexts: session.enabledContexts(),
      attach: session.attachRecords(),
      pageNavigationSeen: recorder
        .requests()
        .some((r) => r.context === "page" && r.type === "Document" && r.host === "github.com"),
    };

    // ---- phase 1: idle
    const clock = makePhaseClock({ sleep });
    const idleStart = clock.stamp();
    const sIdle = serverLog.length;
    const idleHold = await clock.holdFor(idleStart, IDLE_MS);
    await session.settle();
    const sLook = serverLog.length; // a loopback request landing in the gap is judged in the NEXT phase, outside its window: never hidden
    const { endedAt: idleEnd, startedAt: lookupStart } = await clock.boundary();
    phases.push({
      name: "idle",
      plannedMs: IDLE_MS,
      startedAt: idleStart,
      endedAt: idleEnd,
      idleHold,
      requests: recorder.requests().filter((r) => r.t >= idleStart && r.t <= idleEnd),
      serverRequests: serverLog.slice(sIdle, sLook).filter((s) => s.t <= idleEnd),
    });

    // ---- phase 2: one lookup (production `shard` message from the content-script world)
    const expr = `(async () => { const r = await chrome.runtime.sendMessage({ kind: "shard", href: location.href, observed: ${JSON.stringify(KY.sha)} }); return { replied: r !== undefined && r !== null, ok: !!(r && r.ok === true), status: r && r.status, reason: r && r.reason }; })()`;
    const reply = await evalIn({ cdp, pageSession }, iso.id, expr);
    await sleep(3000); // late requests of the same lookup
    await session.settle();
    const sAnalysis = serverLog.length;
    const { endedAt: lookupEnd, startedAt: analysisStart } = await clock.boundary();
    phases.push({
      name: "lookup",
      plannedMs: lookupEnd - lookupStart,
      startedAt: lookupStart,
      endedAt: lookupEnd,
      lookup: {
        replyReceived: typeof reply === "object" && reply !== null && reply.replied === true,
        status: reply?.status ?? null,
        reason: reply?.reason ?? null,
        ok: reply?.ok ?? null,
      },
      requests: recorder.requests().filter((r) => r.t >= lookupStart && r.t <= lookupEnd),
      serverRequests: serverLog.slice(sLook, sAnalysis).filter((s) => s.t <= lookupEnd),
    });
    setup.enabledContexts = session.enabledContexts();

    // ---- phase 3: one real analysis through the production path of run.mjs (service-worker harness -> offscreen document -> analyzer)
    const swInfo = (await cdp.send("Target.getTargets")).targetInfos.find(
      (t) => t.type === "service_worker" && t.url === `chrome-extension://${extensionId}/background.js`,
    );
    const swSession = swInfo === undefined ? undefined : session.sessionFor.get(swInfo.targetId);
    if (swSession === undefined) throw new Error("the service worker session is not attached");
    const evalSw = async (expression) => {
      const r = await cdp.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        swSession,
        90_000,
      );
      if (r.exceptionDetails) throw new Error(`service worker eval: ${String(r.exceptionDetails.text).slice(0, 120)}`);
      return r.result?.value;
    };
    await evalSw(fs.readFileSync(SW_BUNDLE, "utf8"));
    if ((await evalSw("globalThis.__cbx.extensionId")) !== extensionId)
      throw new Error("the harness bundle does not run in the extension's service worker");
    const offscreenBefore = await evalSw("globalThis.__cbx.contexts()");
    await evalSw("globalThis.__cbx.hold()");
    const offscreenUrl = `chrome-extension://${extensionId}/offscreen.html`;
    let offSession = null;
    for (let i = 0; i < 150 && offSession === null; i++) {
      const off = (await cdp.send("Target.getTargets")).targetInfos.find((t) => t.url === offscreenUrl);
      await session.sweep(); // also refreshes the recorded url of a target that attached before it navigated
      await session.settle();
      offSession = (off && session.sessionFor.get(off.targetId)) ?? null;
      if (offSession === null) await sleep(200);
    }
    if (offSession === null) throw new Error("the offscreen document target was not attached");
    for (let i = 0; i < 100; i++) {
      const rs = await cdp.send(
        "Runtime.evaluate",
        { expression: "document.readyState", returnByValue: true },
        offSession,
        20_000,
      );
      if (rs.result?.value === "complete") break;
      await sleep(200);
    }
    const offscreenDuring = await evalSw("globalThis.__cbx.contexts()");
    const result = await evalSw(`globalThis.__cbx.analyze(${JSON.stringify({ files: FILES, identity: IDENTITY })})`);
    await sleep(3000); // late requests of the same analysis
    await session.settle();
    await evalSw("globalThis.__cbx.release()");
    await sleep(1000);
    await session.settle();
    await session.sweep();
    // The download phase must start cold: the analysis released its offscreen document; wait (bounded) until none exists.
    let offscreenBeforeDownload = await evalSw("globalThis.__cbx.contexts()");
    for (let i = 0; i < 50 && offscreenBeforeDownload !== 0; i++) {
      await sleep(200);
      offscreenBeforeDownload = await evalSw("globalThis.__cbx.contexts()");
    }
    await session.settle();
    const sDownload = serverLog.length;
    const { endedAt: analysisEnd, startedAt: downloadStart } = await clock.boundary();
    phases.push({
      name: "analysis",
      plannedMs: analysisEnd - analysisStart,
      startedAt: analysisStart,
      endedAt: analysisEnd,
      analysis: {
        status: result?.reply?.status ?? null,
        cached: result?.reply?.cached ?? null,
        storeEntries: result?.storeEntries ?? null,
        offscreenBefore,
        offscreenDuring,
      },
      requests: recorder.requests().filter((r) => r.t >= analysisStart && r.t <= analysisEnd),
      serverRequests: serverLog.slice(sAnalysis, sDownload).filter((s) => s.t <= analysisEnd),
    });

    // ---- phase 4: one cold download + extract + index job (production `index` message from the content-script world, polled with `indexStatus`)
    const send = (msg) =>
      evalIn(
        { cdp, pageSession },
        iso.id,
        `(async () => { const r = await chrome.runtime.sendMessage(${JSON.stringify(msg)}); return r === undefined ? null : r; })()`,
      );
    const started = await send({ kind: "index", href: page.url, observed: KY.sha });
    const jobId = started?.ok === true && started.status === "started" ? started.jobId : null;
    let terminal = null;
    const deadline = Date.now() + DOWNLOAD_TIMEOUT_MS;
    while (jobId !== null && terminal === null && Date.now() < deadline) {
      const st = await send({ kind: "indexStatus", jobId });
      if (st?.ok === true && st.status === "job" && TERMINAL.includes(st.phase)) terminal = st.phase;
      else await sleep(500);
    }
    await sleep(3000); // late requests of the same job
    await session.settle();
    await sleep(1000); // the offscreen document closing
    await session.settle();
    await session.sweep();
    const downloadEnd = clock.stamp();
    phases.push({
      name: "download",
      plannedMs: downloadEnd - downloadStart,
      startedAt: downloadStart,
      endedAt: downloadEnd,
      download: {
        started: jobId !== null,
        terminal,
        reason: jobId === null ? String(started?.reason ?? started?.status ?? "no reply").slice(0, 80) : null,
        offscreenBefore: offscreenBeforeDownload,
      },
      requests: recorder.requests().filter((r) => r.t >= downloadStart && r.t <= downloadEnd),
      serverRequests: serverLog.slice(sDownload).filter((s) => s.t <= downloadEnd),
    });
    setup.enabledContexts = session.enabledContexts();
    setup.observedContexts = recorder.observedContexts();
    setup.attach = session?.attachRecords() ?? null;
    captureErrors.push(...session.errors);
  } catch (e) {
    captureErrors.push(`driver: ${String(e?.message ?? e).slice(0, 200)}`);
    if (session) captureErrors.push(...session.errors);
    setup.enabledContexts = session?.enabledContexts() ?? setup.enabledContexts;
    setup.observedContexts = recorder.observedContexts();
    setup.attach = session?.attachRecords() ?? null;
  } finally {
    try {
      await cdp?.send("Browser.close");
    } catch {
      // already gone
    }
    cdp?.close();
    await sleep(500);
    if (chrome && chrome.exitCode === null) chrome.kill("SIGTERM");
    srv?.close();
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(tlsDir, { recursive: true, force: true });
  }
  const report = buildReport({
    build,
    params: {
      job: JOB,
      idleMs: IDLE_MS,
      fixture: `${KY.owner}/${KY.repo}@${KY.sha.slice(0, 8)}`,
      ports: { PORT, TLS_PORT },
    },
    env,
    phases,
    setup,
    allowedHosts: allowed,
    hostProblems,
    captureErrors,
    startedAt,
    finishedAt: new Date().toISOString(),
  });
  const file = path.join(OUT_DIR, "net-capture.json");
  fs.writeFileSync(file, `${JSON.stringify(report, null, 1)}\n`);
  console.log(
    JSON.stringify({
      outcome: report.outcome,
      violations: report.violations.length,
      incompleteReasons: report.incompleteReasons,
      file,
    }),
  );
  process.exit(report.outcome === "complete" && report.violations.length === 0 ? 0 : 1);
}

await main();
