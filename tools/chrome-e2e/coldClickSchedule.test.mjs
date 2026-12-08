import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  affordable,
  appendRun,
  decideNext,
  fixtureProblems,
  HOUR_MS,
  loadState,
  nearestRank,
  newState,
  parseRateLimit,
  planWindows,
  runCost,
  saveState,
  summarize,
} from "./coldClickSchedule.mjs";

const T0 = 1_800_000_000_000;
const rate = (remaining, resetMs = T0 + 1_800_000) => ({ limit: 60, remaining, used: 60 - remaining, resetMs });
const good = (ms, used0 = 0, cost = 4, extra = {}) => ({
  cell: "sha",
  ms,
  cpuThrottle: 4,
  workerStoppedBefore: true,
  reply: { ok: true, status: "indexed" },
  quotaBefore: { used: used0 },
  quotaAfter: { used: used0 + cost },
  ...extra,
});

test("planWindows: 200 runs at 4 calls with a reserve of 5 is 13 runs per window and 16 windows", () => {
  const p = planWindows({ costPerRun: 4, runs: 200, perRunMs: 30_000 });
  assert.equal(p.runsPerWindow, 13);
  assert.equal(p.windows, 16);
  assert.equal(p.minWallClockMs, 15 * HOUR_MS + 5 * 30_000);
  assert.equal(p.callsTotal, 800);
});

test("planWindows: cost 3 gives 18 per window and 12 windows; a run that cannot fit is refused", () => {
  assert.equal(planWindows({ costPerRun: 3, runs: 200 }).runsPerWindow, 18);
  assert.equal(planWindows({ costPerRun: 3, runs: 200 }).windows, 12);
  assert.throws(() => planWindows({ costPerRun: 60, runs: 1 }), /does not fit/);
  assert.throws(() => planWindows({ costPerRun: 0, runs: 1 }), /positive/);
});

test("parseRateLimit reads resources.core, converts reset to ms, and rejects unusable shapes", () => {
  const r = parseRateLimit({ resources: { core: { limit: 60, remaining: 41, used: 19, reset: 1_800_000_100 } } });
  assert.deepEqual(r, { limit: 60, remaining: 41, used: 19, resetMs: 1_800_000_100_000 });
  assert.equal(parseRateLimit({ resources: {} }), null);
  assert.equal(parseRateLimit(null), null);
});

test("affordable keeps the reserve unspent", () => {
  assert.equal(affordable(rate(60)), 13);
  assert.equal(affordable(rate(9)), 1);
  assert.equal(affordable(rate(8)), 0);
  assert.equal(affordable(rate(0)), 0);
});

test("decideNext: runs what fits, capped by the batch size and by the runs left", () => {
  const s = newState({ target: { runs: 200 } });
  assert.deepEqual(decideNext(s, rate(60), T0), { action: "run", runs: 10 });
  assert.deepEqual(decideNext(s, rate(21), T0), { action: "run", runs: 4 });
  const near = newState({ target: { runs: 2 } });
  assert.deepEqual(decideNext(near, rate(60), T0), { action: "run", runs: 2 });
});

test("decideNext: with too little quota it sleeps to the reset plus slack, never before it", () => {
  const s = newState({ target: { runs: 200 } });
  const d = decideNext(s, rate(6, T0 + 600_000), T0);
  assert.equal(d.action, "sleep");
  assert.equal(d.untilMs, T0 + 600_000 + s.config.resetSlackMs);
});

test("decideNext: a reset time in the past with low quota re-reads soon instead of spinning or spending", () => {
  const s = newState({ target: { runs: 200 } });
  const d = decideNext(s, rate(2, T0 - 1), T0);
  assert.equal(d.action, "sleep");
  assert.equal(d.untilMs, T0 + s.config.recheckMs);
});

test("decideNext: an unreadable rate limit halts (no blind spending)", () => {
  assert.equal(decideNext(newState({ target: { runs: 5 } }), null, T0).action, "halt");
});

test("decideNext: done only when the target is met with VALID runs", () => {
  let s = newState({ target: { runs: 2 } });
  s = appendRun(s, good(50), T0);
  s = appendRun(s, { ...good(60), reply: { ok: false, reason: "rate-limited" } }, T0);
  assert.equal(decideNext(s, rate(60), T0).action, "run");
  s = appendRun(s, good(70), T0);
  assert.equal(decideNext(s, rate(60), T0).action, "done");
});

test("negative control: a rate-limited or too-many-requests reply is invalid, never a latency", () => {
  let s = newState({ target: { runs: 3 } });
  s = appendRun(s, { ...good(5), reply: { ok: false, reason: "rate-limited" } }, T0);
  s = appendRun(s, { ...good(6), reply: { ok: false, reason: "too-many-requests" } }, T0);
  s = appendRun(s, { ...good(7), reply: { ok: true, status: "unindexed" } }, T0);
  assert.deepEqual(
    s.runs.map((r) => r.invalidReason),
    ["reply-rate-limited", "reply-too-many-requests", "status-unindexed"],
  );
  assert.equal(summarize(s).latencyMs.n, 0);
});

test("negative control: a warm worker, a wrong throttle or a fixture substitution is not a cold sample", () => {
  let s = newState({ target: { runs: 3 } });
  s = appendRun(s, good(50, 0, 4, { workerStoppedBefore: false }), T0);
  s = appendRun(s, good(50, 0, 4, { cpuThrottle: 1 }), T0);
  s = appendRun(s, good(50, 0, 4, { fixtureSubstitution: true }), T0);
  s = appendRun(s, good(50, 0, 4, { prePrimed: true }), T0);
  s = appendRun(s, good(50, 0, 4, { visibility: "hidden" }), T0);
  assert.deepEqual(
    s.runs.map((r) => r.invalidReason),
    ["worker-not-cold", "cpu-throttle-1", "fixture-substitution", "pre-primed", "page-hidden"],
  );
});

test("decideNext halts after the configured number of invalid runs in a row, and a valid run resets the count", () => {
  let s = newState({ target: { runs: 50 }, config: { maxConsecutiveInvalid: 2 } });
  const bad = { ...good(1), reply: { ok: false, reason: "unavailable" } };
  s = appendRun(s, bad, T0);
  s = appendRun(s, good(10), T0);
  s = appendRun(s, bad, T0);
  assert.equal(decideNext(s, rate(60), T0).action, "run");
  s = appendRun(s, bad, T0);
  const d = decideNext(s, rate(60), T0);
  assert.equal(d.action, "halt");
  assert.match(d.reason, /2 invalid runs in a row/);
});

test("runCost is the used delta; a window roll-over or a missing reading gives null; more than the ceiling is contaminated", () => {
  assert.equal(runCost(good(1, 10, 4)), 4);
  assert.equal(runCost({ quotaBefore: { used: 30 }, quotaAfter: { used: 2 } }), null);
  assert.equal(runCost({}), null);
  let s = newState({ target: { runs: 5 } });
  s = appendRun(s, good(40, 0, 9), T0);
  assert.equal(s.runs[0].contaminated, true);
  assert.equal(s.runs[0].valid, true);
  assert.deepEqual(summarize(s).costByCell, {});
});

test("summarize: nearest-rank P50/P95/max over valid runs; PARTIAL below 200 valid runs and never judged", () => {
  let s = newState({ target: { runs: 200 } });
  for (let i = 1; i <= 20; i++) s = appendRun(s, good(i * 10, i * 4, 4), T0);
  const sum = summarize(s);
  assert.equal(sum.latencyMs.p50, 100);
  assert.equal(sum.latencyMs.p95, 190);
  assert.equal(sum.latencyMs.max, 200);
  assert.equal(sum.latencyMs.overThreshold, 10);
  assert.equal(sum.status, "PARTIAL");
  assert.equal(sum.meetsP95AndMax, null);
  assert.deepEqual(sum.costByCell.sha, { n: 20, min: 4, max: 4, mean: 4 });
});

test("summarize: COMPLETE with 200 valid runs judges P95 and max against 100 ms", () => {
  const run = (max) => {
    let s = newState({ target: { runs: 200 } });
    for (let i = 0; i < 200; i++) s = appendRun(s, good(i === 199 ? max : 80), T0);
    return summarize(s);
  };
  assert.equal(run(99).meetsP95AndMax, true);
  assert.equal(run(101).meetsP95AndMax, false);
  assert.equal(run(99).status, "COMPLETE");
});

test("a target below 200 can never be COMPLETE", () => {
  let s = newState({ target: { runs: 3 } });
  for (let i = 0; i < 3; i++) s = appendRun(s, good(10), T0);
  assert.equal(summarize(s).status, "PARTIAL");
});

test("nearestRank matches the v1h definition", () => {
  assert.equal(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(nearestRank([], 95), null);
});

test("fixtureProblems refuses resolver rules, interception, loopback documents, unobserved IPs and reserved ports", () => {
  assert.deepEqual(fixtureProblems({ documentRemoteIp: "140.82.112.3", port: 9411 }), []);
  assert.equal(
    fixtureProblems({ chromeArgs: ["--host-resolver-rules=MAP github.com 127.0.0.1"], documentRemoteIp: "1.2.3.4" })
      .length,
    1,
  );
  assert.equal(fixtureProblems({ fetchEnabledOnGithub: true, documentRemoteIp: "1.2.3.4" }).length, 1);
  assert.equal(fixtureProblems({ documentRemoteIp: "127.0.0.1" }).length, 1);
  assert.equal(fixtureProblems({ documentRemoteIp: null }).length, 1);
  for (const port of [9333, 9339, 9340, 3333, 9350])
    assert.equal(fixtureProblems({ documentRemoteIp: "1.2.3.4", port }).length, 1);
});

test("state round trip through a file is atomic and resumable; a foreign file is refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cold-click-state-"));
  try {
    const file = path.join(dir, "sub", "state.json");
    let s = newState({ target: { runs: 7 }, tags: { indexerRevision: "abc" } });
    s = appendRun(s, good(42), T0);
    saveState(file, s);
    assert.deepEqual(loadState(file), s);
    assert.equal(fs.readdirSync(path.dirname(file)).length, 1, "no temp file left behind");
    fs.writeFileSync(path.join(dir, "other.json"), JSON.stringify({ schema: 99 }));
    assert.throws(() => loadState(path.join(dir, "other.json")), /not a cold-click state/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("a full resume across two windows: sleep at the reset, then continue where the state left off", () => {
  let now = T0;
  let s = newState({ target: { runs: 30 } });
  const window1Reset = T0 + 1_000_000;
  let remaining = 60;
  let reset = window1Reset;
  let done = 0;
  for (let guard = 0; guard < 200 && decideNext(s, rate(remaining, reset), now).action !== "done"; guard++) {
    const d = decideNext(s, rate(remaining, reset), now);
    if (d.action === "sleep") {
      assert.ok(d.untilMs >= reset, "never wakes before the reset");
      now = d.untilMs;
      remaining = 60;
      reset = now + HOUR_MS;
      continue;
    }
    assert.equal(d.action, "run");
    for (let i = 0; i < d.runs && affordable(rate(remaining, reset)) >= 1; i++) {
      s = appendRun(s, good(50 + done, 60 - remaining, 4), now);
      remaining -= 4;
      done++;
    }
  }
  assert.equal(validRunsCount(s), 30);
  assert.ok(s.runs.every((r) => r.cost === 4));
});

const validRunsCount = (s) => s.runs.filter((r) => r.valid).length;
