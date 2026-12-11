// Browser timing of the ADR-0016 Tier A eligibility pass and of partial serving (condition 6.2.3, CIB-143). A small dedicated driver, NOT part of
// the hosted verification (run.mjs): one real Chrome for Testing at a time, the BUILT extension loaded unpacked, a throwaway profile, and
// the harness bundle (swHarness.ts) evaluated in the real service worker. Evidence, informational: numbers on one machine, never an assertion.
//
//   MODE=offline  (default) no network: the resolver rule fails every name except 127.0.0.1. Phases:
//       index    ky-like fixture and the pinned ky@3541888 tarball (fetched by the operator, KY_TARBALL) with and without the per-hop pass
//       cancel   TypeScript cancel-ack latency during indexing of the ky files, several cancel offsets
//       lookup   shard lookup round trip from the extension's isolated world on a github.com fixture page (the worker answers its API
//                through CDP Fetch.fulfillRequest), warm and after the service worker was stopped
//   cancelLoad  (MODE=offline, CIB-26) cancel latency of a REAL index job at several offsets, while the tarball is downloading (body trickled in)
//               and while it is extracting (a tarball of many small files, generated in Node, served by a local HTTPS server the host rules
//               map codeload.github.com to). The production `index` / `indexStatus` / `indexCancel` messages are sent from the extension's
//               content-script world on a fixture github.com page. The cancel is scheduled by a timer INSIDE the service worker
//               (swHarness `armFire`): it is due `afterMs` after arming, the worker stamps when it actually fired (starvation of its event loop),
//               tells the page, the page sends `indexCancel` and stamps the acknowledgement. No cancel goes through a CDP evaluate (a debugger
//               interrupt could hide starvation). Also recorded per run: the job ended `cancelled`, the registry slot is free again (the next
//               `index` is not `busy`), and, for runs that cancelled inside their intended phase only, no offscreen document was created
//               (`offscreenCreateCalls` 0; a run that reached `indexing` is out of phase and legitimately creates one). Output: OUT_DIR/cancel-load.json (schema in cancelLoad.mjs;
//               `outcome` is `complete` only when every planned offset has CANCEL_REPS measured runs: due in the intended phase and ended
//               `cancelled`; out-of-phase runs stay in the report with their reason). Exit code 3 = outcome `incomplete` (any cause; the report
//               lists `unmeasurableOffsets`), 0 = `complete`, 1 = crash / setup failure. The measurement is cancel-to-ACK (`indexCancel` sent until the
//               worker acknowledged) plus a SEPARATELY checked ended-cancelled; it is NOT a cancel-to-stopped time. Offsets and counts: CANCEL_DOWNLOAD_OFFSETS,
//               CANCEL_EXTRACT_OFFSETS (ms from arming), CANCEL_REPS (default 3), CANCEL_FILES (20000), CANCEL_FILE_BYTES (1024),
//               CANCEL_PACE_MS (6000: the worker's per-tab call budget is 12 per minute). TLS_PORT (a free port) serves the fixture;
//               TLS_DIR is optional here (a throwaway certificate is made with openssl when unset). A/B against a build from BEFORE the tar
//               yield (9e9f21f6): point EXT_DIR at that build and pass --before-yield (a label in the report; nothing else changes).
//               The phase of a run comes from PHASE MARKS (phaseMarks.mjs, swHarness `watchPhases`): three worker globals (the tarball fetch,
//               DecompressionStream, crypto.subtle.digest) are wrapped so each registry phase change is paired with a stamped call in the same
//               synchronous run. The run is judged in phase at its DUE time (the cancel intent), not at the fire: a build that blocks the event
//               loop fires late, after the job moved on, and judging at the fire would make the before-yield build exit 3 by construction.
//   MODE=live    one real github.com page of sindresorhus/ky@3541888, production `index` message, real download: index time, tier A count,
//                JS heap before / after. At most ONE run per invocation (the unauthenticated GitHub API is 60 requests per hour, shared).
//
// env: CHROME_BIN EXT_DIR SW_BUNDLE OUT_DIR PORT (a free port, never 9333/9339/9340) KY_TARBALL (path of the pinned tarball) RUNS_FIXTURE RUNS_KY API_DELAY_MS (ms added to every fixture API answer, default 0) TLS_DIR TLS_PORT WARM_N COLD_N
// Usage: node tools/chrome-e2e/tierATiming.mjs [--before-yield] [phase ...]   (phases: index cancel lookup cancelLoad live)

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildReport,
  DEFAULT_OFFSETS,
  exitCodeFor,
  judgeRun,
  latenciesOf,
  manyFilesTarball,
  offsetSchedule,
  parseOffsets,
  phaseFields,
  reportProblems,
  splitOf,
  withFinalSlot,
} from "./cancelLoad.mjs";
import { Cdp } from "./cdp.mjs";
import { assertPortsFree, killOnExit, pidIsSpawnedChrome, readPs, terminateOwn } from "./chromeGuard.mjs";
import { buildBlobPage, fixtureApiAnswer } from "./ghLib.mjs";
import { decodeShard } from "./lib.mjs";
import { createTail, redactLog, withRetry } from "./setupRetry.mjs";
import { summary } from "./timingStats.mjs";

const need = (k) => {
  const v = process.env[k];
  if (v === undefined || v === "") throw new Error(`missing env ${k}`);
  return v;
};
const CHROME_BIN = need("CHROME_BIN");
const EXT_DIR = path.resolve(need("EXT_DIR"));
const SW_BUNDLE = path.resolve(need("SW_BUNDLE"));
const OUT_DIR = path.resolve(need("OUT_DIR"));
const PORT = Number(need("PORT"));
const RESERVED_PORTS = [9333, 9339, 9340, 3333, 9350];
if (RESERVED_PORTS.includes(PORT)) throw new Error("port reserved for another session");
fs.mkdirSync(OUT_DIR, { recursive: true });

export const KY = {
  owner: "sindresorhus",
  repo: "ky",
  sha: "3541888878c4d303a8bc2ad61815f4e048f55a5d",
  repoId: 311385786, // only used for the offline API answers; the live run asks the real API
};
const redact = (text) => redactLog(text, os.homedir());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const report = { schema: 1, startedAt: new Date().toISOString(), phases: {} };
const save = () => fs.writeFileSync(path.join(OUT_DIR, "raw.json"), `${JSON.stringify(report, null, 1)}\n`);

// ---- chrome ------------------------------------------------------------------------------------------------------------------------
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
  return { treeSha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex"), files: lines.length, lines };
}

async function launch({ offline }) {
  // Fail fast, before a profile directory or a Chrome exists, when the debug port is already bound (typically an orphaned Chrome).
  await assertPortsFree({ PORT });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-timing-profile-"));
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${PORT}`,
    "--remote-allow-origins=*",
    `--load-extension=${EXT_DIR}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    ...(offline
      ? [
          "--no-proxy-server",
          `--host-resolver-rules=MAP api.github.com 127.0.0.1:${process.env.TLS_PORT}, MAP github.com 127.0.0.1:${process.env.TLS_PORT}, MAP codeload.github.com 127.0.0.1:${process.env.TLS_PORT}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
          "--ignore-certificate-errors",
        ]
      : []),
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--window-size=1280,800",
    "about:blank",
  ];
  const child = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "pipe"] });
  const spawnedAtMs = Date.now();
  // Read-only identity check (ps) that this PID is still the Chrome spawned here, before any SIGKILL: a reused PID must never be signalled.
  const isOwn = () => pidIsSpawnedChrome(child.pid, { profile, spawnedAtMs }, readPs);
  const onExit = () => killOnExit(child, isOwn);
  process.once("exit", onExit);
  const stderrTail = createTail(4000);
  child.stderr.on("data", (d) => stderrTail.push(d));
  let exited = false;
  child.on("exit", () => {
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
  const cdp = await Cdp.connect(ws);
  const version = await cdp.send("Browser.getVersion");
  return {
    cdp,
    child,
    profile,
    version,
    stderrTail: () => redact(stderrTail.text()),
    async quit() {
      try {
        await cdp.send("Browser.close");
      } catch {
        // already gone
      }
      cdp.close();
      await sleep(500);
      // Only the Chrome this process spawned, through its handle; it must be gone afterwards (throws when it is not).
      try {
        await terminateOwn(child, { isOwn, sleep });
      } finally {
        process.removeListener("exit", onExit);
      }
    },
  };
}

function makeEval(cdp) {
  return async (sessionId, expression, { awaitPromise = true, contextId } = {}) => {
    const r = await cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise, returnByValue: true, ...(contextId === undefined ? {} : { contextId }) },
      sessionId,
      600_000,
    );
    if (r.exceptionDetails)
      throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
}

async function attach(cdp, match, tries = 80) {
  for (let i = 0; i < tries; i++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const t = targetInfos.find(match);
    if (t) {
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      return { sessionId, target: t };
    }
    await sleep(250);
  }
  throw new Error("target not found");
}

async function heapOf(cdp, sessionId) {
  await cdp.send("HeapProfiler.enable", {}, sessionId).catch(() => {});
  await cdp.send("HeapProfiler.collectGarbage", {}, sessionId, 60_000).catch(() => {});
  const m = await cdp.send("Runtime.getHeapUsage", {}, sessionId, 20_000);
  return { jsHeapUsedBytes: Math.round(m.usedSize), jsHeapTotalBytes: Math.round(m.totalSize) };
}

const IDENTITY_FIXTURE = {
  repoId: 99_000_143,
  owner: "ky-like",
  repo: "fixture",
  sha: "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
};

async function setup(offline) {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  const b = await launch({ offline });
  const ev = makeEval(b.cdp);
  let sw;
  try {
    // The worker target can be attached before `chrome.runtime` exists (or appear late): bounded retry of attach + getManifest.
    sw = await withRetry(
      async () => {
        const t = await attach(
          b.cdp,
          (x) => x.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(x.url),
        );
        await b.cdp.send("Runtime.enable", {}, t.sessionId);
        const name = await ev(t.sessionId, "chrome.runtime.getManifest().name");
        if (name !== manifest.name) throw new Error("service worker is not the extension under test");
        return t;
      },
      {
        tries: 3,
        waitMs: 1500,
        sleep,
        onFailure: (i, m) => console.error(`setup attempt ${i + 1}/3 failed: ${redact(m)}`),
      },
    );
  } catch (e) {
    const tail = b.stderrTail();
    report.setupFailure = { attempts: (e.attempts ?? [String(e.message)]).map(redact), chromeStderrTail: tail };
    save();
    console.error(`setup failed: ${redact(e.message)}\nchrome stderr tail:\n${tail}`);
    await b.quit();
    fs.rmSync(b.profile, { recursive: true, force: true });
    throw e;
  }
  await ev(sw.sessionId, fs.readFileSync(SW_BUNDLE, "utf8"));
  const extensionId = new URL(sw.target.url).host;
  const env = {
    chrome: b.version.product,
    userAgent: b.version.userAgent,
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    machine: {
      cpus: os.cpus().length,
      model: os.cpus()[0]?.model ?? null,
      memGiB: Math.round(os.totalmem() / 2 ** 30),
    },
    extensionId,
    debugPort: PORT,
    offline,
  };
  return { b, ev, sw, env, extensionId };
}

// ---- phases ------------------------------------------------------------------------------------------------------------------------
async function phaseIndexAndCancel(wanted) {
  const s = await setup(true);
  const { b, ev, sw } = s;
  report.env = s.env;
  try {
    await ev(sw.sessionId, "globalThis.__cbx.hold()");
    const { cdp } = b;
    if (wanted.has("index")) {
      const runs = Number(process.env.RUNS_FIXTURE ?? 20);
      const t = await ev(
        sw.sessionId,
        `globalThis.__cbx.timeIndex(${JSON.stringify({ identity: IDENTITY_FIXTURE, runs })})`,
      );
      report.phases.fixtureIndex = {
        fixture: "tools/chrome-e2e/kyFixture.mjs (4 source files, package extends, ./x.js imports, export * barrel)",
        runs,
        withPass: summary(t.withPass),
        withoutPass: summary(t.withoutPass),
        raw: { withPass: t.withPass, withoutPass: t.withoutPass },
      };
      save();
    }
    const tarball = process.env.KY_TARBALL;
    if (tarball && (wanted.has("index") || wanted.has("cancel") || wanted.has("lookup"))) {
      const gz = fs.readFileSync(tarball);
      const ing = await ev(
        sw.sessionId,
        `globalThis.__cbx.ingestTarball(${JSON.stringify({ gzB64: gz.toString("base64"), identity: { ...KY } })})`,
      );
      report.phases.kyIngest = {
        ...ing,
        tarballBytes: gz.length,
        tarballSha256: crypto.createHash("sha256").update(gz).digest("hex"),
      };
      save();
      // Memory: service worker and offscreen document, before and after the build, after a forced GC.
      const off = await attach(cdp, (t) => t.url === `chrome-extension://${s.extensionId}/offscreen.html`);
      const memBefore = { sw: await heapOf(cdp, sw.sessionId), offscreen: await heapOf(cdp, off.sessionId) };
      // The real commit, with the pass (what a user's build stores): coverage from the stored shards.
      const stored = await ev(
        sw.sessionId,
        `globalThis.__cbx.analyzeIngested(${JSON.stringify({ identity: { ...KY }, complete: true })})`,
      );
      await sleep(5000);
      const memAfter = { sw: await heapOf(cdp, sw.sessionId), offscreen: await heapOf(cdp, off.sessionId) };
      report.phases.kyStored = {
        reply: stored.reply,
        ms: stored.ms,
        entry: stored.entry,
        shardPaths: Object.keys(stored.shards).length,
      };
      report.phases.kyMemory = {
        before: memBefore,
        afterIdle5s: memAfter,
        note: "JSHeapUsedSize after HeapProfiler.collectGarbage; offscreen document and service worker targets (no github.com tab in this phase)",
      };
      const cov = {
        files: 0,
        occurrences: 0,
        served: 0,
        abstained: 0,
        external: 0,
        definitionOccurrences: 0,
        servedDefinitions: 0,
      };
      for (const [file, b64] of Object.entries(stored.shards)) {
        void file;
        const sh = decodeShard(new Uint8Array(Buffer.from(b64, "base64")));
        cov.files++;
        for (const o of sh.occurrences) {
          cov.occurrences++;
          if (o.kind === "external") cov.external++;
          else if (o.kind === "definition") cov.servedDefinitions++;
          else cov.abstained++;
        }
      }
      cov.served = cov.servedDefinitions;
      report.phases.kyCoverage = {
        ...cov,
        note: "decoded from the shards stored for the real commit; served = occurrences with an answer, abstained = abstain flag, external = external labels",
      };
      save();
      if (wanted.has("index")) {
        const runs = Number(process.env.RUNS_KY ?? 10);
        const t = await ev(
          sw.sessionId,
          `globalThis.__cbx.timeIngested(${JSON.stringify({ identity: { ...KY }, runs })})`,
        );
        report.phases.kyIndex = {
          runs,
          withPass: summary(t.withPass),
          withoutPass: summary(t.withoutPass),
          replies: t.replies,
          statuses: t.statuses,
          raw: { withPass: t.withPass, withoutPass: t.withoutPass },
        };
        save();
      }
      if (wanted.has("cancel")) {
        const offsets = (process.env.CANCEL_OFFSETS ?? "100,250,500,750,1000,1500").split(",").map(Number);
        const reps = Number(process.env.CANCEL_REPS ?? 3);
        const out = [];
        let n = 0;
        for (const afterMs of offsets) {
          for (let r = 0; r < reps; r++) {
            const sha = `${(0x5000 + n++).toString(16).padStart(8, "0")}${KY.sha.slice(8)}`;
            await ev(sw.sessionId, `globalThis.__cbx.startTs(${JSON.stringify({ identity: { ...KY, sha } })})`);
            const c = await ev(sw.sessionId, `globalThis.__cbx.cancelTs(${JSON.stringify({ afterMs })})`);
            const firstOf = (type) => c.tapSinceCancel.find((m) => m.type === type)?.dtMs ?? null;
            out.push({
              afterMs,
              outcome: c.outcome,
              ackMs: c.ackMs,
              clientMs: c.clientMs,
              jobVerdict: c.jobVerdict,
              finishedBeforeCancel: c.finishedBeforeCancel,
              forceReleasedByClient: c.forceReleasedByClient,
              firstOffscreenMessageAfterCancelMs: c.tapSinceCancel[0]?.dtMs ?? null,
              firstOffscreenMessageType: c.tapSinceCancel[0]?.type ?? null,
              resultMessageMs: firstOf("result"),
              cancelAckMessageMs: firstOf("cancel-ack"),
            });
            await sleep(1500);
          }
        }
        const acks = out.filter((x) => x.ackMs !== null && !x.finishedBeforeCancel).map((x) => x.ackMs);
        report.phases.cancel = {
          runs: out,
          ackMs: summary(acks),
          budgetMs: 250,
          note: "ackMs = SW clock from client.cancel to the cancel-ack message arriving; runs whose job had already finished are excluded from the summary",
        };
        save();
      }
      if (wanted.has("lookup")) await phaseLookup(s, stored);
    }
  } finally {
    await b.quit();
  }
}

/**
 * The fixture "github.com": a local HTTPS server (self-signed certificate, accepted only by this throwaway profile through
 * --ignore-certificate-errors) that Chrome reaches through a host-resolver MAP for github.com and api.github.com. The service worker therefore
 * talks to a real network server and no CDP debugger is attached to it, so a stopped worker is really cold (a CDP-fulfilled API would add
 * debugger round trips to a cold start). Answers: the page at the ky blob URL and the repository API for the pinned commit only.
 */
async function startFixtureServer(page, apiSpec, log) {
  const https = await import("node:https");
  const dir = process.env.TLS_DIR ?? "";
  const srv = https.createServer(
    { key: fs.readFileSync(path.join(dir, "tls.key")), cert: fs.readFileSync(path.join(dir, "tls.crt")) },
    async (req, res) => {
      const url = `https://${req.headers.host?.replace(/:\d+$/, "")}${req.url}`;
      if (url === page.url) {
        res.writeHead(200, Object.fromEntries(page.headers.map((h) => [h.name, h.value])));
        res.end(page.html);
        return;
      }
      const a = fixtureApiAnswer(req.method, url, apiSpec);
      log.push({ url, answered: a !== null });
      // API_DELAY_MS: a fixed per-answer delay standing in for the network latency of api.github.com (default 0, loopback).
      const delay = Number(process.env.API_DELAY_MS ?? 0);
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      res.writeHead(a?.status ?? 404, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
      });
      res.end(JSON.stringify(a?.body ?? { message: "not part of the fixture" }));
    },
  );
  await new Promise((r) => srv.listen(Number(process.env.TLS_PORT), "127.0.0.1", r));
  return srv;
}

async function phaseLookup(s, stored) {
  const { b, ev, sw } = s;
  const { cdp } = b;
  const sampleFiles = Object.keys(stored.shards).filter((p) => /^source\/.*\.ts$/.test(p) && !p.endsWith(".d.ts"));
  const probePath = sampleFiles.find((p) => p === "source/core/Ky.ts") ?? sampleFiles[0];
  const page = buildBlobPage({ ...KY, path: probePath, source: "// timing page\nexport {};\n" });
  // buildBlobPage's headers are [{name,value}]: keep them; only the transport changed.
  const apiSpec = { owner: KY.owner, repo: KY.repo, repoId: KY.repoId, shas: [KY.sha] };
  const api = [];
  const srv = await startFixtureServer(page, apiSpec, api);
  try {
    // The harness (debugger attached to the worker) is no longer needed: let the offscreen document go and detach.
    await ev(sw.sessionId, "globalThis.__cbx.release()").catch(() => {});
    await cdp.send("Target.detachFromTarget", { sessionId: sw.sessionId }).catch(() => {});
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: ps } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const contexts = [];
    cdp.onEvent = (m) => {
      if (m.method === "Runtime.executionContextCreated" && m.sessionId === ps) contexts.push(m.params.context);
      if (m.method === "ServiceWorker.workerVersionUpdated")
        for (const v of m.params.versions) versions.set(v.versionId, v);
    };
    const versions = new Map();
    await cdp.send("Runtime.enable", {}, ps);
    await cdp.send("ServiceWorker.enable", {}, ps);
    await cdp.send("Page.navigate", { url: page.url }, ps);
    let iso = null;
    for (let i = 0; i < 100 && iso === null; i++) {
      await sleep(200);
      iso =
        contexts
          .filter(
            (c) =>
              c.auxData?.type === "isolated" &&
              String(c.origin ?? "").startsWith(`chrome-extension://${s.extensionId}`),
          )
          .at(-1) ?? null;
    }
    if (iso === null) {
      report.phases.lookup = {
        status: "NOT_RUN",
        reason: "the extension's isolated world was not found on the fixture page",
      };
      return;
    }
    const expr = `(async () => { const t0 = performance.now(); const r = await chrome.runtime.sendMessage({ kind: "shard", href: location.href, observed: ${JSON.stringify(KY.sha)} }); const ms = performance.now() - t0; return { ms, ok: r && r.ok === true, status: r && r.status, reason: r && r.reason, bytes: r && typeof r.data === "string" ? r.data.length : 0 }; })()`;
    const lookup = async () => ev(ps, expr, { contextId: iso.id });
    const classify = (rs) => {
      const good = rs.filter((r) => r.ok && r.status === "partial" && r.bytes > 0);
      const other = {};
      for (const r of rs.filter((x) => !(x.ok && x.status === "partial" && x.bytes > 0))) {
        const k = `${r.ok}/${r.status ?? r.reason}`;
        other[k] = (other[k] ?? 0) + 1;
      }
      return { good, other };
    };
    const first = await lookup();
    const apiAfterFirst = api.length;
    const warmN = Number(process.env.WARM_N ?? 40);
    const warm = [];
    for (let i = 0; i < warmN; i++) {
      warm.push(await lookup());
      await sleep(60);
    }
    const wc = classify(warm);
    const apiAfterWarm = api.length;
    // Cold: stop the extension's service worker (ServiceWorker.stopWorker), confirm it is stopped, then one lookup.
    const workerOf = () =>
      [...versions.values()]
        .filter((v) => String(v.scriptURL).startsWith(`chrome-extension://${s.extensionId}/`))
        .at(-1);
    const coldN = Number(process.env.COLD_N ?? 15);
    const cold = [];
    const coldState = [];
    for (let i = 0; i < coldN; i++) {
      const v = workerOf();
      let stopped = false;
      if (v !== undefined) {
        await cdp
          .send("ServiceWorker.stopWorker", { versionId: v.versionId }, ps)
          .catch((e) => coldState.push(`stop error: ${e.message}`));
        for (let k = 0; k < 40 && !stopped; k++) {
          await sleep(100);
          stopped = workerOf()?.runningStatus === "stopped";
        }
      }
      await sleep(400);
      const r = await lookup();
      cold.push({ ...r, workerWasStopped: stopped });
    }
    const cc = classify(cold);
    report.phases.lookup = {
      path: probePath,
      kind: "worker round trip chrome.runtime.sendMessage({kind:'shard'}) from the content-script world (page and API on a local HTTPS server mapped to github.com); NOT click to paint",
      first,
      warm: {
        n: warm.length,
        served: wc.good.length,
        notServed: wc.other,
        ms: summary(wc.good.map((r) => r.ms)),
        shardBase64Chars: wc.good[0]?.bytes ?? null,
      },
      cold: {
        n: cold.length,
        workerStoppedBeforeLookup: cold.filter((r) => r.workerWasStopped).length,
        served: cc.good.length,
        notServed: cc.other,
        ms: summary(cc.good.map((r) => r.ms)),
        state: coldState.slice(0, 3),
      },
      raw: {
        warm: warm.map((r) => Math.round(r.ms * 100) / 100),
        cold: cold.map((r) => ({ ms: Math.round(r.ms * 100) / 100, stopped: r.workerWasStopped })),
      },
      apiRequests: {
        total: api.length,
        first: apiAfterFirst,
        duringWarm: apiAfterWarm - apiAfterFirst,
        duringCold: api.length - apiAfterWarm,
        note: "each lookup resolves the displayed commit through the (local) API unless the worker remembers it; real api.github.com latency would be added on top",
      },
    };
    save();
  } finally {
    srv.close();
  }
}

// ---- cancelLoad (CIB-26) ------------------------------------------------------------------------------------------------------------
const CL_SHA = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
const CL_MODES = {
  download: { owner: "cancel-load", repo: "cancel-dl", repoId: 99_000_261, files: 2000, target: "downloading" },
  extract: { owner: "cancel-load", repo: "cancel-ex", repoId: 99_000_262, files: null, target: "extracting" },
};
const TERMINAL = ["complete", "partial", "cancelled", "failed"];

/** The TLS material directory: `{ dir, created }`; `created` is true only for a throwaway directory this call made (the caller removes it). */
function tlsDirFor() {
  if (process.env.TLS_DIR) return { dir: process.env.TLS_DIR, created: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-cancelload-tls-"));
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
  return { dir, created: true };
}

/** The fixture "github.com", "api.github.com" and "codeload.github.com" in one local HTTPS server (see startFixtureServer). */
async function startCancelServer(tarballs, tlsDir, served) {
  const https = await import("node:https");
  const pages = new Map();
  const specs = [];
  for (const [mode, m] of Object.entries(CL_MODES)) {
    const page = buildBlobPage({ owner: m.owner, repo: m.repo, sha: CL_SHA, path: "src/x.ts", source: "export {};\n" });
    pages.set(page.url, page);
    specs.push({ mode, spec: { owner: m.owner, repo: m.repo, repoId: m.repoId, shas: [CL_SHA] } });
  }
  const srv = https.createServer(
    { key: fs.readFileSync(path.join(tlsDir, "tls.key")), cert: fs.readFileSync(path.join(tlsDir, "tls.crt")) },
    (req, res) => {
      const host = req.headers.host?.replace(/:\d+$/, "");
      const url = `https://${host}${req.url}`;
      const page = pages.get(url);
      if (page) {
        res.writeHead(200, Object.fromEntries(page.headers.map((h) => [h.name, h.value])));
        res.end(page.html);
        return;
      }
      if (host === "codeload.github.com") {
        const mode = Object.keys(CL_MODES).find(
          (k) => req.url === `/${CL_MODES[k].owner}/${CL_MODES[k].repo}/tar.gz/${CL_SHA}`,
        );
        if (mode === undefined) {
          res.writeHead(404).end();
          return;
        }
        const gz = tarballs[mode];
        served[mode] = (served[mode] ?? 0) + 1;
        res.writeHead(200, { "content-type": "application/x-gzip", "content-length": gz.length });
        if (mode === "extract") {
          res.end(gz); // the whole body at once: the time is spent extracting
          return;
        }
        // download: the body trickles in (1 KiB every 40 ms) and never completes inside any offset; only the cancel ends it.
        let at = 0;
        const tick = setInterval(() => {
          if (res.destroyed || at >= gz.length) return clearInterval(tick);
          res.write(gz.subarray(at, at + 1024));
          at += 1024;
        }, 40);
        res.on("close", () => clearInterval(tick));
        return;
      }
      for (const { spec } of specs) {
        const a = fixtureApiAnswer(req.method, url, spec);
        if (a !== null) {
          res.writeHead(a.status, {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*",
          });
          res.end(JSON.stringify(a.body));
          return;
        }
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    },
  );
  await new Promise((r) => srv.listen(Number(process.env.TLS_PORT), "127.0.0.1", r));
  return srv;
}

/** One rep in the extension's content-script world (production messages only). The cancel waits for the worker's `cbx-fire`. */
const cancelRepExpr = (href) => `(async () => {
  const now = () => performance.timeOrigin + performance.now();
  const send = (m) => chrome.runtime.sendMessage(m);
  let fire = null;
  const fired = new Promise((r) => { fire = r; });
  let jobId = null;
  // On the worker's fire message: FIRST ask the production status handler for the job phase (answered back to the worker, which stamps it
  // into its fire record), THEN let the cancel go; both messages leave in this order, so the status is the phase the cancel meets.
  const onMsg = (m, _sender, reply) => {
    if (!m || m.kind !== "cbx-fire") return undefined;
    const rxAt = now();
    const ask = jobId === null ? Promise.resolve({ phase: null }) : send({ kind: "indexStatus", jobId }).then((st) => ({ phase: (st && st.phase) || null }), () => ({ phase: null }));
    fire({ rxAt, dueAt: m.dueAt, firedAt: m.firedAt });
    ask.then(reply);
    return true;
  };
  chrome.runtime.onMessage.addListener(onMsg);
  try {
    const startedAt = now();
    const start = await send({ kind: "index", href: ${JSON.stringify(href)}, observed: ${JSON.stringify(CL_SHA)} });
    if (!(start && start.ok === true && start.jobId)) return { startReply: JSON.stringify(start).slice(0, 200), startedAt };
    jobId = start.jobId;
    let cancel = null;
    const cancelled = fired.then(async (f) => {
      const reply = await send({ kind: "indexCancel", jobId });
      cancel = { ...f, ackAt: now(), reply: JSON.stringify(reply).slice(0, 200), outcome: reply && reply.outcome, ok: !!(reply && reply.ok === true) };
    });
    const transitions = [];
    let last = null;
    let final = null;
    const deadline = now() + 60000;
    while (now() < deadline) {
      const st = await send({ kind: "indexStatus", jobId });
      const ph = st && st.phase;
      if (ph !== last) { transitions.push({ phase: ph ?? "no-status", at: now() }); last = ph; }
      if (!ph || ${JSON.stringify(TERMINAL)}.includes(ph)) { final = { phase: ph ?? "no-status", at: now() }; break; }
      await new Promise((r) => setTimeout(r, 25));
    }
    await Promise.race([cancelled, new Promise((r) => setTimeout(r, 5000))]);
    return { startReply: "started", startedAt, jobId, transitions, final, cancel };
  } finally {
    chrome.runtime.onMessage.removeListener(onMsg);
  }
})()`;

async function openFixturePage(s, url) {
  const { cdp } = s.b;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId: ps } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const contexts = [];
  cdp.onEvent = (m) => {
    if (m.method === "Runtime.executionContextCreated" && m.sessionId === ps) contexts.push(m.params.context);
  };
  await cdp.send("Runtime.enable", {}, ps);
  await cdp.send("Page.navigate", { url }, ps);
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    const iso = contexts
      .filter(
        (c) =>
          c.auxData?.type === "isolated" && String(c.origin ?? "").startsWith(`chrome-extension://${s.extensionId}`),
      )
      .at(-1);
    if (iso) return { ps, iso, targetId };
  }
  throw new Error("the extension's isolated world was not found on the fixture page");
}

async function phaseCancelLoad({ beforeYield }) {
  let incompleteExit = 0;
  for (const k of ["TLS_PORT"])
    if (RESERVED_PORTS.includes(Number(need(k)))) throw new Error(`${k} reserved for another session`);
  // Before the fixture server binds TLS_PORT or Chrome binds PORT: an occupied port is a setup error with a clear message.
  await assertPortsFree({ PORT, TLS_PORT: Number(need("TLS_PORT")) });
  const offsets = {
    download: parseOffsets(process.env.CANCEL_DOWNLOAD_OFFSETS, DEFAULT_OFFSETS.download),
    extract: parseOffsets(process.env.CANCEL_EXTRACT_OFFSETS, DEFAULT_OFFSETS.extract),
  };
  const reps = Number(process.env.CANCEL_REPS ?? 3);
  const paceMs = Number(process.env.CANCEL_PACE_MS ?? 6000);
  const files = Number(process.env.CANCEL_FILES ?? 20_000);
  const fileBytes = Number(process.env.CANCEL_FILE_BYTES ?? 1024);
  const schedule = offsetSchedule({ offsets, reps });
  // The worker's call budget (55 per hour, 12 per minute per tab): refuse a plan that would run into it rather than measure a refusal.
  if (schedule.length + 1 > 50)
    throw new Error(`plan of ${schedule.length} runs exceeds the worker's hourly call budget`);
  const tarballs = {
    download: manyFilesTarball({
      root: `${CL_MODES.download.repo}-${CL_SHA}`,
      count: CL_MODES.download.files,
      bytesPerFile: fileBytes,
    }),
    extract: manyFilesTarball({ root: `${CL_MODES.extract.repo}-${CL_SHA}`, count: files, bytesPerFile: fileBytes }),
  };
  const served = {};
  const tls = tlsDirFor();
  let srv = null;
  let s = null;
  try {
    srv = await startCancelServer(tarballs, tls.dir, served);
    s = await setup(true);
  } catch (e) {
    srv?.close();
    if (tls.created) fs.rmSync(tls.dir, { recursive: true, force: true });
    throw e;
  }
  const { b, ev, sw } = s;
  const startedAt = new Date().toISOString();
  const params = {
    offsets,
    reps,
    paceMs,
    files,
    fileBytes,
    tarballBytes: { download: tarballs.download.length, extract: tarballs.extract.length },
    extractTarballSha256: crypto.createHash("sha256").update(tarballs.extract).digest("hex"),
    offsetReference: "ms after the service worker timer was armed (the job starts a few ms later: see armToStartMs)",
  };
  const build = { ...report.build, label: beforeYield ? "before-yield (operator-declared)" : "as-built" };
  const runs = [];
  const write = (finishedAt) => {
    const r = buildReport({ build, params, runs, planned: schedule.length, env: s.env, startedAt, finishedAt });
    fs.writeFileSync(path.join(OUT_DIR, "cancel-load.json"), `${JSON.stringify(r, null, 1)}\n`);
    return r;
  };
  try {
    await ev(sw.sessionId, "globalThis.__cbx.watchOffscreen()");
    await ev(sw.sessionId, "globalThis.__cbx.watchPhases()");
    await ev(sw.sessionId, "globalThis.__cbx.watchAborts()");
    let page = null;
    let pageMode = null;
    let prev = null;
    const runOne = async (item) => {
      const m = CL_MODES[item.phase];
      if (pageMode !== item.phase) {
        if (page) await b.cdp.send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
        const href = `https://github.com/${m.owner}/${m.repo}/blob/${CL_SHA}/src/x.ts`;
        page = { ...(await openFixturePage(s, href)), href };
        pageMode = item.phase;
        await sleep(2000); // page settled
      }
      const createsBefore = await ev(sw.sessionId, "globalThis.__cbx.offscreenCreates()");
      await ev(sw.sessionId, "globalThis.__cbx.takeFires()");
      const armed = await ev(sw.sessionId, `globalThis.__cbx.armFire(${JSON.stringify({ afterMs: item.afterMs })})`);
      const rec = await ev(page.ps, cancelRepExpr(page.href), { contextId: page.iso.id });
      const fires = await ev(sw.sessionId, "globalThis.__cbx.takeFires()");
      const createsAfter = await ev(sw.sessionId, "globalThis.__cbx.offscreenCreates()");
      const contexts = await ev(sw.sessionId, "globalThis.__cbx.contexts()");
      return {
        armed,
        rec,
        fire: fires.at(-1) ?? null,
        createCalls: createsAfter - createsBefore,
        contexts,
      };
    };
    const toRun = (item, x) => {
      const c = x.rec.cancel ?? null;
      const tr = x.rec.transitions ?? [];
      const firedAt = x.fire?.firedAt ?? c?.firedAt ?? null;
      const seen = tr.filter((t) => firedAt !== null && t.at <= firedAt).at(-1)?.phase ?? null;
      const phase = phaseFields({
        polled: seen,
        atDue: x.fire?.phaseAtDue ?? null,
        atFire: x.fire?.phaseAtFire ?? null,
        roundtrip: x.fire?.roundtripPhase ?? null,
        source: x.fire?.phaseSource,
      });
      const lat = latenciesOf({ dueAt: x.armed.dueAt, firedAt, rxAt: c?.rxAt, ackAt: c?.ackAt });
      const split = splitOf({ firedAt, abortAts: x.fire?.abortAts ?? null, ackAt: c?.ackAt });
      return {
        ...item,
        jobId: x.rec.jobId ?? null,
        startReply: x.rec.startReply,
        armToStartMs: Math.round((x.rec.startedAt - x.armed.armedAt) * 100) / 100,
        ...phase,
        workerFire:
          x.fire === null
            ? null
            : {
                firedAtEpochMs: x.fire.firedAt,
                firedPerfMs: x.fire.firedPerfMs,
                offscreenCreatesAtFire: x.fire.offscreenCreatesAtFire,
                markCounts: x.fire.markCounts,
                marks: x.fire.marks,
              },
        cancelDelivered: c?.ok === true,
        ackOutcome: c?.outcome ?? null,
        finishedBeforeCancel:
          c?.outcome === "not-running" ||
          (tr.some((t) => TERMINAL.includes(t.phase) && c !== null && t.at <= c.rxAt) &&
            x.rec.final?.phase !== "cancelled"),
        endedPhase: x.rec.final?.phase ?? null,
        slotFree: null, // set from the NEXT run's start; the last run's by withFinalSlot below
        offscreenCreateCalls: x.createCalls,
        offscreenContexts: x.contexts,
        servedTarballRequests: { ...served },
        ...lat,
        split,
        stampErrors: x.fire?.stampErrors ?? null,
        schedulerProbe: x.fire?.schedulerProbe ?? null,
        transitions: tr.map((t) => ({ phase: t.phase, atMs: Math.round(t.at - x.armed.armedAt) })),
      };
    };
    for (const item of schedule) {
      const x = await runOne(item);
      if (prev) prev.slotFree = x.rec.startReply === "started";
      const run = toRun(item, x);
      runs.push(run);
      prev = run;
      write(null);
      console.log(
        `cancelLoad ${item.phase} +${item.afterMs}ms rep ${item.rep}: ack ${run.dueToAckMs} ms, phase due ${run.phaseAtDue}, at fire ${run.phaseAtFire} (polled ${run.phaseAtFirePolled}${run.phaseDisagrees ? ", DISAGREES" : ""}), ended ${run.endedPhase}`,
      );
      await sleep(paceMs);
    }
    if (prev) {
      // The slot of the last run is proven free by one more start that is not `busy`, cancelled at once and not recorded as a run. A probe
      // that throws or is refused is `false`, never left null (null would read as an unproven slot).
      const last = schedule.at(-1);
      let reply = null;
      try {
        reply = (await runOne({ ...last, afterMs: 300 })).rec.startReply;
      } catch (e) {
        console.error(`final slot probe failed: ${redact(e.message)}`);
      }
      runs.splice(0, runs.length, ...withFinalSlot(runs, reply));
    }
    const finalReport = write(new Date().toISOString());
    const problems = reportProblems(finalReport);
    if (problems.length) throw new Error(`cancelLoad report is malformed: ${problems.join("; ")}`);
    report.phases.cancelLoad = {
      outcome: finalReport.outcome,
      invariants: finalReport.invariants,
      file: path.join(OUT_DIR, "cancel-load.json"),
      measured: runs.filter((r) => judgeRun(r).measured).length,
      served,
    };
    save();
    incompleteExit = exitCodeFor(finalReport);
    if (incompleteExit !== 0)
      console.error(
        `cancelLoad incomplete, unmeasurable offsets: ${JSON.stringify(finalReport.unmeasurableOffsets)}; exit ${incompleteExit}`,
      );
  } finally {
    srv.close();
    await b.quit();
    // Only what this phase created: its own mkdtemp profile and, when TLS_DIR was unset, its own throwaway certificate directory.
    fs.rmSync(b.profile, { recursive: true, force: true });
    if (tls.created) fs.rmSync(tls.dir, { recursive: true, force: true });
  }
  return incompleteExit;
}

/**
 * ONE live run on real github.com (see the header). Production path only: the content script's world sends the same `index` message the UI
 * sends, the worker downloads the pinned tarball from codeload.github.com, and status is polled the way the UI polls it.
 */
async function phaseLive() {
  const s = await setup(false);
  const { b, ev, sw } = s;
  const { cdp } = b;
  report.env = { ...s.env, live: true };
  try {
    const gz = fs.readFileSync(need("KY_TARBALL"));
    await ev(
      sw.sessionId,
      `globalThis.__cbx.ingestTarball(${JSON.stringify({ gzB64: gz.toString("base64"), identity: { ...KY } })})`,
    );
    const href = `https://github.com/${KY.owner}/${KY.repo}/blob/${KY.sha}/source/errors/HTTPError.ts`;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: ps } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const contexts = [];
    cdp.onEvent = (m) => {
      if (m.method === "Runtime.executionContextCreated" && m.sessionId === ps) contexts.push(m.params.context);
    };
    await cdp.send("Runtime.enable", {}, ps);
    await cdp.send("Page.enable", {}, ps);
    await cdp.send("Page.navigate", { url: href }, ps);
    let iso = null;
    for (let i = 0; i < 150 && iso === null; i++) {
      await sleep(200);
      iso =
        contexts
          .filter(
            (c) =>
              c.auxData?.type === "isolated" &&
              String(c.origin ?? "").startsWith(`chrome-extension://${s.extensionId}`),
          )
          .at(-1) ?? null;
    }
    if (iso === null) {
      report.phases.live = { status: "NOT_RUN", reason: "extension isolated world not found on the live page" };
      return;
    }
    await sleep(4000); // page settled
    const off = () =>
      attach(cdp, (t) => t.url === `chrome-extension://${s.extensionId}/offscreen.html`, 2).catch(() => null);
    const heapAll = async () => {
      const o = await off();
      return {
        page: await heapOf(cdp, ps),
        sw: await heapOf(cdp, sw.sessionId),
        offscreen: o === null ? null : await heapOf(cdp, o.sessionId),
      };
    };
    const before = await heapAll();
    const run = await ev(
      ps,
      `(async () => {
        const t0 = performance.now();
        const start = await chrome.runtime.sendMessage({ kind: "index", href: location.href, observed: ${JSON.stringify(KY.sha)} });
        const tStart = performance.now() - t0;
        const jobId = start && start.jobId;
        const phases = [];
        let last = null;
        let final = null;
        for (let i = 0; i < 1200; i++) {
          const st = await chrome.runtime.sendMessage({ kind: "indexStatus", jobId });
          const ph = st && (st.status && st.status.phase ? st.status.phase : st.phase);
          const now = performance.now() - t0;
          if (ph !== last) { phases.push({ phase: ph, atMs: Math.round(now) }); last = ph; }
          if (ph === "complete" || ph === "partial" || ph === "cancelled" || ph === "failed") { final = { phase: ph, atMs: now, raw: JSON.stringify(st).slice(0, 300) }; break; }
          if (!ph) { final = { phase: "no-status", atMs: now, raw: JSON.stringify(st).slice(0, 300) }; break; }
          await new Promise((r) => setTimeout(r, 50));
        }
        return { startReply: JSON.stringify(start).slice(0, 300), startReplyMs: tStart, phases, final };
      })()`,
      { contextId: iso.id },
    );
    report.phases.live = { href, ...run };
    await sleep(6000); // idle window: the offscreen document is released after the job
    const after = await heapAll();
    report.phases.liveMemory = {
      before,
      afterIdle6s: after,
      note: "Runtime.getHeapUsage after HeapProfiler.collectGarbage; page = the github.com tab (page world + the extension's content-script world)",
    };
    const stored = await ev(sw.sessionId, `globalThis.__cbx.readEntry(${JSON.stringify({ sha: KY.sha })})`);
    const cov = { files: 0, occurrences: 0, served: 0, abstained: 0, external: 0 };
    for (const b64 of Object.values(stored.shards)) {
      const sh = decodeShard(new Uint8Array(Buffer.from(b64, "base64")));
      cov.files++;
      for (const o of sh.occurrences) {
        cov.occurrences++;
        if (o.kind === "external") cov.external++;
        else if (o.kind === "definition") cov.served++;
        else cov.abstained++;
      }
    }
    report.phases.liveCoverage = { entry: stored.entry ?? null, entries: stored.entries, ...cov };
    // Three lookups on the live page after the index (partial shard from the real store).
    const lk = [];
    for (let i = 0; i < 3; i++)
      lk.push(
        await ev(
          ps,
          `(async () => { const t0 = performance.now(); const r = await chrome.runtime.sendMessage({ kind: "shard", href: location.href, observed: ${JSON.stringify(KY.sha)} }); return { ms: performance.now() - t0, ok: r && r.ok === true, status: r && r.status, reason: r && r.reason, bytes: r && typeof r.data === "string" ? r.data.length : 0 }; })()`,
          { contextId: iso.id },
        ),
      );
    report.phases.liveLookup = { note: "real api.github.com for the commit resolution; informational, n=3", runs: lk };
    save();
  } finally {
    await b.quit();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const beforeYield = args.includes("--before-yield");
  const named = args.filter((a) => !a.startsWith("--"));
  const unknownFlags = args.filter((a) => a.startsWith("--") && a !== "--before-yield");
  if (unknownFlags.length) throw new Error(`unknown option ${unknownFlags.join(" ")}`);
  const phases = new Set(named.length ? named : ["index", "cancel", "lookup"]);
  const hashes = treeSha(EXT_DIR);
  report.build = {
    extensionTreeSha256: hashes.treeSha256,
    fileCount: hashes.files,
    background: hashes.lines.find((l) => l.endsWith("  background.js"))?.split(" ")[0],
    lazy: hashes.lines.find((l) => l.endsWith("  lazy.js"))?.split(" ")[0],
  };
  report.requested = [...phases];
  if (phases.has("live") && phases.size > 1) throw new Error("run the live phase alone");
  if (phases.has("cancelLoad") && phases.size > 1) throw new Error("run the cancelLoad phase alone");
  if (phases.has("cancelLoad")) {
    const code = await phaseCancelLoad({ beforeYield });
    report.finishedAt = new Date().toISOString();
    save();
    console.log(JSON.stringify(report.phases.cancelLoad));
    process.exitCode = code;
    return;
  }
  if (phases.has("live")) {
    await phaseLive();
    report.finishedAt = new Date().toISOString();
    save();
    return;
  }
  if (phases.has("index") || phases.has("cancel") || phases.has("lookup")) await phaseIndexAndCancel(phases);
  report.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ phases: Object.keys(report.phases), out: path.join(OUT_DIR, "raw.json") }));
}

await main();
