// G2 runner policy tests with injected browser and network (no browser, no network): infrastructure failures are BLOCKED and retried a
// bounded number of times, product observations are never retried, the preflight refuses below the rate-limit budget.
import assert from "node:assert/strict";
import test from "node:test";
import { FORBIDDEN_PORTS, MIN_RATE_LIMIT_PER_FLOW, preflight, runG2 } from "./g2.mjs";

const quiet = { log: () => {}, backoffMs: 0 };
const okPre = async () => ({ ok: true, remaining: 60 });
const res = (status, body) => async () => ({ status, json: async () => body });

test("preflight: reachable with budget passes; low budget, HTTP error and unreachable are refusals with a reason", async () => {
  const body = (remaining) => ({ resources: { core: { remaining, reset: 1_800_000_000 } } });
  assert.equal((await preflight(3, res(200, body(60)))).ok, true);
  const low = await preflight(3, res(200, body(3 * MIN_RATE_LIMIT_PER_FLOW - 1)));
  assert.equal(low.ok, false);
  assert.match(low.reason, /rate limit/);
  assert.match((await preflight(1, res(503, {}))).reason, /HTTP 503/);
  assert.match((await preflight(1, async () => Promise.reject(new Error("ENOTFOUND")))).reason, /not reachable/);
});

test("a refused preflight blocks every flow and starts no browser", async () => {
  let started = 0;
  const r = await runG2({
    modes: ["direct", "dismiss"],
    preflightImpl: async () => ({ ok: false, reason: "rate limit: 0 left" }),
    liveFlowImpl: async () => {
      started++;
      return {};
    },
    ...quiet,
  });
  assert.equal(started, 0);
  assert.deepEqual(Object.keys(r.flows), ["direct", "dismiss"]);
  assert.match(r.flows.direct.blocked, /rate limit/);
});

test("a retryable infrastructure failure is retried once, then reported BLOCKED", async () => {
  let calls = 0;
  const r = await runG2({
    modes: ["direct"],
    retries: 1,
    preflightImpl: okPre,
    liveFlowImpl: async () => {
      calls++;
      return { blocked: "page did not load", retryable: true };
    },
    ...quiet,
  });
  assert.equal(calls, 2);
  assert.equal(r.flows.direct.blocked, "page did not load");
});

test("infrastructure that clears on the retry yields the observed flow", async () => {
  let calls = 0;
  const flow = { offer: [] };
  const r = await runG2({
    modes: ["direct"],
    retries: 2,
    preflightImpl: okPre,
    liveFlowImpl: async () => (++calls < 2 ? { blocked: "x", retryable: true } : { flow, shots: ["a.png"] }),
    ...quiet,
  });
  assert.equal(calls, 2);
  assert.equal(r.flows.direct, flow);
  assert.deepEqual(r.screenshots.direct, ["a.png"]);
});

test("a non-retryable BLOCKED (rate limit) and an observed product failure are never retried", async () => {
  let calls = 0;
  await runG2({
    modes: ["direct"],
    retries: 3,
    preflightImpl: okPre,
    liveFlowImpl: async () => {
      calls++;
      return { blocked: "rate limit: 0 left", retryable: false };
    },
    ...quiet,
  });
  assert.equal(calls, 1);
  calls = 0;
  const r = await runG2({
    modes: ["direct"],
    retries: 3,
    preflightImpl: okPre,
    liveFlowImpl: async () => {
      calls++;
      return { flow: { offer: null }, shots: [], error: "live DOM drift" };
    },
    ...quiet,
  });
  assert.equal(calls, 1);
  assert.ok(r.notes.some((n) => /live DOM drift/.test(n)));
});

test("other sessions' debugging ports are forbidden", () => {
  assert.ok(FORBIDDEN_PORTS.has(9333) && FORBIDDEN_PORTS.has(9339) && FORBIDDEN_PORTS.has(9340));
});
