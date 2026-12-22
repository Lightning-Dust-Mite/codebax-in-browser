// Growth analysis of one uninterrupted product-path session (CIB-20 V2: 100 navigations, one browser launch, no restart).
// Pure: reads a session measurement file written by tools/chrome-e2e/productPathRun.mjs and judges growth. It asserts nothing about
// release, only reports it. Every verdict is "PASS/FAIL under the PROPOSED growth parameters"; the founder has not ratified them.
//
// Reuse note: the thresholds (GROWTH) and the label come from chunked.ts (PR #397, merged), so the proposed values live in one place.
// #397's `analyzeGrowth` itself is NOT reused: it requires mode `keepalive`, reads the probe's `post_+45s` series and counts increasing
// runs per browser-restart chunk; this session has no chunks, a product (not probe) extension and its own per-navigation baseline.
// GrowthReport's field names are mirrored below.
import { GROWTH, GROWTH_LABEL } from "./chunked.js";
import { isReliable, type Sample } from "./sampler.js";
import { sampleProblems } from "./schema.js";

export const SESSION_SCHEMA = 1;

/** Growth thresholds: the proposed values of #397's GROWTH (net bound in MB, increasing-run length and head/tail block in navigations). */
export const SESSION_GROWTH = GROWTH;

export const SESSION_GROWTH_LABEL = GROWTH_LABEL;

export const SESSION_LIMITATIONS = [
  "minimum detectable net growth is 10 MB over 100 navigations: slow drift under about 0.1 MB per navigation is invisible",
  "the first 10 points include the startup transient, which biases the net growth downward",
  "ext@pre is empty (the extension process is torn down before the next baseline): leaks of the live extension process, or confined to processes torn down before the next baseline, are NOT visible; the verdict is whole-browser-tree growth plus ext@post_+0s only",
  "these are properties of the proposed, unratified parameters",
  "one browser launch, one platform (macOS), Chrome for Testing: branded Chrome results are not covered",
  "navigations are to a local fixture site served as https://github.com (host-resolver map, fixture TLS): the live site is not exercised",
  "the content-script message path is driven over CDP (chrome.runtime.sendMessage kind index); the lazy UI card is not clicked",
  "per-navigation baseline is the sample taken at the start of the next navigation, after the +30 s sample of the previous one",
] as const;

/** Sample names the runner writes; the analysis reads exactly these. */
export const BASELINE = "pre";
export const POST_OFFSETS_S = [0, 10, 20, 30] as const;
export const postName = (s: number): string => `post_+${s}s`;

export type NavRecord = {
  readonly nav: number;
  readonly sha: string;
  /** What the product answered to the index request. */
  readonly indexReply: { readonly status: "started" | "refused" | "error"; readonly reason?: string };
  /** Terminal phase of the job as the product reported it (indexStatus), or null when none was seen in time. */
  readonly terminal: {
    readonly phase: string;
    readonly tMs: number;
    /**
     * Earliest moment the job can have reached its terminal status, in the same session-relative ms as tMs: the send time of the last
     * job-correlated non-terminal poll, or the index request send time when no such poll exists. Absent in sessions made before the
     * field existed (legacy data: release is then observed but never proven).
     */
    readonly earliestMs?: number;
  } | null;
  readonly offscreen: {
    readonly createdMs: number | null;
    readonly destroyedMs: number | null;
    /**
     * destroyedMs - terminal.tMs, not clamped; null when not both known (never 0 for "not observed"). Negative when the document was
     * destroyed before the job's terminal status was observed (the status is polled, so it is seen up to one poll interval late).
     */
    readonly releaseMs: number | null;
    /** destroyedMs - createdMs; null when not both known. */
    readonly lifetimeMs: number | null;
    readonly released: boolean;
  };
  readonly apiCalls: number;
  readonly workerBefore: "running" | "stopped" | "unknown";
  readonly error?: string;
};

export type SessionMeasurementV1 = {
  readonly schemaVersion: 1;
  readonly kind: "product-path-session";
  readonly outcome: "complete" | "aborted" | "error";
  readonly error?: string;
  readonly plan: {
    readonly navigations: number;
    readonly offsetsS: readonly number[];
    readonly releaseLimitMs: number;
    readonly recycleAfterCalls: number;
  };
  readonly provenance: Readonly<Record<string, unknown>>;
  readonly perturbations: readonly string[];
  readonly navs: readonly NavRecord[];
  readonly samples: readonly Sample[];
  readonly cleanupFailures: ReadonlyArray<{ readonly label: string; readonly message: string }>;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Runtime validation of an untrusted session file. Returns the problems found (empty = valid). */
export function validateSession(input: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(input)) return ["not an object"];
  if (input["schemaVersion"] !== SESSION_SCHEMA) errors.push(`schemaVersion must be ${SESSION_SCHEMA}`);
  if (input["kind"] !== "product-path-session") errors.push("kind must be product-path-session");
  const outcome = input["outcome"];
  if (outcome !== "complete" && outcome !== "aborted" && outcome !== "error") errors.push("unknown outcome");
  if (outcome !== "complete" && typeof input["error"] !== "string")
    errors.push("an outcome other than complete requires an error message");
  const plan = input["plan"];
  if (!isObj(plan) || !isNum(plan["navigations"]) || !Array.isArray(plan["offsetsS"]) || !isNum(plan["releaseLimitMs"]))
    errors.push("plan malformed");
  if (!isObj(input["provenance"])) errors.push("provenance missing");
  if (!Array.isArray(input["perturbations"])) errors.push("perturbations must be an array");
  if (!Array.isArray(input["cleanupFailures"])) errors.push("cleanupFailures must be an array");
  const navs = input["navs"];
  if (!Array.isArray(navs)) errors.push("navs must be an array");
  else
    navs.forEach((n: unknown, i) => {
      if (
        !isObj(n) ||
        !isNum(n["nav"]) ||
        typeof n["sha"] !== "string" ||
        !isObj(n["indexReply"]) ||
        !isObj(n["offscreen"])
      )
        errors.push(`navs[${i}] malformed`);
    });
  const samples = input["samples"];
  const maxNav = isObj(plan) && isNum(plan["navigations"]) ? plan["navigations"] : undefined;
  if (!Array.isArray(samples)) errors.push("samples must be an array");
  else for (const [i, s] of samples.entries()) errors.push(...sampleProblems(s, i, maxNav));
  return errors;
}

export type ExtReading =
  | { readonly state: "alive"; readonly mb: number }
  /** No extension process was alive in the sample: not a zero reading. */
  | { readonly state: "absent" }
  /** An extension process was alive but could not be measured: unreliable, not a zero reading. */
  | { readonly state: "unreliable" };

/** Extension processes are those classified `+ext` (renderer started with --extension-process). */
export function extReading(s: Sample): ExtReading {
  const ext = s.procs.filter((p) => p.kind.includes("+ext"));
  if (ext.some((p) => p.status === "failed")) return { state: "unreliable" };
  const ok = ext.filter((p) => p.status === "ok");
  if (ok.length === 0) return { state: "absent" };
  return { state: "alive", mb: Math.round(ok.reduce((a, p) => a + (p.status === "ok" ? p.mb : 0), 0) * 10) / 10 };
}

export type SeriesPoint = { readonly nav: number; readonly mb: number | null };

export interface SeriesJudgement {
  readonly series: readonly SeriesPoint[];
  readonly measured: number;
  readonly netMb: number | null;
  readonly longestIncreasingRun: number;
  readonly verdict: "PASS" | "FAIL" | "NOT_VERIFIED";
  readonly reasons: readonly string[];
}

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Judges one series. A null point is never read as 0: any null makes the verdict NOT_VERIFIED. */
export function judgeSeries(
  series: readonly SeriesPoint[],
  expectedNavs: number,
  params: typeof SESSION_GROWTH = SESSION_GROWTH,
): SeriesJudgement {
  const reasons: string[] = [];
  if (series.length < expectedNavs) reasons.push(`only ${series.length} of ${expectedNavs} navigations present`);
  const missing = series.filter((p) => p.mb === null).length;
  if (missing > 0) reasons.push(`${missing} navigation(s) without a measured point`);
  let longest = 0;
  let run = 1;
  let prev: number | null = null;
  for (const p of series) {
    run = prev !== null && p.mb !== null && p.mb > prev ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = p.mb;
  }
  const vals = series.flatMap((p) => (p.mb === null ? [] : [p.mb]));
  const enough = vals.length >= 2 * params.block;
  if (!enough) reasons.push(`fewer than ${2 * params.block} measured points for head/tail blocks`);
  const net = enough ? mean(vals.slice(-params.block)) - mean(vals.slice(0, params.block)) : null;
  const base = { series, measured: vals.length, netMb: net, longestIncreasingRun: longest };
  if (reasons.length > 0) return { ...base, verdict: "NOT_VERIFIED", reasons };
  const fail: string[] = [];
  if (net !== null && net > params.netBoundMb)
    fail.push(`net growth ${net.toFixed(1)} MB exceeds ${params.netBoundMb} MB`);
  if (longest >= params.maxIncreasingRun) fail.push(`strictly increasing run of ${longest} navigations`);
  return { ...base, verdict: fail.length > 0 ? "FAIL" : "PASS", reasons: fail };
}

const byName = (m: SessionMeasurementV1, name: string): Map<number, Sample> => {
  const out = new Map<number, Sample>();
  for (const s of m.samples) if (s.name === name && s.cycle >= 1) out.set(s.cycle, s);
  return out;
};

const extPoint = (s: Sample | undefined): number | null => {
  if (s === undefined) return null;
  const r = extReading(s);
  return r.state === "alive" ? r.mb : null;
};
const treePoint = (s: Sample | undefined): number | null => (s !== undefined && isReliable(s) ? s.mb : null);

export interface ReleaseSummary {
  readonly navigations: number;
  /** Navigations whose offscreen document was seen created. */
  readonly offscreenObserved: number;
  /** Released (destroyed) within the limit after the job's terminal status. */
  readonly releasedWithinLimit: number;
  /** Released, but later than the limit. */
  readonly releasedLate: number;
  /** Created and never seen destroyed, or with no terminal status to measure from. */
  readonly notReleased: number;
  readonly limitMs: number;
  /**
   * PROVEN counts, separate from the observed counts above. The observed figure destroyed - terminal.tMs is a LOWER bound of the true
   * release time (the terminal status is seen only when a poll returns, after the job finished); destroyed - terminal.earliestMs is an UPPER
   * bound. withinLimit: upper <= limit. late: lower > limit. straddling: lower <= limit < upper. unprovable: no usable bound (legacy data,
   * a bound after the observation, or inconsistent timings). notReleased: created and never seen destroyed. Only withinLimit proves a PASS.
   */
  readonly proven: {
    readonly withinLimit: number;
    readonly late: number;
    readonly straddling: number;
    readonly unprovable: number;
    readonly notReleased: number;
  };
}

export function summariseRelease(m: SessionMeasurementV1): ReleaseSummary {
  const limit = m.plan.releaseLimitMs;
  let within = 0;
  let late = 0;
  let not = 0;
  let observed = 0;
  const proven = { withinLimit: 0, late: 0, straddling: 0, unprovable: 0, notReleased: 0 };
  for (const n of m.navs) {
    if (n.offscreen.createdMs === null) continue;
    observed += 1;
    if (!n.offscreen.released || n.offscreen.releaseMs === null) {
      not += 1;
      proven.notReleased += 1;
      continue;
    }
    // A non-finite releaseMs (NaN, Infinity) is no measurement: it must not fall through the comparison as "late" or "within".
    if (!isNum(n.offscreen.releaseMs)) {
      not += 1;
      proven.unprovable += 1;
      continue;
    }
    if (n.offscreen.releaseMs <= limit) within += 1;
    else late += 1;
    const t = n.terminal;
    const destroyed = n.offscreen.destroyedMs;
    const created = n.offscreen.createdMs;
    const earliest = t?.earliestMs;
    if (
      t === null ||
      destroyed === null ||
      !isNum(destroyed) ||
      !isNum(created) ||
      created > destroyed ||
      !isNum(t.tMs) ||
      earliest === undefined ||
      !isNum(earliest) ||
      earliest < 0 ||
      earliest > t.tMs ||
      Math.abs(n.offscreen.releaseMs - (destroyed - t.tMs)) > 1
    ) {
      proven.unprovable += 1;
      continue;
    }
    if (destroyed - t.tMs > limit) proven.late += 1;
    else if (destroyed - earliest <= limit) proven.withinLimit += 1;
    else proven.straddling += 1;
  }
  return {
    navigations: m.navs.length,
    offscreenObserved: observed,
    releasedWithinLimit: within,
    releasedLate: late,
    notReleased: not,
    limitMs: limit,
    proven,
  };
}

export const SERIES_NAMES = ["ext@pre", "tree@pre", "ext@post_+0s", "ext@post_+30s"] as const;
export type SeriesName = (typeof SERIES_NAMES)[number];

export interface SessionGrowthReport {
  readonly verdict: "PASS" | "FAIL" | "NOT_VERIFIED";
  readonly reasons: readonly string[];
  /** The series the verdict is judged on: FAIL if any fails, PASS only if all pass, else NOT_VERIFIED. */
  readonly primarySeries: readonly SeriesName[];
  /** Navigations whose extension process was not alive at the baseline sample / at +30 s: a reclamation observation, not a gap. */
  readonly extensionProcessAbsent: { readonly atBaseline: number; readonly atPlus30s: number };
  readonly judgements: Readonly<Record<SeriesName, SeriesJudgement>>;
  /** Per navigation: extension footprint at each post offset minus the same navigation's baseline; null when either is unmeasured. */
  readonly reclaimMb: ReadonlyArray<{
    readonly nav: number;
    readonly deltaMbByOffset: Readonly<Record<string, number | null>>;
  }>;
  readonly release: ReleaseSummary;
  readonly sessionOutcome: SessionMeasurementV1["outcome"];
  readonly thresholds: typeof SESSION_GROWTH;
  readonly parametersRatified: false;
  readonly label: string;
  readonly limitations: readonly string[];
  readonly perturbations: readonly string[];
}

/**
 * The extension process is reclaimed whole between navigations (observed in the smoke run: gone by +30 s), so a baseline extension series
 * has no points. The verdict is therefore judged on the whole browser tree at the baseline and on the extension peak right after release.
 */
export const DEFAULT_PRIMARY: readonly SeriesName[] = ["tree@pre", "ext@post_+0s"];

export function analyzeSessionGrowth(
  m: SessionMeasurementV1,
  primarySeries: readonly SeriesName[] = DEFAULT_PRIMARY,
  params: typeof SESSION_GROWTH = SESSION_GROWTH,
): SessionGrowthReport {
  const total = m.plan.navigations;
  const pre = byName(m, BASELINE);
  const post = new Map(m.plan.offsetsS.map((o) => [o, byName(m, postName(o))] as const));
  const navNumbers = Array.from({ length: total }, (_, i) => i + 1);
  const mk = (pick: (n: number) => number | null): SeriesPoint[] => navNumbers.map((n) => ({ nav: n, mb: pick(n) }));
  const at = (o: number, n: number): Sample | undefined => post.get(o)?.get(n);
  const judgements: Record<SeriesName, SeriesJudgement> = {
    "ext@pre": judgeSeries(
      mk((n) => extPoint(pre.get(n))),
      total,
      params,
    ),
    "tree@pre": judgeSeries(
      mk((n) => treePoint(pre.get(n))),
      total,
      params,
    ),
    "ext@post_+0s": judgeSeries(
      mk((n) => extPoint(at(0, n))),
      total,
      params,
    ),
    "ext@post_+30s": judgeSeries(
      mk((n) => extPoint(at(30, n))),
      total,
      params,
    ),
  };
  const reclaimMb = navNumbers.map((n) => {
    const base = extPoint(pre.get(n));
    const d: Record<string, number | null> = {};
    for (const o of m.plan.offsetsS) {
      const v = extPoint(at(o, n));
      d[postName(o)] = base === null || v === null ? null : Math.round((v - base) * 10) / 10;
    }
    return { nav: n, deltaMbByOffset: d };
  });
  const chosen = primarySeries.map((n) => [n, judgements[n]] as const);
  const reasons = chosen.flatMap(([n, j]) => j.reasons.map((r) => `${n}: ${r}`));
  if (m.outcome !== "complete") reasons.push(`session outcome is ${m.outcome}${m.error ? `: ${m.error}` : ""}`);
  if (m.navs.length < total) reasons.push(`only ${m.navs.length} of ${total} navigation records present`);
  const verdicts = chosen.map(([, j]) => j.verdict);
  const combined = verdicts.includes("FAIL") ? "FAIL" : verdicts.every((v) => v === "PASS") ? "PASS" : "NOT_VERIFIED";
  // A session that did not complete, or a navigation record missing, is never PASS or FAIL.
  const decided = m.outcome === "complete" && m.navs.length >= total;
  const absent = (get: (n: number) => Sample | undefined): number =>
    navNumbers.filter((n) => {
      const s = get(n);
      return s !== undefined && extReading(s).state === "absent";
    }).length;
  return {
    verdict: decided ? combined : "NOT_VERIFIED",
    reasons,
    primarySeries,
    extensionProcessAbsent: { atBaseline: absent((n) => pre.get(n)), atPlus30s: absent((n) => at(30, n)) },
    judgements,
    reclaimMb,
    release: summariseRelease(m),
    sessionOutcome: m.outcome,
    thresholds: params,
    parametersRatified: false,
    label: SESSION_GROWTH_LABEL,
    limitations: SESSION_LIMITATIONS,
    perturbations: m.perturbations,
  };
}
