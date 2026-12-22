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
  if (phase === null) return { cls: "gap", why: "acked but no terminal status observed" };
  if (TERMINAL_OTHER.has(phase)) return { cls: "violation", why: `acked but the job ended ${phase}, not cancelled` };
  if (phase !== "cancelled") return { cls: "gap", why: `acked, unrecognised terminal phase ${String(phase)}` };
  if (typeof c.ackLatencyMs !== "number" || !Number.isFinite(c.ackLatencyMs))
    return { cls: "gap", why: "ack latency not measured" };
  if (c.ackLatencyMs > ackLimitMs)
    return { cls: "violation", why: `ack took ${c.ackLatencyMs} ms, above ${ackLimitMs} ms`, late: true };
  const o = nav.offscreen ?? {};
  if (o.createdMs === null || o.createdMs === undefined)
    return { cls: "gap", why: "no offscreen document observed, so release was not measured" };
  if (o.released !== true || typeof o.releaseMs !== "number")
    return {
      cls: "violation",
      why: "offscreen document created and never seen released after cancel",
      notReleased: true,
    };
  if (o.releaseMs > releaseLimitMs)
    return {
      cls: "violation",
      why: `offscreen released ${o.releaseMs} ms after the terminal status, above ${releaseLimitMs} ms`,
      lateRelease: true,
    };
  return { cls: "cancelled" };
}

/**
 * Aggregates a whole session. `expected` defaults to the session plan's navigation count; a short or aborted session is NOT_VERIFIED.
 * Returns { verdict, reasons, counts, label, parametersRatified: false }.
 */
export function summariseCancel(session, params = {}) {
  const ackLimitMs = params.ackLimitMs ?? CANCEL_PARAMS.ackLimitMs;
  const releaseLimitMs = params.releaseLimitMs ?? session?.plan?.releaseLimitMs ?? PARAMS.releaseLimitMs;
  const expected = params.expected ?? session?.plan?.navigations ?? PARAMS.navigations;
  const navs = Array.isArray(session?.navs) ? session.navs : [];
  const counts = {
    expected,
    navigations: navs.length,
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
  for (const n of navs) {
    const r = classifyNav(n, { ackLimitMs, releaseLimitMs });
    const lat = n?.cancel?.ackLatencyMs;
    if (typeof lat === "number" && Number.isFinite(lat))
      counts.maxAckLatencyMs = counts.maxAckLatencyMs === null ? lat : Math.max(counts.maxAckLatencyMs, lat);
    if (r.cls === "cancelled") counts.cancelled += 1;
    else if (r.cls === "violation") {
      violations.push(`nav ${n?.nav}: ${r.why}`);
      if (n?.cancel?.outcome === "ack-timeout") counts.ackTimeout += 1;
      else if (r.late) counts.ackLate += 1;
      else if (r.notReleased) counts.notReleased += 1;
      else if (r.lateRelease) counts.releasedLate += 1;
      else counts.endedNotCancelled += 1;
    } else {
      gaps.push(`nav ${n?.nav}: ${r.why}`);
      if (r.completedFirst) counts.completedBeforeCancel += 1;
      else counts.unobserved += 1;
    }
  }
  if (navs.length < expected) gaps.push(`only ${navs.length} of ${expected} navigations present`);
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
