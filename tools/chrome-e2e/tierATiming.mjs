// Browser timing of the ADR-0016 Tier A eligibility pass and of partial serving (condition 6.2.3, CIB-143). A small dedicated driver, NOT part of
// the hosted verification (run.mjs): one real Chrome for Testing at a time, the BUILT extension loaded unpacked, a throwaway profile, and
// the harness bundle (swHarness.ts) evaluated in the real service worker. Evidence, informational: numbers on one machine, never an assertion.
//
//   MODE=offline  (default) no network: the resolver rule fails every name except 127.0.0.1. Phases:
//       index    ky-like fixture and the pinned ky@3541888 tarball (fetched by the operator, KY_TARBALL) with and without the per-hop pass
//       cancel   TypeScript cancel-ack latency during indexing of the ky files, several cancel offsets
//       lookup   shard lookup round trip from the extension's isolated world on a github.com fixture page (the worker answers its API
//                through CDP Fetch.fulfillRequest), warm and after the service worker was stopped
//   MODE=live    one real github.com page of sindresorhus/ky@3541888, production `index` message, real download: index time, tier A count,
//                JS heap before / after. At most ONE run per invocation (the unauthenticated GitHub API is 60 requests per hour, shared).
//
// env: CHROME_BIN EXT_DIR SW_BUNDLE OUT_DIR PORT (a free port, never 9333/9339/9340) KY_TARBALL (path of the pinned tarball) RUNS_FIXTURE RUNS_KY API_DELAY_MS (ms added to every fixture API answer, default 0) TLS_DIR TLS_PORT WARM_N COLD_N
// Usage: node tools/chrome-e2e/tierATiming.mjs [phase ...]   (phases: index cancel lookup live)

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "./cdp.mjs";
import { buildBlobPage, fixtureApiAnswer } from "./ghLib.mjs";
import { decodeShard } from "./lib.mjs";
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
if ([9333, 9339, 9340].includes(PORT)) throw new Error("port reserved for another session");
fs.mkdirSync(OUT_DIR, { recursive: true });

export const KY = {
  owner: "sindresorhus",
  repo: "ky",
  sha: "3541888878c4d303a8bc2ad61815f4e048f55a5d",
  repoId: 311385786, // only used for the offline API answers; the live run asks the real API
};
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
          `--host-resolver-rules=MAP api.github.com 127.0.0.1:${process.env.TLS_PORT}, MAP github.com 127.0.0.1:${process.env.TLS_PORT}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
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
  const child = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "ignore"] });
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
    async quit() {
      try {
        await cdp.send("Browser.close");
      } catch {
        // already gone
      }
      cdp.close();
      await sleep(500);
      if (!exited) child.kill("SIGTERM");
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
  const sw = await attach(
    b.cdp,
    (t) => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url),
  );
  await b.cdp.send("Runtime.enable", {}, sw.sessionId);
  const name = await ev(sw.sessionId, "chrome.runtime.getManifest().name");
  if (name !== manifest.name) throw new Error("service worker is not the extension under test");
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
  const phases = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ["index", "cancel", "lookup"]);
  const hashes = treeSha(EXT_DIR);
  report.build = {
    extensionTreeSha256: hashes.treeSha256,
    fileCount: hashes.files,
    background: hashes.lines.find((l) => l.endsWith("  background.js"))?.split(" ")[0],
    lazy: hashes.lines.find((l) => l.endsWith("  lazy.js"))?.split(" ")[0],
  };
  report.requested = [...phases];
  if (phases.has("live") && phases.size > 1) throw new Error("run the live phase alone");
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
