// Pure core of the single-session product-path runner (CIB-20 V2). No browser, no clock of its own, no process spawning here: the real
// driver and sampler are injected by productPathRun.mjs, fakes by productPath.test.mjs.
//
// What one session is: ONE browser launch, the BUILT product extension loaded unpacked, a local fixture site that answers as
// https://github.com, https://api.github.com and https://codeload.github.com (host-resolver map, nothing leaves the machine), and N
// navigations. Each navigation loads a blob page of a NEW commit, asks the extension's service worker for an index through the
// content-script message path ({kind:"index"}), follows the job to its terminal status, and samples the browser tree at the V2 offsets.
// The offscreen document's creation and destruction are observed from outside (CDP target discovery: no debugger is attached to it
// or to the service worker), so no product hook is needed.

import crypto from "node:crypto";
import { FILES, IDENTITY } from "./fixture.mjs";
import { buildBlobPage, fixtureApiAnswer } from "./ghLib.mjs";
import { tarGz } from "./tarball.mjs";

/** Proposed parameters of the run (the growth parameters live in tools/bench session-growth.ts). Not ratified. */
export const PARAMS = {
  navigations: 100,
  /** V2 reclamation offsets, seconds after the job's terminal status. */
  offsetsS: [0, 10, 20, 30],
  /** V2: the offscreen document must be released within this long of the end of the analysis. */
  releaseLimitMs: 30_000,
  /** The product's per-worker hourly call cap is 55 (callBudget.ts); the worker is stopped before the estimate reaches this. */
  recycleAfterCalls: 36,
  /** The job must reach a terminal status within this long. */
  terminalTimeoutMs: 120_000,
};

/**
 * Opt-in cancel arm (`--cancel`), not part of PARAMS so the default arms' recorded plan is unchanged. Proposed, unratified.
 * ackLimitMs: the product acknowledges a cancel within this long (CIB-42 acceptance 4); delayMs: how long after the job started the
 * cancel is sent, so the job is running and a cancel is a real cancel rather than a request against a finished job.
 */
export const CANCEL_PARAMS = { ackLimitMs: 250, delayMs: 1000 };

/**
 * Seconds, from a 3-navigation smoke on one host (headless Chrome for Testing 143, macOS x64): about 35.0 s per navigation with the 30 s
 * offset, 106 s for three. Extrapolated, not measured at 100; a different host or a slower index changes them.
 */
export const ESTIMATE = { startupS: 5, perNavOverheadS: 2.5, perSampleS: 1.5 };

export const OFFSCREEN_RE = /^chrome-extension:\/\/([a-p]{32})\/offscreen\.html(?:[?#].*)?$/;

// ---- the fixture site -------------------------------------------------------------------------------------------------------------

/** Navigation `i` (1-based): a commit sha that exists nowhere else and a file set that differs from every other navigation. */
export function navIdentity(i) {
  const sha = crypto.createHash("sha256").update(`cbx-product-path-nav-${i}`).digest("hex").slice(0, 40);
  const files = { ...FILES, "src/util.ts": `${FILES["src/util.ts"]}// navigation ${i}\n` };
  return {
    nav: i,
    sha,
    files,
    owner: IDENTITY.owner,
    repo: IDENTITY.repo,
    repoId: IDENTITY.repoId,
    path: "src/main.ts",
  };
}

export const sessionIdentities = (n) => Array.from({ length: n }, (_, i) => navIdentity(i + 1));

/**
 * The answer of the fixture server to one request of the browser. `host` is the Host header (the resolver maps the three GitHub names to
 * the server), `url` the request target. Returns `{ status, headers: [{name,value}], body: Buffer, kind }`; `kind` is what the request
 * was, for the egress ledger. Anything the fixture does not know is a 404 with kind "unknown".
 */
export function answerFixtureRequest({ method, host, url }, identities) {
  const h = String(host ?? "").replace(/:\d+$/, "");
  const bySha = new Map(identities.map((x) => [x.sha, x]));
  const notFound = {
    status: 404,
    headers: [{ name: "content-type", value: "text/plain" }],
    body: Buffer.from("not part of the fixture\n"),
    kind: "unknown",
  };
  if (method === "GET" && url.split("?")[0] === "/favicon.ico") return { ...notFound, kind: "favicon" }; // the browser asks for it on every page; the fixture has none
  if (h === "api.github.com") {
    const spec = {
      owner: IDENTITY.owner,
      repo: IDENTITY.repo,
      repoId: IDENTITY.repoId,
      shas: identities.map((x) => x.sha),
    };
    const a = fixtureApiAnswer(method, `https://api.github.com${url}`, spec);
    if (a === null) return notFound;
    return {
      status: a.status,
      headers: [
        { name: "content-type", value: "application/json; charset=utf-8" },
        { name: "access-control-allow-origin", value: "*" },
      ],
      body: Buffer.from(JSON.stringify(a.body)),
      kind: "api",
    };
  }
  if (h === "codeload.github.com" && method === "GET") {
    const m = new RegExp(`^/${IDENTITY.owner}/${IDENTITY.repo}/tar\\.gz/([0-9a-f]{40})$`).exec(url.split("?")[0] ?? "");
    const id = m === null ? undefined : bySha.get(m[1] ?? "");
    if (id === undefined) return notFound;
    return {
      status: 200,
      headers: [
        { name: "content-type", value: "application/x-gzip" },
        { name: "access-control-allow-origin", value: "*" },
      ],
      body: tarGz(`${IDENTITY.repo}-${id.sha}`, id.files),
      kind: "tarball",
    };
  }
  if (h === "github.com" && method === "GET") {
    const m = new RegExp(`^/${IDENTITY.owner}/${IDENTITY.repo}/blob/([0-9a-f]{40})/(.+)$`).exec(
      url.split("?")[0] ?? "",
    );
    const id = m === null ? undefined : bySha.get(m[1] ?? "");
    if (id === undefined || m?.[2] !== id.path) return notFound;
    const page = buildBlobPage({
      owner: id.owner,
      repo: id.repo,
      sha: id.sha,
      path: id.path,
      source: id.files[id.path],
    });
    return { status: 200, headers: page.headers, body: Buffer.from(page.html), kind: "page" };
  }
  return notFound;
}

export const blobHref = (id) => `https://github.com/${id.owner}/${id.repo}/blob/${id.sha}/${id.path}`;

// ---- lifecycle of the offscreen document ---------------------------------------------------------------------------------------------

/**
 * Attributes offscreen-document targets (seen through CDP target discovery) to navigations. Times are ms on the one clock the session uses (absolute here; offscreenOf shifts them by the session origin).
 * A document is attributed to the navigation that was current when it was FIRST seen with an offscreen URL; its destruction is recorded
 * on that navigation even if it arrives after the next one began. A navigation with no document seen has createdMs null: not observed,
 * never "released".
 */
export class LifecycleTracker {
  #current = null;
  #docs = new Map(); // targetId -> { nav, createdMs, destroyedMs }
  #terminal = new Map(); // nav -> tMs
  #overlaps = [];

  beginNav(nav) {
    this.#current = nav;
  }

  /** `info` is a CDP TargetInfo. Safe to call for targetCreated and targetInfoChanged alike. */
  onTargetInfo(info, tMs) {
    if (!OFFSCREEN_RE.test(String(info.url ?? "")) || this.#docs.has(info.targetId)) return;
    const alive = [...this.#docs.values()].filter((d) => d.destroyedMs === null);
    if (alive.length > 0) this.#overlaps.push({ nav: this.#current, tMs, alive: alive.map((d) => d.nav) });
    this.#docs.set(info.targetId, { nav: this.#current, createdMs: tMs, destroyedMs: null, type: info.type ?? null });
  }

  onTargetDestroyed(targetId, tMs) {
    const d = this.#docs.get(targetId);
    if (d !== undefined && d.destroyedMs === null) d.destroyedMs = tMs;
  }

  markTerminal(nav, tMs) {
    this.#terminal.set(nav, tMs);
  }

  /**
   * The offscreen part of a navigation record, times shifted by `origin`. releaseMs is destroyed minus terminal, only when both are
   * known, NOT clamped: it is negative when the document was destroyed before the terminal status was observed (the status is polled, so
   * it is seen up to one poll interval late). lifetimeMs is destroyed minus created.
   */
  offscreenOf(nav, origin = 0) {
    const docs = [...this.#docs.values()].filter((d) => d.nav === nav);
    const created = docs.length === 0 ? null : Math.min(...docs.map((d) => d.createdMs));
    const allDestroyed = docs.length > 0 && docs.every((d) => d.destroyedMs !== null);
    const destroyed = allDestroyed ? Math.max(...docs.map((d) => d.destroyedMs)) : null;
    const terminal = this.#terminal.get(nav) ?? null;
    const releaseMs = destroyed !== null && terminal !== null ? destroyed - terminal : null;
    return {
      createdMs: created === null ? null : created - origin,
      destroyedMs: destroyed === null ? null : destroyed - origin,
      releaseMs,
      lifetimeMs: destroyed === null || created === null ? null : destroyed - created,
      released: allDestroyed && releaseMs !== null,
    };
  }

  get overlaps() {
    return this.#overlaps;
  }

  get documentCount() {
    return this.#docs.size;
  }

  /** Documents still alive now (for the end-of-session report). */
  get alive() {
    return [...this.#docs.values()].filter((d) => d.destroyedMs === null).length;
  }
}

// ---- the session -------------------------------------------------------------------------------------------------------------

const BUDGET_REFUSALS = new Set(["too-many-requests", "rate-limited"]);
export const isBudgetRefusal = (reason) => BUDGET_REFUSALS.has(String(reason));

/**
 * Runs the navigations. Everything with side effects is in `deps`:
 *   driver: { workerState(), recycleWorker(), navigate(identity), requestIndex(identity) -> {status, jobId?, reason?},
 *             pollTerminal(jobId, timeoutMs) -> {phase}|null, takeApiCalls() -> number, alive() -> boolean }
 *   sample(name, cycle) -> Sample (the bench sampler), clock: { now(), sleep(ms) }, tracker: LifecycleTracker,
 *   persist(partialMeasurement) (optional), shouldStop() (optional)
 *   sampleStorage: true reads driver.sampleStorage() once per navigation (default false: nothing extra happens, so runs stay comparable
 *   with sessions made before the option existed)
 *   control: true is the no-extension control: navigate and sample on the same schedule, but send no index request and poll no status
 *   (the driver's requestIndex/pollTerminal are never called; the post samples are timed from the end of the navigation).
 *   cancel: true (OPT-IN, default false; exclusive with control and extensionIdle) sends driver.cancelIndex(jobId) CANCEL_PARAMS.delayMs after
 *   each job started, times the reply as the acknowledgement latency, then polls the terminal status as usual. Each navigation record gets a
 *   `cancel` object { sentMs, ackLatencyMs, outcome } where outcome is the product's (acked, not-running, ack-timeout) or `no-reply` when the
 *   driver returned nothing or threw, `unsupported` when the driver has no cancelIndex. Nothing is inferred: the verdict is productPathCancel.mjs.
 * Returns { outcome, error?, navs, samples, perturbations }. Never throws: a failure ends the session as "error" with the data so far.
 */
export async function runSession({
  plan = PARAMS,
  identities,
  driver,
  sample,
  clock,
  tracker,
  persist,
  shouldStop,
  log = () => {},
  control = false,
  extensionIdle = false,
  sampleStorage = false,
  cancel = false,
}) {
  if (cancel && (control || extensionIdle)) throw new Error("cancel cannot be combined with control or extensionIdle");
  // control and extensionIdle both send no index request and poll no status; they differ only in whether the extension is loaded.
  const skipIndex = control || extensionIdle;
  const origin = clock.now();
  const rel = () => clock.now() - origin;
  const navs = [];
  const samples = [];
  const perturbations = [];
  let callsSinceRecycle = 0;
  let outcome = "complete";
  let error;

  const take = async (name, cycle, storage) => {
    const t = rel();
    const s = await sample(name, cycle);
    samples.push({ ...s, tStartMs: t, ...(storage === undefined ? {} : { storage }) });
  };
  const snapshot = (state, why) => ({
    outcome: state,
    ...(why === undefined ? {} : { error: why }),
    navs: [...navs],
    samples: [...samples],
    perturbations: [...perturbations],
  });

  try {
    for (const id of identities.slice(0, plan.navigations)) {
      if (shouldStop?.()) {
        outcome = "aborted";
        error = `stopped before navigation ${id.nav}`;
        break;
      }
      if (!driver.alive()) throw new Error(`browser is gone before navigation ${id.nav}`);
      const workerBefore = driver.workerState();
      if (callsSinceRecycle >= plan.recycleAfterCalls) {
        await driver.recycleWorker();
        perturbations.push(
          `service worker stopped before navigation ${id.nav} (estimated ${callsSinceRecycle} API calls since the last stop; product cap is 55 per worker per hour)`,
        );
        callsSinceRecycle = 0;
      }
      tracker.beginNav(id.nav);
      await take("pre", id.nav);
      await driver.navigate(id);
      let requestSentMs = rel();
      let reply = skipIndex
        ? {
            status: "skipped",
            reason: control
              ? "control: no extension loaded, no index request sent"
              : "extension-idle: extension loaded, no index request sent",
          }
        : await driver.requestIndex(id);
      if (reply.status === "refused" && isBudgetRefusal(reply.reason)) {
        await driver.recycleWorker();
        perturbations.push(
          `navigation ${id.nav}: index refused (${reply.reason}); service worker stopped and the request repeated once`,
        );
        callsSinceRecycle = 0;
        requestSentMs = rel();
        reply = await driver.requestIndex(id);
      }
      let terminal = null;
      let earliestMs;
      let tTerminal = rel();
      let cancelRec;
      if (cancel && reply.status === "started") {
        await clock.sleep(CANCEL_PARAMS.delayMs);
        const sentMs = rel();
        let c = null;
        const unsupported = typeof driver.cancelIndex !== "function";
        if (!unsupported) c = await driver.cancelIndex(reply.jobId).catch(() => null);
        const ackLatencyMs = rel() - sentMs;
        cancelRec = {
          sentMs,
          ackLatencyMs,
          outcome: unsupported ? "unsupported" : typeof c?.outcome === "string" ? c.outcome : "no-reply",
        };
      }
      if (reply.status === "started") {
        terminal = await driver.pollTerminal(reply.jobId, plan.terminalTimeoutMs);
        tTerminal = rel();
        // Earliest possible finish: the last correlated non-terminal poll's send time when the driver reports one in the clock's units,
        // never earlier than the request send, and only when the terminal reply echoed the jobId; anything missing, non-finite or after the observation leaves the bound absent (never guessed).
        const echoed =
          typeof driver.takeTerminalEchoed === "function" && driver.takeTerminalEchoed(reply.jobId) === true;
        const polled =
          typeof driver.takeNonterminalSentAt === "function" ? driver.takeNonterminalSentAt(reply.jobId) : null;
        const cand = Math.max(requestSentMs, Number.isFinite(polled) ? polled - origin : requestSentMs);
        if (terminal !== null && echoed && Number.isFinite(cand) && cand >= 0 && cand <= tTerminal) earliestMs = cand;
        if (terminal !== null) tracker.markTerminal(id.nav, origin + tTerminal);
      }
      const storage = sampleStorage ? await softStorage(driver) : undefined;
      for (const o of plan.offsetsS) {
        const wait = tTerminal + o * 1000 - rel();
        if (wait > 0) await clock.sleep(wait);
        await take(`post_+${o}s`, id.nav, o === plan.offsetsS[0] ? storage : undefined);
      }
      const calls = driver.takeApiCalls();
      callsSinceRecycle += calls;
      navs.push({
        nav: id.nav,
        sha: id.sha,
        indexReply:
          reply.status === "started"
            ? { status: "started" }
            : { status: reply.status, reason: String(reply.reason ?? "unknown") },
        terminal:
          terminal === null
            ? null
            : { phase: String(terminal.phase), tMs: tTerminal, ...(earliestMs === undefined ? {} : { earliestMs }) },
        offscreen: tracker.offscreenOf(id.nav, origin),
        apiCalls: calls,
        workerBefore,
        ...(cancelRec === undefined ? {} : { cancel: cancelRec }),
        ...(storage === undefined ? {} : { storage }),
        ...(skipIndex
          ? {}
          : reply.status !== "started"
            ? { error: `index request ${reply.status}: ${reply.reason ?? "unknown"}` }
            : terminal === null
              ? { error: "no terminal status within the timeout" }
              : {}),
      });
      log(
        `navigation ${id.nav}/${plan.navigations} done (${reply.status}, ${terminal?.phase ?? "no terminal"}, ${calls} API calls)`,
      );
      persist?.(snapshot("aborted", "session in progress or interrupted"));
    }
  } catch (e) {
    outcome = "error";
    error = e instanceof Error ? e.message : String(e);
  }
  // Re-derive the offscreen part of every record at the end: a destruction can arrive after its navigation was recorded.
  const final = navs.map((n) => ({ ...n, offscreen: tracker.offscreenOf(n.nav, origin) }));
  return { outcome, ...(error === undefined ? {} : { error }), navs: final, samples, perturbations };
}

const TERMINAL_PHASES = ["complete", "partial", "cancelled", "failed"];
const CANCEL_OUTCOMES = ["acked", "not-running", "ack-timeout"];
// The product's active phases (apps/extension/src/sw/indexMessages.ts ACTIVE_PHASES). Only these prove "not finished yet".
const ACTIVE_PHASES = ["downloading", "extracting", "indexing"];

/**
 * The job protocol on the wire (indexStatus, indexCancel), over `send(message) -> reply`. `strict` (the cancel arm only; default off, so every
 * other arm keeps its exact behaviour) additionally requires each reply to echo the requested jobId, as apps/extension/src/lazy/indexClient.ts does:
 * a reply for another job, or with no jobId, is not ours and is never counted. cancelIndex is always strict. Pure but for `send`, `sleep`, `now`.
 *   pollTerminal(jobId, timeoutMs) -> { phase } | null (null: no terminal status seen, or the job is unknown three times in a row)
 *   cancelIndex(jobId) -> { outcome } | null (null: no valid reply, recorded by runSession as no-reply)
 */
export function jobProtocol(send, { strict = false, sleep = () => Promise.resolve(), now = Date.now } = {}) {
  const ours = (r, jobId) => !strict || r?.jobId === jobId;
  // Send time (now() units) of the last NON-terminal poll whose reply echoes the polled jobId, per job. Echo is required here even when not
  // strict: a reply for another job proves nothing about this one. A non-terminal reply means the job had not finished when the product
  // handled the request, so the job cannot have finished before that request was SENT: a valid earliest-finish bound for the AC3 proof.
  const nonTerminalSentAt = new Map();
  // Whether the terminal reply itself echoed the polled jobId (also when not strict). The earliest-finish bound is only trusted then.
  const terminalEchoed = new Map();
  return {
    takeTerminalEchoed(jobId) {
      const e = terminalEchoed.get(jobId) === true;
      terminalEchoed.delete(jobId);
      return e;
    },
    takeNonterminalSentAt(jobId) {
      const t = nonTerminalSentAt.get(jobId) ?? null;
      nonTerminalSentAt.delete(jobId);
      return t;
    },
    async pollTerminal(jobId, timeoutMs) {
      const end = now() + timeoutMs;
      let unknown = 0;
      while (now() < end) {
        const sentAt = now();
        const r = await send({ kind: "indexStatus", jobId }).catch(() => null);
        if (r?.ok === true && r.status === "job" && TERMINAL_PHASES.includes(r.phase) && ours(r, jobId)) {
          terminalEchoed.set(jobId, r.jobId === jobId);
          return { phase: r.phase };
        }
        if (r?.ok === true && r.status === "job" && r.jobId === jobId && ACTIVE_PHASES.includes(r.phase))
          nonTerminalSentAt.set(jobId, sentAt);
        unknown = r?.ok === true && r.status === "unknown" && ours(r, jobId) ? unknown + 1 : 0;
        if (unknown >= 3) return null;
        await sleep(500);
      }
      return null;
    },
    async cancelIndex(jobId) {
      const r = await send({ kind: "indexCancel", jobId }).catch(() => null);
      return r?.ok === true && r.status === "cancel" && r.jobId === jobId && CANCEL_OUTCOMES.includes(r.outcome)
        ? { outcome: r.outcome }
        : null;
    },
  };
}

/**
 * One storage reading after a navigation, never throwing: { source, usageBytes, quotaBytes } or null when the driver could not read it
 * (a stopped worker, a rejected evaluate). undefined when the driver has no storage sampler at all (old drivers; the field is then absent).
 */
export async function softStorage(driver) {
  if (typeof driver.sampleStorage !== "function") return undefined;
  try {
    const r = await driver.sampleStorage();
    const ok =
      r !== null &&
      typeof r === "object" &&
      Number.isFinite(r.usageBytes) &&
      Number.isFinite(r.quotaBytes) &&
      typeof r.source === "string";
    return ok ? { source: r.source, usageBytes: r.usageBytes, quotaBytes: r.quotaBytes } : null;
  } catch {
    return null;
  }
}

// ---- runtime estimate and window plan -------------------------------------------------------------------------------------------

/** Estimated session length in minutes. An estimate from the constants above until a smoke run measures them. */
export function estimateMinutes(plan = PARAMS, est = ESTIMATE) {
  const maxOffset = Math.max(...plan.offsetsS);
  // Two samples are serial with the rest (the baseline and the last offset); the others overlap the wait.
  const perNav = est.perNavOverheadS + maxOffset + est.perSampleS * 2;
  return Math.round(((est.startupS + plan.navigations * perNav) / 60) * 10) / 10;
}

/** What the lane needs for one uninterrupted session: window and grace, honest about not fitting the 30 minute default. */
export function windowAdvice(estimate, defaultWindowMin = 30) {
  const windowMin = Math.ceil(estimate * 1.25 + 5);
  const graceMin = Math.ceil(Math.max(10, estimate * 0.15));
  return {
    estimateMin: estimate,
    fitsDefaultWindow: estimate + 10 <= defaultWindowMin,
    proposedWindowMin: windowMin,
    proposedGraceMin: graceMin,
    note:
      estimate + 10 <= defaultWindowMin
        ? "fits the default 30 minute window"
        : `does not fit the default ${defaultWindowMin} minute window: one uninterrupted session needs about ${windowMin} minutes plus ${graceMin} grace; chunking is not equivalent and is not offered`,
  };
}

// ---- small pure helpers -----------------------------------------------------------------------------------------------------------

/** sha256 over sorted "<path> <sha256>" lines: the build hash of the extension tree under test. */
export function treeHash(entries) {
  const lines = [...entries].sort((a, b) => (a.path < b.path ? -1 : 1)).map((e) => `${e.sha256}  ${e.path}`);
  return { treeSha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex"), fileCount: lines.length };
}

/** Parses `ps -axo pid=,ppid=` output into { pid, ppid } rows. */
export function parsePidRows(output) {
  return String(output)
    .split("\n")
    .flatMap((line) => {
      const m = /^\s*(\d+)\s+(\d+)/.exec(line);
      return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]) }];
    });
}

/** `root` and every transitive child. Used to terminate only the processes of our own browser. */
export function treeOf(rootPid, rows) {
  const out = [rootPid];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++)
    for (const r of rows) {
      if (r.ppid !== out[i] || seen.has(r.pid)) continue;
      seen.add(r.pid);
      out.push(r.pid);
    }
  return out;
}

/** Ports the harness must never touch (the campaign's own services and test browsers). */
export const FORBIDDEN_PORTS = [9333, 9339, 9340, 3333, 9350];

/**
 * Browser launch arguments. `--no-proxy-server` is load-bearing: --host-resolver-rules applies only to direct connections, so with a
 * system or PAC proxy the browser would send CONNECT github.com:443 to the proxy and, with --ignore-certificate-errors, accept any
 * certificate. With no proxy the resolver map is the whole story and every unmapped name fails to resolve.
 */
export function buildChromeArgs({ headed, profile, extDir, serverPort }) {
  // extDir === null is the no-extension control: every other flag is identical, only --load-extension is absent.
  const map = ["github.com", "api.github.com", "codeload.github.com"].map((h) => `MAP ${h} 127.0.0.1:${serverPort}`);
  return [
    ...(headed ? [] : ["--headless=new"]),
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    ...(extDir === null ? [] : [`--load-extension=${extDir}`]),
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--no-proxy-server",
    `--host-resolver-rules=${[...map, "MAP * ~NOTFOUND", "EXCLUDE 127.0.0.1"].join(", ")}`,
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
}

/**
 * Command line of productPathRun.mjs. Pure. `--no-extension` selects the control mode, `--extension-idle` the idle arm (extension loaded,
 * never asked to index); the two are exclusive. `--sample-storage` (default OFF in every mode) turns on the per-navigation storage reading. `--cancel` (OPT-IN, default off) is the cancel arm: it needs the extension indexing, so it excludes the other two. Throws on a malformed value.
 * Returns { plan, control, headed, out, navigations, maxMinutes } (out is null when --plan, which needs no output file).
 */
export function parseRunArgs(argv) {
  const opt = (k) => {
    const i = argv.indexOf(`--${k}`);
    return i < 0 ? null : (argv[i + 1] ?? null);
  };
  const has = (k) => argv.includes(`--${k}`);
  const navigations = Number(opt("navigations") ?? PARAMS.navigations);
  if (!Number.isInteger(navigations) || navigations < 1) throw new Error("--navigations must be a positive integer");
  const rawMax = opt("max-minutes");
  const maxMinutes =
    rawMax === null ? Math.ceil(estimateMinutes({ ...PARAMS, navigations }) * 1.5 + 5) : Number(rawMax);
  if (!Number.isFinite(maxMinutes) || maxMinutes <= 0) throw new Error("--max-minutes must be a positive number");
  const out = opt("out");
  if (!has("plan") && (out === null || out === "")) throw new Error("missing --out");
  if (has("no-extension") && has("extension-idle"))
    throw new Error("--no-extension and --extension-idle are mutually exclusive");
  if (has("cancel") && (has("no-extension") || has("extension-idle")))
    throw new Error(
      "--cancel needs the extension indexing: it cannot be combined with --no-extension or --extension-idle",
    );
  return {
    plan: has("plan"),
    control: has("no-extension"),
    extensionIdle: has("extension-idle"),
    sampleStorage: has("sample-storage"),
    cancel: has("cancel"),
    headed: has("headed"),
    out,
    navigations,
    maxMinutes,
  };
}

/** The mode flags as the measurement's provenance records them (always all three, so a reader never infers a default). */
export const modeProvenance = ({ control, extensionIdle, sampleStorage }) => ({
  control: control === true,
  extensionIdle: extensionIdle === true,
  sampleStorage: sampleStorage === true,
});

/** End-of-run egress statement from the fixture ledger: every request the server saw was a known kind. */
export function egressVerdict(ledger) {
  const unknown = ledger.unknown.length;
  return {
    unknownRequestsAtFixture: unknown,
    allFixtureRequestsKnown: unknown === 0,
    note: "requests that never reach the fixture (a name that failed to resolve) cannot be seen here; --no-proxy-server and the resolver map make them fail",
  };
}
