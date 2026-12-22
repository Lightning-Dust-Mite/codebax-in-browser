// Pure summary of a product-path CANCEL-arm session (productPathRun.mjs --cancel). No browser, no I/O.
//
// A navigation counts as a real cancellation only when ALL of these were observed: the product replied `acked` to indexCancel, the job
// then reached the terminal phase `cancelled`, the ack came within ackLimitMs, and the offscreen document (if the analyzer ever started
// one) was destroyed within releaseLimitMs of the terminal status. Everything is fail-closed: a missing record, an unseen terminal status,
// no offscreen document, or a job that had already finished is NOT_VERIFIED, never PASS; a measured violation is FAIL and wins over a gap.
// Parameters are PROPOSED and unratified (CIB-42 acceptance 3 and 4; founder item 17 for the growth side). The latency is what the driver
// measured around the CDP round trip, so it includes the harness hop: an upper bound on the product's own ack time.
import { CANCEL_PARAMS, PARAMS } from "./productPathLib.mjs";

export const CANCEL_LABEL =
  "proposed parameters (ack <= 250 ms, release <= 30 s after the terminal status), unratified; ack latency includes the CDP round trip";

const TERMINAL_OTHER = new Set(["complete", "partial", "failed"]);

/** Classifies one navigation record. Returns { cls, ... } with cls in cancelled | violation | gap. Pure. */
export function classifyNav(nav, { ackLimitMs, releaseLimitMs }) {
  const c = nav?.cancel;
  if (c === undefined || c === null)
    return { cls: "gap", why: "no cancel record (the arm did not run for this navigation)" };
  const phase = nav.terminal?.phase ?? null;
  if (c.outcome === "ack-timeout")
    return { cls: "violation", why: "ack-timeout: the product did not acknowledge the cancel" };
  if (c.outcome === "not-running")
    return {
      cls: "gap",
      why: "not-running: the job had already ended, so no cancellation was exercised",
      completedFirst: true,
    };
  if (c.outcome !== "acked")
    return { cls: "gap", why: `cancel outcome ${String(c.outcome)}: no acknowledgement observed` };
  // Measured violations first: a known late ack is a FAIL even when the terminal status was never seen (a gap must not hide it).
  if (typeof c.ackLatencyMs !== "number" || !Number.isFinite(c.ackLatencyMs) || c.ackLatencyMs < 0)
    return { cls: "gap", invalid: true, why: `invalid ack latency ${String(c.ackLatencyMs)}` };
  if (c.ackLatencyMs > ackLimitMs)
    return { cls: "violation", why: `ack took ${c.ackLatencyMs} ms, above ${ackLimitMs} ms`, late: true };
  if (TERMINAL_OTHER.has(phase)) return { cls: "violation", why: `acked but the job ended ${phase}, not cancelled` };
  if (phase === null) return { cls: "gap", why: "acked but no terminal status observed" };
  if (phase !== "cancelled") return { cls: "gap", why: `acked, unrecognised terminal phase ${String(phase)}` };
  const o = nav.offscreen ?? {};
  if (o.createdMs === null || o.createdMs === undefined)
    return { cls: "gap", why: "no offscreen document observed, so release was not measured" };
  if (o.released !== true)
    return {
      cls: "violation",
      why: "offscreen document created and never seen released after cancel",
      notReleased: true,
    };
  // releaseMs is destroyed minus the polled terminal status and can be negative (destroyed before the poll saw the terminal); that is real.
  if (typeof o.releaseMs !== "number" || !Number.isFinite(o.releaseMs))
    return { cls: "gap", invalid: true, why: `invalid release time ${String(o.releaseMs)}` };
  if (o.releaseMs > releaseLimitMs)
    return {
      cls: "violation",
      why: `offscreen released ${o.releaseMs} ms after the terminal status, above ${releaseLimitMs} ms`,
      lateRelease: true,
    };
  return { cls: "cancelled" };
}

/**
 * Aggregates a whole session. `expected` (default: the session plan's navigation count) must be a positive integer, and the records must
 * cover exactly navigations 1..expected, each once: a missing, duplicate, out-of-range or non-integer navigation id is NOT_VERIFIED, so 99
 * distinct observations can never stand in for 100. A short or aborted session is NOT_VERIFIED too.
 * Returns { verdict, reasons, counts, label, parametersRatified: false }.
 */
export function summariseCancel(session, params = {}) {
  const ackLimitMs = params.ackLimitMs ?? CANCEL_PARAMS.ackLimitMs;
  const releaseLimitMs = params.releaseLimitMs ?? session?.plan?.releaseLimitMs ?? PARAMS.releaseLimitMs;
  // No fallback to a default count: a missing or null planned count must not let any number of records pass.
  const expected = params.expected ?? session?.plan?.navigations;
  const navs = Array.isArray(session?.navs) ? session.navs : [];
  const counts = {
    expected,
    navigations: navs.length,
    missing: 0,
    duplicate: 0,
    outOfRange: 0,
    invalidTiming: 0,
    cancelled: 0,
    completedBeforeCancel: 0,
    ackTimeout: 0,
    ackLate: 0,
    endedNotCancelled: 0,
    notReleased: 0,
    releasedLate: 0,
    unobserved: 0,
    maxAckLatencyMs: null,
  };
  const violations = [];
  const gaps = [];
  const plannedOk = Number.isInteger(expected) && expected >= 1;
  if (!plannedOk) gaps.push(`invalid planned navigation count ${String(expected)}`);
  const seen = new Set();
  for (const n of navs) {
    const id = n?.nav;
    if (!plannedOk || !Number.isInteger(id) || id < 1 || id > expected) {
      counts.outOfRange += 1;
      gaps.push(`navigation id ${String(id)} is not an integer in 1..${String(expected)}`);
      continue;
    }
    if (seen.has(id)) {
      counts.duplicate += 1;
      gaps.push(`navigation ${id} appears more than once`);
      continue;
    }
    seen.add(id);
    const r = classifyNav(n, { ackLimitMs, releaseLimitMs });
    const lat = n?.cancel?.ackLatencyMs;
    if (typeof lat === "number" && Number.isFinite(lat) && lat >= 0)
      counts.maxAckLatencyMs = counts.maxAckLatencyMs === null ? lat : Math.max(counts.maxAckLatencyMs, lat);
    if (r.cls === "cancelled") counts.cancelled += 1;
    else if (r.cls === "violation") {
      violations.push(`nav ${id}: ${r.why}`);
      if (n?.cancel?.outcome === "ack-timeout") counts.ackTimeout += 1;
      else if (r.late) counts.ackLate += 1;
      else if (r.notReleased) counts.notReleased += 1;
      else if (r.lateRelease) counts.releasedLate += 1;
      else counts.endedNotCancelled += 1;
    } else {
      gaps.push(`nav ${id}: ${r.why}`);
      if (r.completedFirst) counts.completedBeforeCancel += 1;
      else if (r.invalid) counts.invalidTiming += 1;
      else counts.unobserved += 1;
    }
  }
  if (plannedOk) {
    counts.missing = expected - seen.size;
    if (counts.missing > 0) gaps.push(`${counts.missing} of ${expected} planned navigations have no valid record`);
  }
  if (session?.outcome !== "complete") gaps.push(`session outcome ${String(session?.outcome)}, not complete`);
  if (session?.provenance?.cancel !== true) gaps.push("not a cancel-arm session (provenance.cancel is not true)");
  const verdict = violations.length > 0 ? "FAIL" : gaps.length > 0 ? "NOT_VERIFIED" : "PASS";
  const cap = (xs) => (xs.length > 10 ? [...xs.slice(0, 10), `... and ${xs.length - 10} more`] : xs);
  return {
    verdict,
    reasons: cap([...violations, ...gaps]),
    counts,
    label: CANCEL_LABEL,
    parametersRatified: false,
    limits: { ackLimitMs, releaseLimitMs },
  };
}
