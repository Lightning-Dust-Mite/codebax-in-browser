// CIB-42 real-browser phase-boundary runner. ONE Chrome for Testing launch (disposable profile), the BUILT product extension loaded
// unpacked, a local TLS fixture that answers as github.com / api.github.com / codeload.github.com (host-resolver map; nothing leaves
// the machine). For each (kind, boundary, repeat) it starts an index job, polls its status, and fires the action when the job is
// OBSERVED in the wanted phase (downloading, extracting, indexing), through phaseBoundary.mjs, which binds the action to the bracket of
// real status reads around it. Kinds: cancel (indexCancel message), sw-terminate (CDP ServiceWorker.stopWorker on the extension's
// worker), offscreen-close (CDP Target.closeTarget on the analyzer's offscreen document). Only processes this run started are touched.
//
// usage: node phaseBoundaryRun.mjs --out <fresh result.json> [--probe] [--reps N] [--kinds a,b] [--boundaries x,y] [--hold-download-ms MS]
//        [--poll-ms MS] [--max-retries N] [--headed]
//        --probe records the phase timeline of one undisturbed job per boundary index (no action): it measures how long each phase lasts
//        so a reader can see whether a boundary is reachable at the polling resolution. It is not evidence for any acceptance.
// env:   CHROME_BIN (Chrome for Testing), EXT_DIR (built apps/extension/.output/chrome-mv3; default: this checkout's).
// The result is written with the exclusive flag `wx` (an existing file is never overwritten). A PASS in the result describes the RECORDS of
// this one run only: it is not the 100-cycle growth acceptance, not the 30 s release acceptance and not Decision N evidence.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import { pickIsolatedContext } from "./ghLib.mjs";
import { runBoundaryCase, summariseBoundaryActions, summariseBoundaryCancel } from "./phaseBoundary.mjs";
import {
  bulkFiles,
  cancelReply,
  cdpReply,
  classifyAttempt,
  describeCoverage,
  expectKillAfter,
  parseArgs,
  RUN_SCHEMA,
  runCompleteness,
} from "./phaseBoundaryRunLib.mjs";
import {
  answerFixtureRequest,
  blobHref,
  buildChromeArgs,
  FORBIDDEN_PORTS,
  OFFSCREEN_RE,
  parsePidRows,
  sessionIdentities,
  treeOf,
} from "./productPathLib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const args = parseArgs(process.argv.slice(2));
const need = (k, v) => {
  if (v === undefined || v === null || v === "") throw new Error(`missing ${k}`);
  return v;
};
const CHROME_BIN = need("CHROME_BIN", process.env.CHROME_BIN);
const EXT_DIR = path.resolve(process.env.EXT_DIR ?? path.join(repoRoot, "apps", "extension", ".output", "chrome-mv3"));
const OUT = path.resolve(args.out);
if (fs.existsSync(OUT)) throw new Error(`${OUT} already exists: results are never overwritten`);
if (!fs.existsSync(path.join(EXT_DIR, "manifest.json")))
  throw new Error(`${EXT_DIR}/manifest.json is missing: build the extension first`);

const t0 = performance.now();
const now = () => performance.now() - t0;
const log = (m) => console.log(`[${(now() / 1000).toFixed(1)}s] ${m}`);
const cases = [];
const discarded = [];
const totalSlots = args.kinds.length * args.boundaries.length * args.reps * (args.maxRetries + 1) * 2 + 8;
// The bulk files are built lazily (a getter, once per navigation), so unused navigation slots cost nothing.
const identities = sessionIdentities(totalSlots).map((id) => {
  let files = null;
  return {
    ...id,
    get files() {
      files ??= { ...id.files, ...bulkFiles(id.nav, args.bulkMb) };
      return files;
    },
  };
});
let nextNav = 0;
const takeIdentity = () => identities[nextNav++];

// ---- fixture site (TLS, self-signed). The tarball answer can be HELD so the job stays in `downloading` long enough to be observed ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-phase-boundary-"));
log(`scratch dir (kept for audit): ${tmp}`);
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
const ledger = { api: 0, tarball: 0, page: 0, unknown: 0 };
// Per commit, in request order: when the fixture server received each tarball request and when that response ended or the connection closed (same clock). A restart re-requests the same commit, so one commit can have several windows.
const tarballWindows = new Map();
const server = https.createServer(
  { key: fs.readFileSync(path.join(tmp, "k.pem")), cert: fs.readFileSync(path.join(tmp, "c.pem")) },
  (req, res) => {
    const a = answerFixtureRequest(
      { method: req.method ?? "GET", host: req.headers.host, url: req.url ?? "/" },
      identities,
    );
    if (a.kind in ledger) ledger[a.kind] += 1;
    else ledger.unknown += 1;
    let endMark = null;
    if (a.kind === "tarball") {
      const sha = /\/tar\.gz\/([0-9a-f]{40})/.exec(req.url ?? "")?.[1];
      if (sha !== undefined) {
        const w = { fromMs: now(), toMs: null, endedMs: null };
        endMark = () => {
          w.endedMs = now();
        };
        tarballWindows.set(sha, [...(tarballWindows.get(sha) ?? []), w]);
        res.on("close", () => {
          // The client cannot hold the whole body before the server has ended the response, so the download phase lasts at least until
          // then: the earlier of that and the close (an aborted request has no end, only the close).
          const c = now();
          w.toMs = w.endedMs === null ? c : Math.min(c, w.endedMs);
        });
      }
    }
    const send = () => {
      res.writeHead(a.status, Object.fromEntries(a.headers.map((h) => [h.name, h.value])));
      res.end(a.body);
      endMark?.();
    };
    if (a.kind === "tarball" && args.holdDownloadMs > 0) setTimeout(send, args.holdDownloadMs);
    else send();
  },
);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const serverPort = server.address().port;
if (FORBIDDEN_PORTS.includes(serverPort)) throw new Error(`fixture server got forbidden port ${serverPort}`);

// ---- the browser ----
const profile = path.join(tmp, "profile");
const chrome = spawn(CHROME_BIN, buildChromeArgs({ headed: args.headed, profile, extDir: EXT_DIR, serverPort }), {
  stdio: ["ignore", "ignore", "ignore"],
});
let chromeExited = false;
chrome.on("exit", () => {
  chromeExited = true;
});
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const stopChrome = async () => {
  const rows = parsePidRows(spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout);
  const mine = treeOf(chrome.pid, rows); // our own browser tree only
  for (const p of mine) {
    try {
      process.kill(p, "SIGTERM");
    } catch {}
  }
  for (let i = 0; i < 50 && mine.some((p) => alive(p)); i += 1) await sleepMs(100);
  for (const p of mine.filter((p) => alive(p))) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
  server.close();
};
let stopRequested = null;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, () => (stopRequested = `interrupted by ${sig}`));
const waitFor = async (what, fn, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepMs(100);
  }
};

let exitCode = 0;
let body = null;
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
  const cdp = await Cdp.connect(wsUrl);
  const version = await cdp.send("Browser.getVersion");
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  const page = { sessionId: null, contexts: [], versions: new Map() };
  // Offscreen documents seen created (target discovery, one clock). The analysis creates it AFTER the job status is set to `indexing`
  // (apps/extension/src/sw/indexJobs.ts: control.set(indexing) then deps.analyze), so a document created during a job proves the job is
  // in `indexing` from that moment until it ends.
  const offscreenCreated = [];
  const offscreenSeen = new Set();
  cdp.onEvent = (msg) => {
    if (
      (msg.method === "Target.targetCreated" || msg.method === "Target.targetInfoChanged") &&
      OFFSCREEN_RE.test(String(msg.params?.targetInfo?.url ?? "")) &&
      !offscreenSeen.has(msg.params.targetInfo.targetId)
    ) {
      offscreenSeen.add(msg.params.targetInfo.targetId);
      offscreenCreated.push(now());
    }
    if (msg.method === "Runtime.executionContextCreated" && msg.sessionId === page.sessionId)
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
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.text}`);
    return r.result.value;
  };
  const isolatedId = () =>
    pickIsolatedContext(page.contexts, { extensionId: "", extensionName: manifest.name })?.id ?? null;
  const send = async (message) => {
    const ctx = await waitFor("the extension's isolated world", isolatedId, 20_000);
    return evalPage(`chrome.runtime.sendMessage(${JSON.stringify(message)})`, { contextId: ctx, awaitPromise: true });
  };
  const workerVersion = () =>
    [...page.versions.values()].filter((v) => String(v.scriptURL).startsWith("chrome-extension://")).at(-1);
  const navigate = async (id) => {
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
    await waitFor("the extension's isolated world", isolatedId, 20_000);
  };
  // The product's per-worker hourly call budget (callBudget.ts, 55 calls) would refuse later jobs of one run, so the worker is stopped
  // between jobs well before it runs out (the same reason productPathRun's recycleWorker exists). The stop is recorded, never hidden.
  // About 4 API calls per job against a per-tab budget of 12 and a per-minute window of 24 (callBudget.ts): two jobs per worker lifetime.
  const JOBS_PER_WORKER = 2;
  let jobsOnWorker = 0;
  const recycles = [];
  const recycleWorker = async (why) => {
    const v = workerVersion();
    if (v !== undefined) {
      await cdp
        .send("ServiceWorker.stopWorker", { versionId: v.versionId }, page.sessionId)
        .catch((e) => recycles.push({ why, error: String(e) }));
      await waitFor("the worker to stop", () => workerVersion()?.runningStatus === "stopped", 10_000).catch((e) =>
        recycles.push({ why, error: String(e) }),
      );
    }
    jobsOnWorker = 0;
    recycles.push({ why, tMs: Math.round(now()) });
  };
  const startJob = async (id) => {
    if (jobsOnWorker >= JOBS_PER_WORKER) await recycleWorker("call budget");
    jobsOnWorker += 1;
    await navigate(id);
    const r = await send({ kind: "index", href: blobHref(id), observed: id.sha });
    if (r?.ok === true && r.status === "started" && typeof r.jobId === "string") return r.jobId;
    throw new Error(`index request not started: ${JSON.stringify(r)}`);
  };
  let lastReply = null;
  const statusOf = async (jobId) => {
    const r = await send({ kind: "indexStatus", jobId }).catch(() => null);
    lastReply = r;
    if (r?.ok === true && r.status === "job" && r.jobId === jobId) return r.phase;
    if (r?.ok === true && r.status === "unknown") return "unknown";
    return null;
  };
  /** Follows a job to a terminal status or unknown; records the phases seen (for the probe and for the recovery check). */
  const follow = async (jobId, timeoutMs = 120_000) => {
    const seen = [];
    const end = now() + timeoutMs;
    while (now() < end) {
      const t = now();
      const p = await statusOf(jobId);
      if (p !== null && seen.at(-1)?.phase !== p) seen.push({ phase: p, tMs: Math.round(t) });
      if (p === "complete" || p === "partial" || p === "failed" || p === "cancelled" || p === "unknown")
        return { terminal: p, seen, reply: lastReply };
      await sleepMs(args.pollMs);
    }
    return { terminal: null, seen };
  };
  const offscreenTarget = async () =>
    (await cdp.send("Target.getTargets")).targetInfos.find((t) => OFFSCREEN_RE.test(String(t.url)));
  const waitIdle = async (ms = 15_000) => {
    await waitFor("no offscreen document", async () => (await offscreenTarget()) === undefined, ms).catch(() => {});
  };

  const provenance = {
    harness: "chrome-e2e phaseBoundaryRun.mjs",
    gitCommit: spawnSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
    chromeProduct: version.product,
    chromeVersion: spawnSync(CHROME_BIN, ["--version"], { encoding: "utf8" }).stdout.trim(),
    extension: { name: manifest.name, version: manifest.version },
    nodeVersion: process.version,
    host: {
      arch: os.arch(),
      cpu: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      memGb: Math.round(os.totalmem() / 2 ** 30),
    },
    browserPid: chrome.pid,
    args,
    fixtureLedger: ledger,
    recycles,
  };

  if (args.probe) {
    const probes = [];
    for (let i = 0; i < args.reps && stopRequested === null; i += 1) {
      const id = takeIdentity();
      const jobId = await startJob(id);
      const f = await follow(jobId);
      probes.push({ nav: id.nav, ...f });
      await waitIdle();
    }
    body = {
      schema: RUN_SCHEMA,
      mode: "probe",
      provenance,
      probes,
      note: "phase timeline of undisturbed jobs; not evidence for any acceptance",
    };
  } else {
    // Baseline: one undisturbed job of the same fixture. Its indexed count is what a complete index of this fixture reports.
    const baseJob = await startJob(takeIdentity());
    const baseRun = await follow(baseJob);
    const baselineIndexed = baseRun.terminal === "complete" ? (baseRun.reply?.indexed ?? null) : null;
    if (!Number.isInteger(baselineIndexed) || baselineIndexed < 1)
      throw new Error(
        `the undisturbed baseline job ended ${baseRun.terminal} with indexed ${String(baselineIndexed)}, not a complete index of at least one file`,
      );
    await waitIdle();
    for (const kind of args.kinds) {
      for (const boundary of args.boundaries) {
        for (let rep = 0; rep < args.reps && stopRequested === null; rep += 1) {
          let tries = 0;
          for (;;) {
            const id = takeIdentity();
            const jobStartedMs = now();
            const jobId = await startJob(id);
            let probeOut = null;
            let notApplicable = null;
            const act = async () => {
              if (kind === "cancel") return cancelReply(await send({ kind: "indexCancel", jobId }), jobId);
              if (kind === "sw-terminate") {
                const v = workerVersion();
                if (v === undefined) throw new Error("no extension service worker version known");
                return cdpReply(await cdp.send("ServiceWorker.stopWorker", { versionId: v.versionId }, page.sessionId));
              }
              const t = await offscreenTarget();
              if (t === undefined) {
                notApplicable = "no offscreen document was open at the send";
                return { acknowledged: false };
              }
              return cdpReply(await cdp.send("Target.closeTarget", { targetId: t.targetId }), { needsSuccess: true });
            };
            const probeAfter = async () => {
              if (kind === "cancel") return { note: "cancel" };
              // What became of the disturbed job: a restarted worker answers `unknown`; after an offscreen close the job is followed to its end.
              const status = await statusOf(jobId);
              let killed = { terminal: status, indexed: null };
              if (kind !== "sw-terminate") {
                const f = await follow(jobId, 60_000);
                killed = { terminal: f.terminal ?? status, indexed: f.reply?.indexed ?? null };
              }
              let recovery = null;
              if (["unknown", "failed", "cancelled"].includes(killed.terminal)) {
                await waitIdle();
                const requestsBefore = (tarballWindows.get(id.sha) ?? []).length;
                const rid = await startJob(id);
                const f = await follow(rid);
                const reDownloaded = (tarballWindows.get(id.sha) ?? []).length > requestsBefore;
                recovery = {
                  terminal: f.terminal,
                  indexed: f.reply?.indexed ?? null,
                  // The restart ran if a poll saw a running phase OR the fixture saw a new tarball request for the commit (a fast restart can
                  // finish between two polls; a restart served from the stored index makes no request).
                  ranPhases:
                    reDownloaded || f.seen.some((x) => ["downloading", "extracting", "indexing"].includes(x.phase)),
                  reDownloaded,
                  seen: f.seen,
                };
              }
              probeOut = { status, terminal: killed.terminal, indexed: killed.indexed, baselineIndexed, recovery };
              return probeOut;
            };
            const record = await runBoundaryCase({
              jobId,
              navIndex: id.nav,
              phase: boundary,
              kind,
              poll: async () => {
                const p = await statusOf(jobId);
                return p === "unknown" ? null : p; // unknown is not a phase: it is the worker having lost the job
              },
              act,
              probeAfter,
              // A kill at `indexing` waits until this job's offscreen document exists: that creation is the independent proof of the phase.
              ready: async () =>
                boundary !== "indexing" || kind === "cancel" || offscreenCreated.some((t) => t >= jobStartedMs),
              witnesses: async ({ sentMs }) => {
                // The window of the request that was open at the send: the latest one received at or before it.
                const w = (tarballWindows.get(id.sha) ?? [])
                  .filter((x) => sentMs !== null && x.fromMs <= sentMs)
                  .at(-1);
                const created = offscreenCreated
                  .filter((t) => t >= jobStartedMs && sentMs !== null && t <= sentMs)
                  .at(0);
                if (boundary === "downloading" && w !== undefined && w.toMs !== null)
                  return [
                    { source: "fixture-tarball-request-open", phase: "downloading", fromMs: w.fromMs, toMs: w.toMs },
                  ];
                // The job is proven incomplete at the send for a lost job (its restart had to run the phases), so `indexing` held until then.
                if (boundary === "indexing" && kind === "sw-terminate" && created !== undefined && sentMs !== null)
                  return [{ source: "offscreen-document-created", phase: "indexing", fromMs: created, toMs: sentMs }];
                return [];
              },
              now,
              sleep: sleepMs,
              pollMs: args.pollMs,
              maxPolls: kind === "cancel" ? args.cancelMaxPolls : args.killMaxPolls,
              // Producer timeouts (not the 250 ms acceptance cap): one injected effect may take 4 min (a kill's probeAfter follows the lost job up to 60 s,
              // waits for idle up to 15 s, then runs a whole recovery job up to 120 s), the whole case 10 min (soft: checked per poll). The timer is unref'd so a lost race never keeps the process alive.
              after: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
              effectTimeoutMs: 240_000,
              deadlineMs: 600_000,
            });
            await waitIdle();
            // A job that finished before the action could land (raced), or never showed the wanted phase, is not a result: it is kept as a
            // discarded attempt (with the reason) and the case is retried, so nothing is hidden and nothing is counted twice.
            const verdict = classifyAttempt({ record, probe: probeOut, notApplicable, baselineIndexed });
            if (!verdict.keep && tries < args.maxRetries) {
              discarded.push({
                kind,
                boundary,
                nav: id.nav,
                reason: verdict.reason,
                recoveryTerminal: probeOut?.recovery?.terminal ?? null,
              });
              tries += 1;
              continue;
            }
            cases.push({
              kind,
              boundary,
              rep,
              nav: id.nav,
              jobId,
              record,
              probe: probeOut,
              notApplicable,
              discardedBefore: tries,
            });
            log(
              `${kind}@${boundary} rep ${rep}: ${record.action === null ? "NO ACTION" : `ok=${record.action.ok} ack=${record.action.ackLatencyMs}ms`} problems=${record.problems.length}`,
            );
            break;
          }
        }
      }
    }
    // A case whose action could not exist (no offscreen document at that phase) is reported under `notApplicable`, never as a failure.
    const byKind = (k) => cases.filter((c) => c.kind === k && c.notApplicable === null).map((c) => c.record);
    const summaries = {};
    if (args.kinds.includes("cancel"))
      summaries.cancel = summariseBoundaryCancel(byKind("cancel"), { minPerBoundary: args.reps });
    for (const k of args.kinds.filter((x) => x !== "cancel"))
      summaries[k] = summariseBoundaryActions(byKind(k), k, {
        expectAfter: expectKillAfter,
        minPerBoundary: args.reps,
      });
    body = {
      schema: RUN_SCHEMA,
      mode: "run",
      provenance,
      baseline: { terminal: baseRun.terminal, indexed: baselineIndexed, seen: baseRun.seen },
      coverage: describeCoverage(cases, args),
      // Complete = every wanted kind x boundary holds exactly the planned repetitions (a not-applicable case counts) and the run was not
      // interrupted. A summary verdict on an incomplete run is not evidence of the planned coverage.
      completeness: runCompleteness({ cases, args, stopRequested }),
      notApplicable: cases
        .filter((c) => c.notApplicable !== null)
        .map((c) => ({ kind: c.kind, boundary: c.boundary, nav: c.nav, reason: c.notApplicable })),
      cases,
      discarded,
      summaries,
      stopRequested,
    };
  }
} catch (e) {
  exitCode = 1;
  body = { schema: RUN_SCHEMA, mode: args.probe ? "probe" : "run", error: String(e?.stack ?? e), cases, discarded };
  console.error(String(e?.stack ?? e));
} finally {
  await stopChrome().catch((e) => console.error(`stopChrome: ${e}`));
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(body, null, 1)}\n`, { flag: "wx" });
log(`wrote ${OUT}`);
process.exit(exitCode);
