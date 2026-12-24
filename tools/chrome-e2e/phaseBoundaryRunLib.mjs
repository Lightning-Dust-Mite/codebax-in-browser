// Pure helpers of the phase-boundary runner (phaseBoundaryRun.mjs). No browser, no clock, no I/O: the real effects are injected by the
// runner, fakes by phaseBoundaryRunLib.test.mjs. Nothing here is evidence by itself; it only shapes what the runner feeds into
// phaseBoundary.mjs and what it writes.
import { createHash } from "node:crypto";
import { ACTION_KINDS, BOUNDARY_PHASES } from "./phaseBoundary.mjs";
import { FORBIDDEN_PORTS } from "./productPathLib.mjs";

export const RUN_SCHEMA = "cbx-phase-boundary-run/1";
export const KINDS = Object.freeze(ACTION_KINDS.filter((k) => k !== "analyzer-kill"));
export const DEFAULTS = Object.freeze({
  reps: 3,
  holdDownloadMs: 600,
  pollMs: 15,
  maxRetries: 6,
  bulkMb: 0,
  killMaxPolls: 150,
  cancelMaxPolls: 600,
});

const intIn = (s, lo, hi, what) => {
  if (!/^\d+$/.test(String(s))) throw new Error(`${what} needs a whole number`);
  const n = Number(s);
  if (n < lo || n > hi) throw new Error(`${what} must be ${lo}..${hi}`);
  return n;
};

/** `--out <fresh path>` is required. Everything else is bounded; an unknown flag, a repeated flag or a bad value is refused. */
export function parseArgs(argv) {
  const out = {
    out: null,
    probe: false,
    headed: false,
    kinds: [...KINDS],
    boundaries: [...BOUNDARY_PHASES],
    ...DEFAULTS,
  };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (seen.has(a)) throw new Error(`${a} given twice`);
    seen.add(a);
    if (a === "--out") out.out = val();
    else if (a === "--probe") out.probe = true;
    else if (a === "--headed") out.headed = true;
    else if (a === "--reps") out.reps = intIn(val(), 1, 20, "--reps");
    else if (a === "--hold-download-ms") out.holdDownloadMs = intIn(val(), 0, 10_000, "--hold-download-ms");
    else if (a === "--bulk-mb") out.bulkMb = intIn(val(), 0, 256, "--bulk-mb");
    else if (a === "--poll-ms") out.pollMs = intIn(val(), 5, 1000, "--poll-ms");
    else if (a === "--max-retries") out.maxRetries = intIn(val(), 0, 50, "--max-retries");
    else if (a === "--kinds") {
      out.kinds = val().split(",");
      for (const k of out.kinds)
        if (!KINDS.includes(k)) throw new Error(`unknown kind ${k} (allowed: ${KINDS.join(", ")})`);
      if (new Set(out.kinds).size !== out.kinds.length) throw new Error("--kinds has a duplicate");
    } else if (a === "--boundaries") {
      out.boundaries = val().split(",");
      for (const b of out.boundaries) if (!BOUNDARY_PHASES.includes(b)) throw new Error(`unknown boundary ${b}`);
      if (new Set(out.boundaries).size !== out.boundaries.length) throw new Error("--boundaries has a duplicate");
    } else throw new Error(`unknown argument ${a}`);
  }
  if (out.out === null || out.out === "") throw new Error("--out <result.json> is required");
  return Object.freeze(out);
}

/** The product's reply to indexCancel, as the explicit acknowledgement phaseBoundary.mjs needs: acknowledged only for a started cancel
 * for THIS job whose outcome is `acked`. Anything else (not-running, ack-timeout, no reply, another job) is not an acknowledgement. */
export function cancelReply(r, jobId) {
  const ok = r?.ok === true && r.status === "cancel" && r.jobId === jobId && r.outcome === "acked";
  return ok ? { acknowledged: true, jobId: r.jobId } : { acknowledged: false };
}

/** Reply of a CDP action (stopWorker, closeTarget) as an acknowledgement. `success` is the protocol's own flag where it has one. */
export function cdpReply(result, { needsSuccess = false } = {}) {
  if (needsSuccess) return result?.success === true ? { acknowledged: true } : { acknowledged: false };
  return result !== undefined && result !== null && typeof result === "object"
    ? { acknowledged: true }
    : { acknowledged: false };
}

/** Terminal statuses after which a job is over. `unknown` is what a restarted worker answers for a job it no longer holds. */
const LOST = new Set(["unknown", "failed", "cancelled"]);

/**
 * The after-state judge for kill-like records, against the undisturbed baseline (`baselineIndexed`, from a job of the same fixture that
 * nobody touched). A kill leaves one of three truthful outcomes, and only these pass:
 *  - the killed job is LOST (unknown, failed or cancelled) and a fresh request for the same commit then runs the phases and ends
 *    `complete` with exactly the baseline's indexed count (a clean restart, nothing partial served as complete);
 *  - the killed job still ended `complete` with exactly the baseline's indexed count (it resumed or restarted by itself);
 *  - the killed job ended `partial`, an honest status that is never reported as complete.
 * A job that ended `complete` with a DIFFERENT indexed count, a restart that did not run, or a missing baseline is not a pass.
 */
export function expectKillAfter(probe) {
  if (probe === null || typeof probe !== "object") return false;
  const base = probe.baselineIndexed;
  if (!Number.isSafeInteger(base) || base < 1) return false;
  const t = probe.terminal;
  // honest only if it really is smaller: a whole, non-negative count below the baseline (a negative or fractional count is not a count)
  if (t === "partial") return Number.isSafeInteger(probe.indexed) && probe.indexed >= 0 && probe.indexed < base;
  if (t === "complete") return probe.indexed === base;
  if (!LOST.has(t)) return false;
  const r = probe.recovery;
  return r !== null && typeof r === "object" && r.terminal === "complete" && r.ranPhases === true && r.indexed === base;
}

/** Structural summary of a result for the record: counts and verdicts only, so a reader sees at once what was and was not covered. */
export function describeCoverage(cases, args) {
  const usable = cases.filter((c) => c.notApplicable === null || c.notApplicable === undefined);
  const want = [];
  for (const k of args.kinds) for (const b of args.boundaries) want.push(`${k}@${b}`);
  const have = new Set(usable.map((c) => `${c.kind}@${c.boundary}`));
  return { wanted: want, missing: want.filter((w) => !have.has(w)), forbiddenPorts: FORBIDDEN_PORTS.length };
}

/**
 * Extra, compressible, per-navigation-unique source files that make the archive large enough for the `extracting` and `indexing`
 * phases to last long enough to be observed by polling. `mb` megabytes in files of about 256 KiB each; 0 adds nothing. Pure.
 */
export function bulkFiles(nav, mb) {
  const files = {};
  const per = 256 * 1024;
  const n = Math.ceil((mb * 1024 * 1024) / per);
  for (let i = 0; i < n; i += 1) {
    // Hash-chained hex lines: deterministic, unique per navigation and file, and NOT highly compressible (a repeated line trips the
    // product's decompression-ratio guard and the job fails with gzip-bomb instead of extracting).
    const lines = [];
    let h = createHash("sha256").update(`bulk-${nav}-${i}`).digest("hex");
    let size = 0;
    while (size < per) {
      h = createHash("sha256").update(h).digest("hex");
      const line = `export const k${h.slice(0, 12)} = "${h}${h.slice(8, 40)}"; // ${h.slice(40)}\n`;
      lines.push(line);
      size += line.length;
    }
    files[`bulk/n${nav}/f${String(i).padStart(4, "0")}.ts`] = lines.join("");
  }
  return files;
}

/**
 * What to do with one attempt of a case. `keep` it as a result, or `discard` it and retry because it proves nothing about the product:
 *  - no action was fired (the wanted phase was never observed in time);
 *  - the lost job's restart was served from the stored index (recovery complete, the restart did NOT re-run, same indexed count): the
 *    job had already completed before the kill landed.
 * Anything else, a failed restart included, is a result and is KEPT (a failure is never retried away). Pure.
 */
export function classifyAttempt({ record, probe, notApplicable, baselineIndexed }) {
  if (notApplicable !== null && notApplicable !== undefined) return { keep: true, kind: "not-applicable" };
  if (record?.action === null || record?.action === undefined)
    return { keep: false, reason: "the wanted phase was never observed in time" };
  const r = probe?.recovery;
  if (
    r !== null &&
    r !== undefined &&
    r.terminal === "complete" &&
    r.ranPhases === false &&
    r.indexed === baselineIndexed
  )
    return {
      keep: false,
      reason: "the job had already completed before the action landed (the restart was served from the stored index)",
    };
  return { keep: true, kind: "result" };
}

/**
 * Is the run complete? Every wanted kind x boundary must hold exactly the planned number of kept cases, counting a case whose action
 * cannot exist (not applicable) as kept, and the run must not have been interrupted. Counts are checked as whole non-negative numbers: a
 * negative, fractional or missing count is never "enough". Pure; never throws.
 *  -> { complete, problems, perCell } where perCell["kind@boundary"] = { kept, notApplicable, planned }.
 */
export function runCompleteness({ cases, args, stopRequested }) {
  const problems = [];
  const perCell = {};
  const planned = args?.reps;
  const wholeCount = (x) => Number.isInteger(x) && x >= 0;
  if (!Number.isInteger(planned) || planned < 1)
    problems.push("the planned repetition count is not a whole number of at least 1");
  if (stopRequested !== null && stopRequested !== undefined)
    problems.push(`the run was interrupted (${String(stopRequested)})`);
  const list = Array.isArray(cases) ? cases : [];
  const kinds = Array.isArray(args?.kinds) ? args.kinds : [];
  const boundaries = Array.isArray(args?.boundaries) ? args.boundaries : [];
  // An empty dimension would make the run vacuously complete.
  if (kinds.length === 0) problems.push("no kinds were planned");
  if (boundaries.length === 0) problems.push("no boundaries were planned");
  for (const kind of kinds) {
    for (const boundary of boundaries) {
      const here = list.filter((c) => c?.kind === kind && c?.boundary === boundary);
      const notApplicable = here.filter((c) => c.notApplicable !== null && c.notApplicable !== undefined).length;
      const kept = here.length - notApplicable;
      const usable = here.filter(
        (c) => (c.notApplicable === null || c.notApplicable === undefined) && c.record?.action,
      ).length;
      perCell[`${kind}@${boundary}`] = { kept, notApplicable, usable, planned };
      if (usable !== kept) problems.push(`${kind}@${boundary}: ${kept - usable} kept case(s) fired no action`);
      if (!wholeCount(kept) || !wholeCount(notApplicable))
        problems.push(`${kind}@${boundary}: a case count is not a whole non-negative number`);
      else if (kept + notApplicable !== planned)
        problems.push(`${kind}@${boundary}: ${kept + notApplicable} of ${planned} planned repetitions`);
      // Exact distinct zero-based repetition ids 0..planned-1 (not-applicable cases included): a count alone would let two rows of rep 0
      // stand in for rep 1.
      if (Number.isInteger(planned) && planned >= 1) {
        const ids = here.map((c) => c.rep);
        const seen = new Set();
        const dup = [];
        for (const id of ids) {
          if (!Number.isInteger(id) || id < 0 || id >= planned) continue;
          if (seen.has(id)) dup.push(id);
          seen.add(id);
        }
        const bad = ids.filter((id) => !Number.isInteger(id) || id < 0 || id >= planned);
        const missing = Array.from({ length: planned }, (_, i) => i).filter((i) => !seen.has(i));
        if (bad.length > 0)
          problems.push(`${kind}@${boundary}: ${bad.length} case(s) with a missing or out-of-range rep id`);
        if (dup.length > 0) problems.push(`${kind}@${boundary}: duplicate rep id(s) ${[...new Set(dup)].join(",")}`);
        if (missing.length > 0) problems.push(`${kind}@${boundary}: missing rep id(s) ${missing.join(",")}`);
      }
    }
  }
  return { complete: problems.length === 0, problems, perCell };
}
