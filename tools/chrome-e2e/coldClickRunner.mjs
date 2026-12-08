// Resumable, quota-bounded cold-click runner (CIB-143). One real Chrome for Testing, the BUILT product extension (no harness bundle is
// evaluated in the service worker, no debugger is attached to it), a persistent throwaway profile, REAL github.com and api.github.com, the
// page target throttled 4x by CDP Emulation.setCPUThrottlingRate (the worker is not throttled: CDP throttles the page target only).
//
// Metric (stated everywhere it is reported): `cold_lookup_ms`, the round trip of chrome.runtime.sendMessage({kind:"shard"}) from the
// extension's content-script world on the live blob page, issued right after ServiceWorker.stopWorker. It is the prime of the product
// (`client.prime`) without the pointer and paint steps. Click to paint is NOT measured here (NOT_RUN).
//
// Modes (exactly one):
//   --plan --cost <calls per run> [--runs N]   print the window schedule (no network, no browser)
//   --etag-check                               2 anonymous calls: does an If-None-Match 304 move core.used?  (no browser)
//   --probe --out <file>                       at most 10 cold runs over the cost cells; writes the raw cost measurement
//   --state <file> [--resume] [--runs N] [--stop-after K]  (K: stop cleanly after K runs of this invocation; the state keeps the rest)       the bounded-batch run; the state file lives OUTSIDE git, is written after every run, and
//                                              `--resume` continues it. There is NO scheduler: this is a foreground script. To span
//                                              windows keep it running (it sleeps to x-ratelimit-reset) or start it again with --resume.
// env: CHROME_BIN EXT_DIR PORT (never 9333 9339 9340 3333 9350)  [PROFILE_DIR] [CELLS]  (CELLS: JSON file of cells; default built-in)
// The runner never reads or sends a credential: every request is anonymous. No quota is spent unless the quota reading says it fits.

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Cdp } from "./cdp.mjs";
import { apiRequestsFromNetlog, networkCallsIn, summariseRequests } from "./coldClickNetlog.mjs";
import {
  affordable,
  appendRun,
  DEFAULT_CONFIG,
  decideNext,
  FORBIDDEN_PORTS,
  fixtureProblems,
  loadState,
  newState,
  PROTOCOL,
  parseRateLimit,
  planWindows,
  runCost,
  saveState,
  summarize,
} from "./coldClickSchedule.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "codebax-cold-click-runner/1 (anonymous, read-only)";

// ---- quota: GET /rate_limit is not counted against the limit (verified by --etag-check and by the probe's readings) -------------------
export async function readRate(fetchImpl = fetch) {
  const res = await fetchImpl("https://api.github.com/rate_limit", {
    signal: AbortSignal.timeout(15_000),
    headers: { "user-agent": UA, accept: "application/vnd.github+json" },
  });
  if (res.status !== 200) return null;
  return parseRateLimit(await res.json());
}

// ---- cells -------------------------------------------------------------------------------------------------------------------------
const tipOf = (repoUrl, ref) =>
  execFileSync("git", ["ls-remote", repoUrl, ref], { encoding: "utf8", timeout: 60_000 }).split(/\s/)[0]; // git protocol, not the REST quota

/** Built-in cost cells: a SHA URL and a branch URL, a small and a large public repository, one tagged commit. */
export function builtinCells() {
  const ky = "https://github.com/sindresorhus/ky";
  const kyPinned = "3541888878c4d303a8bc2ad61815f4e048f55a5d";
  const react = "https://github.com/facebook/react";
  const kyTag = tipOf(ky, "refs/tags/v1.0.0^{}") || tipOf(ky, "refs/tags/v1.0.0");
  const reactTip = tipOf(react, "refs/heads/main");
  const kyTip = tipOf(ky, "refs/heads/main");
  const file = "package.json";
  return [
    {
      id: "ky-sha",
      repo: ky,
      href: `${ky}/blob/${kyPinned}/source/errors/HTTPError.ts`,
      observed: kyPinned,
      index: true,
    },
    { id: "ky-branch", repo: ky, href: `${ky}/blob/main/${file}`, observed: kyTip },
    { id: "ky-sha-tagged", repo: ky, href: `${ky}/blob/${kyTag}/${file}`, observed: kyTag },
    { id: "react-sha", repo: react, href: `${react}/blob/${reactTip}/${file}`, observed: reactTip },
    { id: "react-branch", repo: react, href: `${react}/blob/main/${file}`, observed: reactTip },
  ];
}

// ---- chrome ------------------------------------------------------------------------------------------------------------------------
async function launch({ chromeBin, extDir, port, profile, netLog }) {
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--remote-allow-origins=*",
    `--load-extension=${extDir}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--window-size=1280,800",
    ...(netLog ? [`--log-net-log=${netLog}`] : []),
    "about:blank",
  ];
  const child = spawn(chromeBin, args, { stdio: "ignore" });
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  let ws = null;
  for (let i = 0; i < 100 && ws === null && !exited; i++) {
    try {
      ws = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    } catch {
      await sleep(300);
    }
  }
  if (ws === null) throw new Error("chrome did not expose the debug port");
  const cdp = await Cdp.connect(ws);
  const version = (await cdp.send("Browser.getVersion")).product;
  let extensionId = null;
  for (let i = 0; i < 60 && extensionId === null; i++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const sw = targetInfos.find(
      (t) => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url),
    );
    if (sw) extensionId = new URL(sw.url).host;
    else await sleep(250);
  }
  if (extensionId === null) throw new Error("the extension's service worker was not found");
  return {
    cdp,
    args,
    version,
    extensionId,
    async quit() {
      try {
        await cdp.send("Browser.close");
      } catch {
        // already gone
      }
      cdp.close();
      for (let i = 0; i < 40 && !exited; i++) await sleep(250);
      if (!exited) child.kill("SIGTERM");
    },
  };
}

async function openPage(b, href) {
  const { cdp } = b;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const page = { targetId, sessionId, contexts: [], versions: new Map(), documentIp: null, lazyRequested: false };
  cdp.onEvent = (m) => {
    if (m.sessionId !== sessionId && m.method !== "ServiceWorker.workerVersionUpdated") return;
    if (m.method === "Runtime.executionContextCreated") page.contexts.push(m.params.context);
    if (m.method === "ServiceWorker.workerVersionUpdated")
      for (const v of m.params.versions) page.versions.set(v.versionId, v);
    if (
      m.method === "Network.requestWillBeSent" &&
      String(m.params.request?.url).startsWith(`chrome-extension://${b.extensionId}/lazy.js`)
    )
      page.lazyRequested = true;
    if (
      m.method === "Network.responseReceived" &&
      m.params.type === "Document" &&
      m.params.response.url.startsWith("https://github.com/")
    )
      page.documentIp = m.params.response.remoteIPAddress ?? null;
  };
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Network.enable", {}, sessionId);
  await cdp.send("ServiceWorker.enable", {}, sessionId);
  // 4x CPU throttle on the PAGE target, as the founder protocol; set before navigation so the page and the content script run throttled.
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: PROTOCOL.cpuThrottle }, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  // Drop OS input (the real cursor, layout-triggered synthetic moves) so a stray trusted pointerover cannot prime before the measured lookup.
  await cdp.send("Input.setIgnoreInputEvents", { ignore: true }, sessionId).catch(() => {});
  await cdp.send("Page.navigate", { url: href }, sessionId);
  let iso = null;
  for (let i = 0; i < 150 && iso === null; i++) {
    await sleep(200);
    iso =
      page.contexts
        .filter(
          (c) =>
            c.auxData?.type === "isolated" && String(c.origin ?? "").startsWith(`chrome-extension://${b.extensionId}`),
        )
        .at(-1) ?? null;
  }
  if (iso === null) throw new Error("the extension's isolated world was not found on the live page");
  page.isolatedId = iso.id;
  return page;
}

const evalIn = async (b, page, expression) => {
  const r = await b.cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true, contextId: page.isolatedId },
    page.sessionId,
    300_000,
  );
  if (r.exceptionDetails)
    throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result?.value;
};

async function stopWorker(b, page) {
  const workerOf = () =>
    [...page.versions.values()]
      .filter((v) => String(v.scriptURL).startsWith(`chrome-extension://${b.extensionId}/`))
      .at(-1);
  const v = workerOf();
  if (v === undefined) return false;
  await b.cdp.send("ServiceWorker.stopWorker", { versionId: v.versionId }, page.sessionId).catch(() => {});
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    if (workerOf()?.runningStatus === "stopped") {
      await sleep(400);
      return true;
    }
  }
  return false;
}

async function closePage(b, page) {
  await b.cdp.send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
}

/** Production `index` message from the page (same as the UI), polled until the job ends. Its quota cost is measured by the caller. */
async function indexPage(b, page, cell) {
  return evalIn(
    b,
    page,
    `(async () => {
      const start = await chrome.runtime.sendMessage({ kind: "index", href: location.href, observed: ${JSON.stringify(cell.observed)} });
      const jobId = start && start.jobId;
      for (let i = 0; i < 2400; i++) {
        const st = await chrome.runtime.sendMessage({ kind: "indexStatus", jobId });
        const ph = st && (st.status && st.status.phase ? st.status.phase : st.phase);
        if (ph === "complete" || ph === "partial" || ph === "cancelled" || ph === "failed" || !ph) return { phase: ph ?? "no-status" };
        await new Promise((r) => setTimeout(r, 100));
      }
      return { phase: "timeout" };
    })()`,
  );
}

/** One cold run. Quota is read anonymously (free) immediately before and after the lookup; nothing else runs in between. */
async function coldRun(b, cell, { settleMs = 3000 } = {}) {
  const page = await openPage(b, cell.href);
  try {
    await sleep(settleMs); // page settled; no pointer is moved over the code, so no intent has primed the worker yet
    const workerStoppedBefore = await stopWorker(b, page);
    const visibility = await evalIn(b, page, "document.visibilityState");
    const prePrimed = page.lazyRequested;
    const quotaBefore = await readRate();
    const githubStateAt = new Date().toISOString();
    const lookupFromMs = Date.now();
    const reply = await evalIn(
      b,
      page,
      `(async () => { const t0 = performance.now(); const r = await chrome.runtime.sendMessage({ kind: "shard", href: location.href, observed: ${JSON.stringify(cell.observed)} }); const ms = performance.now() - t0; return { ms, ok: r && r.ok === true, status: r && r.status, reason: r && r.reason, bytes: r && typeof r.data === "string" ? r.data.length : 0 }; })()`,
    );
    const lookupToMs = Date.now();
    const quotaAfter = await readRate();
    return {
      cell: cell.id,
      href: cell.href,
      ms: reply.ms,
      reply: { ok: reply.ok, status: reply.status, reason: reply.reason, bytes: reply.bytes },
      workerStoppedBefore,
      prePrimed,
      visibility,
      lookupFromMs,
      lookupToMs,
      cpuThrottle: PROTOCOL.cpuThrottle,
      quotaBefore,
      quotaAfter,
      githubStateAt,
      documentRemoteIp: page.documentIp,
      fixtureSubstitution: fixtureProblems({ chromeArgs: b.args, documentRemoteIp: page.documentIp }).length > 0,
    };
  } finally {
    await closePage(b, page);
  }
}

// ---- provenance --------------------------------------------------------------------------------------------------------------------
function provenance(extDir) {
  const lines = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, c) => (a.name < c.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else
        lines.push(
          `${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}  ${path.relative(extDir, p)}`,
        );
    }
  };
  walk(extDir);
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
  return {
    gitHead: execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    extensionTreeSha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex"),
    backgroundSha256: lines.find((l) => l.endsWith("  background.js"))?.split(" ")[0] ?? null,
    manifestVersion: JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8")).version,
    machine: `${os.type()} ${os.release()} ${os.arch()}, ${os.cpus().length} logical CPUs`,
  };
}

function assertOutsideGit(file) {
  const dir = path.dirname(path.resolve(file));
  fs.mkdirSync(dir, { recursive: true });
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], { stdio: "ignore" });
  } catch {
    return;
  }
  throw new Error(`${file} is inside a git work tree; the state file must live outside git`);
}

function envConfig() {
  const need = (k) => {
    const v = process.env[k];
    if (!v) throw new Error(`missing env ${k}`);
    return v;
  };
  const port = Number(need("PORT"));
  if (FORBIDDEN_PORTS.includes(port)) throw new Error(`port ${port} belongs to another session`);
  return { chromeBin: need("CHROME_BIN"), extDir: path.resolve(need("EXT_DIR")), port };
}

// ---- modes -------------------------------------------------------------------------------------------------------------------------
async function etagCheck() {
  const sha = "3541888878c4d303a8bc2ad61815f4e048f55a5d";
  const url = `https://api.github.com/repos/sindresorhus/ky/git/commits/${sha}`;
  const get = (h = {}) => fetch(url, { headers: { "user-agent": UA, accept: "application/vnd.github+json", ...h } });
  const r0 = await readRate();
  const r0b = await readRate();
  const first = await get();
  const etag = first.headers.get("etag");
  await first.arrayBuffer();
  const r1 = await readRate();
  const second = await get({ "if-none-match": etag ?? "" });
  await second.arrayBuffer();
  const r2 = await readRate();
  return {
    rateLimitEndpointFree: r0b.used === r0.used,
    plain200: {
      status: first.status,
      used: r1.used - r0b.used,
      etag: etag !== null,
      cacheControl: first.headers.get("cache-control"),
    },
    conditional: { status: second.status, used: r2.used - r1.used },
    remainingAfter: r2.remaining,
  };
}

async function probe(out) {
  const cfg = envConfig();
  const cells = process.env.CELLS ? JSON.parse(fs.readFileSync(process.env.CELLS, "utf8")) : builtinCells();
  // PROBE_PLAN="react-sha:1,ky-branch:1" overrides the default plan (same bound of 10 runs); NO_INDEX=1 skips the index step (cost-only cells).
  const counts = process.env.PROBE_PLAN
    ? process.env.PROBE_PLAN.split(",").map((x) => [x.split(":")[0], Number(x.split(":")[1])])
    : [
        ["ky-sha", 3],
        ["ky-branch", 2],
        ["ky-sha-tagged", 1],
        ["react-sha", 2],
        ["react-branch", 2],
      ];
  const plan = counts.flatMap(([id, n]) => Array.from({ length: n }, () => cells.find((c) => c.id === id)));
  if (plan.length > 10) throw new Error("the probe is bounded to 10 runs");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-cold-click-probe-"));
  const netLog = path.join(profile, "..", `${path.basename(profile)}.netlog.json`);
  const b = await launch({ ...cfg, profile, netLog });
  const result = {
    startedAt: new Date().toISOString(),
    chrome: b.version,
    provenance: provenance(cfg.extDir),
    setup: null,
    runs: [],
  };
  try {
    const before = await readRate();
    const indexCell = cells.find((c) => c.index);
    let indexed = { phase: "skipped" };
    if (process.env.NO_INDEX !== "1") {
      const page = await openPage(b, indexCell.href);
      await sleep(3000);
      indexed = await indexPage(b, page, indexCell);
      await closePage(b, page);
    }
    const after = await readRate();
    result.setup = {
      cell: indexCell.id,
      index: indexed,
      quotaBefore: before,
      quotaAfter: after,
      calls: after.used - before.used,
    };
    for (const cell of plan) {
      const rate = await readRate();
      if (rate === null || affordable(rate, DEFAULT_CONFIG, 6) < 1) {
        result.stopped = `quota too low to continue (remaining ${rate?.remaining})`;
        break;
      }
      const run = await coldRun(b, cell);
      result.runs.push({ ...run, cost: runCost(run), startedAtMs: Date.now() });
      console.log(
        JSON.stringify({
          cell: cell.id,
          ms: Math.round(run.ms),
          status: run.reply.status ?? run.reply.reason,
          cost: runCost(run),
          remaining: run.quotaAfter?.remaining,
        }),
      );
      await sleep(5000);
    }
  } finally {
    await b.quit();
  }
  if (fs.existsSync(netLog)) {
    const reqs = apiRequestsFromNetlog(JSON.parse(fs.readFileSync(netLog, "utf8")));
    for (const r of result.runs) r.netlogCalls = networkCallsIn(reqs, r.lookupFromMs - 300, r.lookupToMs + 300);
    result.netlog = {
      file: path.basename(netLog),
      ...summariseRequests(reqs),
      requests: reqs.map((r) => ({ ...r, url: r.url.slice("https://api.github.com/".length) })),
    };
  }
  fs.writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);
  console.log(`wrote ${out}`);
}

async function sleepUntil(ms, why) {
  console.log(`sleeping until ${new Date(ms).toISOString()} (${why})`);
  while (Date.now() < ms) await sleep(Math.min(30_000, ms - Date.now()));
}

async function runLoop({ stateFile, resume, runs, navDelayS, stopAfter }) {
  assertOutsideGit(stateFile);
  const cfg = envConfig();
  // The measured cells must be INDEXED commits (a served answer is the only valid sample); the cost-only cells are for --probe.
  const cells = (process.env.CELLS ? JSON.parse(fs.readFileSync(process.env.CELLS, "utf8")) : builtinCells()).filter(
    (c) => c.index,
  );
  const prov = provenance(cfg.extDir);
  let state;
  if (resume) {
    state = loadState(stateFile);
    if (state.tags.extensionTreeSha256 !== prov.extensionTreeSha256)
      throw new Error("the extension build differs from the one in the state file; start a new state");
  } else {
    if (fs.existsSync(stateFile)) throw new Error(`${stateFile} exists; pass --resume to continue it`);
    state = newState({ target: { runs }, tags: prov });
    state.createdAtMs = Date.now();
  }
  const profile = process.env.PROFILE_DIR ?? path.join(path.dirname(path.resolve(stateFile)), "profile");
  const indexedMarker = path.join(path.dirname(path.resolve(stateFile)), "indexed.json");
  const indexed = fs.existsSync(indexedMarker) ? JSON.parse(fs.readFileSync(indexedMarker, "utf8")) : {};
  let stop = false;
  let thisInvocation = 0;
  process.on("SIGINT", () => {
    stop = true;
  });
  for (;;) {
    const rate = await readRate().catch(() => null);
    const d = decideNext(state, rate, Date.now());
    console.log(
      JSON.stringify({ decision: d, valid: state.runs.filter((r) => r.valid).length, target: state.target.runs }),
    );
    if (d.action === "done") break;
    if (d.action === "halt") {
      state = { ...state, halted: d.reason };
      saveState(stateFile, state);
      console.error(`BLOCKED: ${d.reason}`);
      process.exitCode = 4;
      break;
    }
    if (d.action === "sleep") {
      await sleepUntil(d.untilMs, d.reason);
      if (stop) break;
      continue;
    }
    const b = await launch({ ...cfg, profile });
    try {
      state = { ...state, tags: { ...state.tags, chrome: b.version, extensionId: b.extensionId } };
      for (const cell of cells.filter((c) => c.index && !indexed[c.observed])) {
        const page = await openPage(b, cell.href);
        await sleep(3000);
        const before = await readRate();
        const res = await indexPage(b, page, cell);
        await closePage(b, page);
        const after = await readRate();
        // "partial" is a finished Tier A index (ADR-0016); whether the build SERVES it is judged per run (status indexed or partial, never incomplete).
        if (res.phase !== "complete" && res.phase !== "partial")
          throw new Error(`index of ${cell.id} ended as ${res.phase}`);
        indexed[cell.observed] = { calls: after.used - before.used, at: new Date().toISOString() };
        fs.writeFileSync(indexedMarker, JSON.stringify(indexed));
      }
      for (let i = 0; i < d.runs && !stop; i++) {
        const now = await readRate().catch(() => null);
        if (now === null || affordable(now, state.config) < 1) break; // per-run check: back to the decision (sleep to the reset)
        const cell = cells[state.runs.length % cells.length];
        const run = await coldRun(b, cell).catch((e) => ({
          cell: cell.id,
          href: cell.href,
          error: String(e.message).slice(0, 200),
          cpuThrottle: PROTOCOL.cpuThrottle,
          workerStoppedBefore: false,
          reply: null,
          quotaBefore: null,
          quotaAfter: null,
        }));
        thisInvocation++;
        state = appendRun(state, run, Date.now());
        saveState(stateFile, state);
        const r = state.runs.at(-1);
        console.log(
          JSON.stringify({
            seq: r.seq,
            cell: r.cell,
            ms: r.ms && Math.round(r.ms),
            valid: r.valid,
            why: r.invalidReason,
            cost: r.cost,
          }),
        );
        if (state.consecutiveInvalid >= state.config.maxConsecutiveInvalid) break;
        if (thisInvocation >= stopAfter) {
          stop = true;
          break;
        }
        await sleep(navDelayS * 1000);
      }
    } finally {
      await b.quit();
    }
    if (stop) break;
  }
  const out = {
    ...summarize(state),
    tags: state.tags,
    haltedBecause: state.halted,
    note: "metric = cold_lookup_ms (prime round trip); click to paint NOT_RUN",
  };
  fs.writeFileSync(`${stateFile}.summary.json`, `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify(out));
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      plan: { type: "boolean", default: false },
      "etag-check": { type: "boolean", default: false },
      probe: { type: "boolean", default: false },
      resume: { type: "boolean", default: false },
      out: { type: "string" },
      state: { type: "string" },
      cost: { type: "string" },
      runs: { type: "string", default: String(PROTOCOL.minRuns) },
      "nav-delay-s": { type: "string", default: "5" },
      "stop-after": { type: "string", default: "1000000" },
    },
  });
  if (a.plan) {
    const p = planWindows({ costPerRun: Number(a.cost), runs: Number(a.runs), perRunMs: 30_000 });
    console.log(JSON.stringify({ ...p, minWallClockHours: Math.round((p.minWallClockMs / 3_600_000) * 10) / 10 }));
  } else if (a["etag-check"]) console.log(JSON.stringify(await etagCheck(), null, 1));
  else if (a.probe) {
    if (!a.out) throw new Error("--probe needs --out");
    await probe(a.out);
  } else if (a.state)
    await runLoop({
      stateFile: a.state,
      resume: a.resume,
      runs: Number(a.runs),
      navDelayS: Number(a["nav-delay-s"]),
      stopAfter: Number(a["stop-after"]),
    });
  else throw new Error("pass --plan, --etag-check, --probe or --state");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
