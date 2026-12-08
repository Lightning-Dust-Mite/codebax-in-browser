// Scheduler and state logic of the resumable cold-click runner (CIB-143). Pure: no browser, no network, no timers. The clock and the
// rate-limit reading are arguments, so every decision is unit-tested with a mock clock (coldClickSchedule.test.mjs). The live driver is
// coldClickRunner.mjs; it only asks this module what to do next and records what happened.
//
// Why a scheduler: the extension spends 3 to 4 anonymous api.github.com calls on every cold lookup, the unauthenticated limit is 60 per
// hour per IP, and a ServiceWorker.stopWorker resets the extension's own in-memory 55/h budget. The extension therefore does not protect
// the IP quota under this protocol; this module does, by checking the quota before every run and sleeping to the reset otherwise.

import fs from "node:fs";
import path from "node:path";

export const ANON_LIMIT = 60;
export const HOUR_MS = 3_600_000;
/** Founder protocol conditions (founder_decisions_2026_12_08b, cold_click). */
export const PROTOCOL = Object.freeze({ cpuThrottle: 4, minRuns: 200, thresholdMs: 100 });
/** Ports owned by other sessions; the runner refuses them whatever the caller passes. */
export const FORBIDDEN_PORTS = Object.freeze([9333, 9339, 9340, 3333, 9350]);
/** Reply statuses that are a real answer of the product (a shard served). Everything else is not a latency. */
export const SERVED_STATUSES = Object.freeze(["indexed", "partial"]);
export const STATE_SCHEMA = 1;

export const DEFAULT_CONFIG = Object.freeze({
  /** Calls kept unspent in every window (the extension's own ceiling is 55 of 60). */
  reserve: 5,
  /** Calls one run may spend at most; measured (README). A larger delta marks the run contaminated. */
  maxCostPerRun: 4,
  /** Runs per browser launch. */
  maxBatch: 10,
  /** Sleep past the reset so the new window has begun. */
  resetSlackMs: 5_000,
  /** Halt (BLOCKED) after this many invalid runs in a row: no answer is not a measurement. */
  maxConsecutiveInvalid: 5,
  /** Re-read delay when the reset time has passed but the reading still shows too little quota. */
  recheckMs: 30_000,
});

/** Percentile by nearest rank, as `benchmarks/mvp1/v1h/stats.mjs` (p in 0..100). */
export function nearestRank(values, p) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(1, Math.ceil((p / 100) * s.length)) - 1];
}

/**
 * Schedule at a measured cost. Windows are fixed (they end at x-ratelimit-reset), so `runsPerWindow` is what fits above the reserve and the
 * wait is one full hour per extra window at worst. `perRunMs` is the harness time of one run (navigation, settle, lookup), counted once.
 */
export function planWindows({ costPerRun, runs, limit = ANON_LIMIT, reserve = DEFAULT_CONFIG.reserve, perRunMs = 0 }) {
  if (!(costPerRun > 0)) throw new Error("costPerRun must be positive");
  const runsPerWindow = Math.floor((limit - reserve) / costPerRun);
  if (runsPerWindow < 1) throw new Error("one run does not fit a window");
  const windows = Math.ceil(runs / runsPerWindow);
  const lastWindowRuns = runs - (windows - 1) * runsPerWindow;
  return {
    costPerRun,
    runsPerWindow,
    windows,
    minWallClockMs: (windows - 1) * HOUR_MS + lastWindowRuns * perRunMs,
    callsTotal: runs * costPerRun,
  };
}

/** `resources.core` (or the legacy `rate`) of GET /rate_limit; `resetMs` is epoch ms. Null when the shape is not usable. */
export function parseRateLimit(json) {
  const core = json?.resources?.core ?? json?.rate;
  if (!core || !Number.isFinite(core.remaining) || !Number.isFinite(core.limit) || !Number.isFinite(core.reset))
    return null;
  return {
    limit: core.limit,
    remaining: core.remaining,
    used: core.used ?? core.limit - core.remaining,
    resetMs: core.reset * 1000,
  };
}

/** How many runs of `cost` calls fit now, keeping `reserve` unspent. */
export function affordable(rate, cfg = DEFAULT_CONFIG, cost = cfg.maxCostPerRun) {
  return Math.max(0, Math.floor((rate.remaining - cfg.reserve) / cost));
}

export function newState({ target, config = {}, tags = {} }) {
  if (!Number.isInteger(target?.runs) || target.runs < 1) throw new Error("target.runs must be a positive integer");
  return {
    schema: STATE_SCHEMA,
    createdAtMs: null,
    target: { runs: target.runs },
    config: { ...DEFAULT_CONFIG, ...config },
    tags,
    runs: [],
    consecutiveInvalid: 0,
    halted: null,
  };
}

/** Why a run is not a valid cold sample, or null. Contamination is a cost problem, not a latency one, and is flagged separately. */
export function invalidReason(run) {
  if (run.fixtureSubstitution) return "fixture-substitution";
  if (run.cpuThrottle !== PROTOCOL.cpuThrottle) return `cpu-throttle-${run.cpuThrottle}`;
  if (run.workerStoppedBefore !== true) return "worker-not-cold";
  // A stray trusted pointer (the real cursor, a layout-triggered synthetic move) can load lazy.js and prime BEFORE the measured lookup: warm sample.
  if (run.prePrimed) return "pre-primed";
  if (run.visibility !== undefined && run.visibility !== "visible") return "page-hidden";
  const r = run.reply;
  if (r?.ok !== true) return `reply-${r?.reason ?? "none"}`;
  if (!SERVED_STATUSES.includes(r.status)) return `status-${r.status}`;
  if (!Number.isFinite(run.ms)) return "no-latency";
  return null;
}

/** Calls attributed to the run: the `core.used` delta, or null when the window rolled over (negative) or a reading is missing. */
export function runCost(run) {
  const a = run.quotaBefore?.used;
  const b = run.quotaAfter?.used;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return b - a;
}

export function appendRun(state, run, nowMs) {
  const reason = invalidReason(run);
  const cost = runCost(run);
  const rec = {
    ...run,
    seq: state.runs.length + 1,
    atMs: nowMs,
    valid: reason === null,
    invalidReason: reason,
    cost,
    contaminated: cost !== null && cost > state.config.maxCostPerRun,
  };
  return {
    ...state,
    runs: [...state.runs, rec],
    consecutiveInvalid: rec.valid ? 0 : state.consecutiveInvalid + 1,
  };
}

export const validRuns = (state) => state.runs.filter((r) => r.valid);

/**
 * Next step. Returns one of:
 *   { action: "done" }                       target reached with valid runs
 *   { action: "halt", reason }               stop and report (BLOCKED), do not retry
 *   { action: "sleep", untilMs, reason }     not enough quota; wake at the reset
 *   { action: "run", runs }                  how many runs may start now (re-check the quota before each one)
 */
export function decideNext(state, rate, nowMs) {
  const cfg = state.config;
  const left = state.target.runs - validRuns(state).length;
  if (left <= 0) return { action: "done" };
  if (state.halted) return { action: "halt", reason: state.halted };
  if (state.consecutiveInvalid >= cfg.maxConsecutiveInvalid)
    return {
      action: "halt",
      reason: `${state.consecutiveInvalid} invalid runs in a row (last: ${state.runs.at(-1)?.invalidReason})`,
    };
  if (rate === null) return { action: "halt", reason: "rate limit unreadable; refusing to spend quota blind" };
  const fit = affordable(rate, cfg);
  if (fit >= 1) return { action: "run", runs: Math.min(fit, cfg.maxBatch, left) };
  if (rate.resetMs > nowMs)
    return {
      action: "sleep",
      untilMs: rate.resetMs + cfg.resetSlackMs,
      reason: `remaining ${rate.remaining}, reserve ${cfg.reserve}`,
    };
  return {
    action: "sleep",
    untilMs: nowMs + cfg.recheckMs,
    reason: "reset time passed but the reading still shows too little quota; re-reading",
  };
}

/** Pins every conclusion to what produced it. `cold` = valid runs only. */
export function summarize(state) {
  const valid = validRuns(state);
  const ms = valid.map((r) => r.ms);
  const p95 = nearestRank(ms, 95);
  const max = ms.length ? Math.max(...ms) : null;
  const invalid = {};
  for (const r of state.runs.filter((x) => !x.valid)) invalid[r.invalidReason] = (invalid[r.invalidReason] ?? 0) + 1;
  const costs = {};
  for (const r of state.runs) {
    if (r.cost === null || r.contaminated) continue;
    costs[r.cell] = [...(costs[r.cell] ?? []), r.cost];
  }
  const complete = valid.length >= state.target.runs && valid.length >= PROTOCOL.minRuns;
  return {
    attempted: state.runs.length,
    valid: valid.length,
    invalid,
    contaminated: state.runs.filter((r) => r.contaminated).length,
    latencyMs: {
      n: ms.length,
      p50: nearestRank(ms, 50),
      p95,
      max,
      overThreshold: ms.filter((v) => v > PROTOCOL.thresholdMs).length,
    },
    costByCell: Object.fromEntries(
      Object.entries(costs).map(([k, v]) => [
        k,
        { n: v.length, min: Math.min(...v), max: Math.max(...v), mean: v.reduce((a, b) => a + b, 0) / v.length },
      ]),
    ),
    // PARTIAL until the target is met with valid runs; only then is the criterion judged, and never from fewer than 200 valid runs.
    status: complete ? "COMPLETE" : "PARTIAL",
    meetsP95AndMax: complete ? p95 <= PROTOCOL.thresholdMs && max <= PROTOCOL.thresholdMs : null,
    criterion: `P95 and max <= ${PROTOCOL.thresholdMs} ms over >= ${PROTOCOL.minRuns} valid cold runs; null = not decidable`,
  };
}

/** Fixture substitution is refused: any sign of a host-resolver rule, request interception on github.com, or a loopback document. */
export function fixtureProblems({
  chromeArgs = [],
  fetchEnabledOnGithub = false,
  documentRemoteIp = null,
  port = null,
}) {
  const out = [];
  if (chromeArgs.some((a) => /^--host-resolver-rules|^--ignore-certificate-errors|^--proxy-server/.test(a)))
    out.push("resolver/proxy/cert override in the Chrome arguments");
  if (fetchEnabledOnGithub) out.push("request interception (Fetch.enable) on github.com");
  if (documentRemoteIp !== null && /^(127\.|::1$|\[::1\]|0\.0\.0\.0|localhost)/.test(documentRemoteIp))
    out.push(`document served from loopback (${documentRemoteIp})`);
  if (documentRemoteIp === null) out.push("document remote IP not observed");
  if (FORBIDDEN_PORTS.includes(port)) out.push(`port ${port} belongs to another session`);
  return out;
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function loadState(file) {
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (state.schema !== STATE_SCHEMA || !Array.isArray(state.runs) || !state.target || !state.config)
    throw new Error(`${file}: not a cold-click state (schema ${STATE_SCHEMA})`);
  return state;
}
