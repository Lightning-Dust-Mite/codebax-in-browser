// Pure helpers of the CIB-30 real-Chromium quota/eviction run (storeQuotaRun.mjs). No I/O, so node:test covers them without a browser
// (storeQuota.test.mjs).

/** Ports the harness must never use or touch (other sessions' browsers and servers). */
export const FORBIDDEN_PORTS = [9333, 9339, 9340, 3333, 9350];
export const isForbiddenPort = (port) => FORBIDDEN_PORTS.includes(Number(port));

/** The ticket's lookup goal: P95 of a store lookup at most this many milliseconds. */
export const LOOKUP_GOAL_MS = 1;

/** `--out <path>` is required. Anything else is refused so a typo cannot silently run with defaults. */
export function parseArgs(argv) {
  const out = { out: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && i + 1 < argv.length) out.out = argv[++i];
    else if (argv[i] === "--arm" && i + 1 < argv.length && ARMS.includes(argv[i + 1])) out.arm = argv[++i];
    else throw new Error(`unknown or incomplete argument: ${argv[i]}`);
  }
  if (out.out === undefined || out.out === "")
    throw new Error(
      "usage: storeQuotaRun.mjs --out <results.json> [--arm awaited|deferred|deferred-contended|both|all]",
    );
  return out;
}

/** Nearest-rank percentile (p in 0..100) of a non-empty list of numbers. */
export function percentile(values, p) {
  if (values.length === 0) throw new Error("percentile of an empty sample");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

/**
 * P50/P95/P99 of one latency sample (milliseconds), reported against the goal. The goal verdict is NEVER PASS from this run: it is one
 * headless browser on one machine, so the number is measured and the goal stays NOT_VERIFIED (`observedWithinGoal` is data, not a verdict).
 */
export function latencyReport(samplesMs, goalMs = LOOKUP_GOAL_MS) {
  const p95 = percentile(samplesMs, 95);
  return {
    status: "MEASURED",
    n: samplesMs.length,
    p50Ms: percentile(samplesMs, 50),
    p95Ms: p95,
    p99Ms: percentile(samplesMs, 99),
    maxMs: Math.max(...samplesMs),
    goalP95Ms: goalMs,
    observedWithinGoal: p95 <= goalMs,
    goalVerdict: "NOT_VERIFIED",
    goalNote: "single headless Chrome run on one machine; reported, not an acceptance verdict",
  };
}

/**
 * Eviction order the store must follow: least recently used first (ties by id), pinned snapshots never. `entries` are
 * `{ id, lastUsed }`; the result is the ids in the order they may be evicted.
 */
export function expectedEvictionOrder(entries, pinnedIds = []) {
  const pinned = new Set(pinnedIds);
  return entries
    .filter((e) => !pinned.has(e.id))
    .sort((a, b) => a.lastUsed - b.lastUsed || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e) => e.id);
}

/** Did the observed eviction sequence follow the expected LRU order (a prefix of it, no pinned id, no repeat)? */
export function checkEvictionOrder(expected, observed, pinnedIds = []) {
  const pinned = new Set(pinnedIds);
  const pinnedHit = observed.filter((id) => pinned.has(id));
  const prefix = expected.slice(0, observed.length);
  const inOrder = observed.length === prefix.length && observed.every((id, i) => id === prefix[i]);
  return {
    pass: inOrder && pinnedHit.length === 0,
    detail: inOrder
      ? pinnedHit.length === 0
        ? `${observed.length} evictions, all in LRU order, none pinned`
        : `pinned snapshot evicted: ${pinnedHit.join(",")}`
      : `observed ${JSON.stringify(observed)} is not the LRU prefix ${JSON.stringify(prefix)}`,
  };
}

/**
 * Ids that left the store between two listings, in no particular order (the caller orders them by the put that evicted them).
 */
export function removedIds(before, after) {
  const kept = new Set(after);
  return before.filter((id) => !kept.has(id));
}

/**
 * Integrity of a raw dump of the database ({ manifests: [{id,state,shardCount}], shardCounts: {id: n} }): every published manifest has all
 * its shards, no "writing" record is left, no shard belongs to a snapshot without a manifest. Returns the list of problems (empty = intact).
 */
export function integrityProblems(raw) {
  const problems = [];
  const ids = new Set(raw.manifests.map((m) => m.id));
  for (const m of raw.manifests) {
    if (m.state === "writing") problems.push(`writing record left: ${m.id}`);
    else if ((raw.shardCounts[m.id] ?? 0) !== m.shardCount)
      problems.push(`${m.id}: ${raw.shardCounts[m.id] ?? 0} shards stored, manifest says ${m.shardCount}`);
  }
  for (const id of Object.keys(raw.shardCounts))
    if (!ids.has(id)) problems.push(`orphan shards without a manifest: ${id}`);
  return problems;
}

/**
 * The A/B arms of the LRU-touch timing (`--arm`). "awaited" and "deferred" (flush before each iteration: a best case) are interleaved
 * iteration by iteration by "both"; "deferred-contended" runs sequential lookups with no inter-iteration flush (the production shape).
 * "both" and "all" run all three; "all" is the default of the runner. How to read them: see `timeSplit` in storeQuotaEntry.ts.txt.
 */
export const ARMS = ["awaited", "deferred", "deferred-contended", "both", "all"];
/** Sample arm name to the key it is reported under in `split`. */
const ARM_KEYS = { awaited: "awaited", deferred: "deferred", "deferred-contended": "deferredContended" };

/**
 * Per-arm split of `timeSplit` samples (`{arm, readMs, touchMs, totalMs}`): for each arm present, the latency of the caller-visible total,
 * of the readonly read alone and of the touch portion alone. Same MEASURED/NOT_VERIFIED rules as `latencyReport`: data, never a verdict.
 */
export function splitReport(samples, goalMs = LOOKUP_GOAL_MS) {
  const byArm = {};
  for (const [arm, key] of Object.entries(ARM_KEYS)) {
    const xs = samples.filter((s) => s.arm === arm);
    if (xs.length === 0) continue;
    byArm[key] = {
      total: latencyReport(
        xs.map((s) => s.totalMs),
        goalMs,
      ),
      read: latencyReport(
        xs.map((s) => s.readMs),
        goalMs,
      ),
      touch: latencyReport(
        xs.map((s) => s.touchMs),
        goalMs,
      ),
    };
  }
  return byArm;
}

export const assertion = (id, pass, detail, extra = {}) => ({ id, status: pass ? "PASS" : "FAIL", detail, ...extra });

/** One run result. `outcome` says whether every scenario ran to its end; `verdict` is PASS only when every assertion passed. */
export function summarize({ assertions, scenarioErrors }) {
  const complete = scenarioErrors.length === 0;
  const failed = assertions.filter((a) => a.status === "FAIL");
  return {
    outcome: complete ? "complete" : "incomplete",
    verdict: complete && failed.length === 0 ? "PASS" : "FAIL",
    passed: assertions.length - failed.length,
    failed: failed.length,
  };
}
