import { extReading } from "./matched-control.js";
import type { Sample } from "./sampler.js";
import type { MeasurementV1, Mode } from "./schema.js";

/** Parameters fixed when a chunked run is created; a resume with different values is refused. */
export interface ChunkedPlan {
  readonly total: number;
  readonly chunkSize: number;
  readonly mode: Mode;
  readonly headed: boolean;
}

export interface ChunkRecord {
  readonly index: number;
  readonly cycles: number;
  /** File name inside the state directory. */
  readonly file: string;
  readonly chromeVersion: string;
  readonly gitCommit: string;
  readonly pyrightBuild: string;
}

/** What must be identical across every chunk of one run: the first chunk fixes it. */
export interface Identity {
  readonly chromeVersion: string;
  readonly gitCommit: string;
  readonly pyrightBuild: string;
}

export const identityOf = (m: MeasurementV1): Identity => ({
  chromeVersion: m.provenance.chromeVersion,
  gitCommit: m.provenance.gitCommit,
  pyrightBuild: m.provenance.pyrightBuild,
});

export interface ChunkedState {
  readonly version: 1;
  readonly plan: ChunkedPlan;
  readonly chunks: readonly ChunkRecord[];
}

/** Growth thresholds. Proposed parameters: CIB-20 states only "no monotonic growth", so these are recorded with every result. */
export const GROWTH = {
  /** Mean of the last block minus the mean of the first block, in MB, must not exceed this (the V2 incremental bound). */
  netBoundMb: 10,
  /** A strictly increasing run of this many cycles inside one chunk is monotonic growth. */
  maxIncreasingRun: 10,
  /** Cycles per head/tail block. */
  block: 10,
} as const;

export const chunkFile = (index: number): string => `chunk-${String(index).padStart(3, "0")}.json`;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates a parsed state.json beyond its version: plan fields, and consecutive, correctly sized chunk records. */
export function parseState(raw: unknown): ChunkedState {
  if (!isRec(raw) || raw["version"] !== 1) throw new Error("state.json: unsupported version");
  const pl = raw["plan"];
  if (!isRec(pl)) throw new Error("state.json: plan missing");
  const plan: ChunkedPlan = {
    total: pl["total"] as number,
    chunkSize: pl["chunkSize"] as number,
    mode: pl["mode"] as Mode,
    headed: pl["headed"] as boolean,
  };
  if (
    !Number.isInteger(plan.total) ||
    plan.total < 1 ||
    !Number.isInteger(plan.chunkSize) ||
    plan.chunkSize < 1 ||
    typeof plan.mode !== "string" ||
    typeof plan.headed !== "boolean"
  )
    throw new Error("state.json: malformed plan");
  const chunks = raw["chunks"];
  if (!Array.isArray(chunks)) throw new Error("state.json: chunks missing");
  let done = 0;
  chunks.forEach((c: unknown, i) => {
    const bad = (why: string): never => {
      throw new Error(`state.json: chunk ${i + 1} ${why}`);
    };
    if (!isRec(c)) {
      bad("is not an object");
      return;
    }
    if (c["index"] !== i + 1) bad("has a wrong index");
    if (c["cycles"] !== Math.min(plan.chunkSize, plan.total - done)) bad("has a wrong cycle count");
    if (c["file"] !== chunkFile(i + 1)) bad("has a wrong file name");
    for (const k of ["chromeVersion", "gitCommit", "pyrightBuild"]) if (typeof c[k] !== "string") bad(`lacks ${k}`);
    done += c["cycles"] as number;
  });
  return { version: 1, plan, chunks: chunks as ChunkRecord[] };
}

export function newState(plan: ChunkedPlan): ChunkedState {
  if (!Number.isInteger(plan.total) || plan.total < 1) throw new Error("total must be a positive integer");
  if (!Number.isInteger(plan.chunkSize) || plan.chunkSize < 1) throw new Error("chunkSize must be a positive integer");
  return { version: 1, plan, chunks: [] };
}

export function samePlan(a: ChunkedPlan, b: ChunkedPlan): boolean {
  return a.total === b.total && a.chunkSize === b.chunkSize && a.mode === b.mode && a.headed === b.headed;
}

export function doneCycles(s: ChunkedState): number {
  return s.chunks.reduce((n, c) => n + c.cycles, 0);
}

export const isComplete = (s: ChunkedState): boolean => doneCycles(s) >= s.plan.total;

/** The next chunk to run, or null when every cycle is done. The last chunk may be shorter. */
export function nextChunk(s: ChunkedState): { readonly index: number; readonly cycles: number } | null {
  const left = s.plan.total - doneCycles(s);
  return left <= 0 ? null : { index: s.chunks.length + 1, cycles: Math.min(s.plan.chunkSize, left) };
}

/** A chunk file is accepted only when it is a complete, settled, reliable run of exactly the requested shape. */
export function chunkProblems(m: MeasurementV1, plan: ChunkedPlan, cycles: number, expected?: Identity): string[] {
  const p: string[] = [];
  if (expected !== undefined) {
    const got = identityOf(m);
    for (const k of ["chromeVersion", "gitCommit", "pyrightBuild"] as const)
      if (got[k] !== expected[k]) p.push(`${k} ${got[k]} differs from the first chunk's ${expected[k]}`);
  }
  if (m.outcome !== "complete") p.push(`outcome is ${m.outcome}`);
  if (!m.settle.settled) p.push("not settled");
  if (m.settle.unreliableSamples > 0) p.push(`${m.settle.unreliableSamples} unreliable sample(s)`);
  if (m.cleanupFailures.length > 0) p.push("cleanup failures");
  if (m.mode !== plan.mode) p.push(`mode ${m.mode} differs from plan ${plan.mode}`);
  if (m.headed !== plan.headed) p.push("headed differs from plan");
  if (m.cycles !== cycles) p.push(`cycles ${m.cycles} differs from ${cycles}`);
  return p;
}

export interface SeriesPoint {
  /** Global cycle number across chunks (1-based). */
  readonly cycle: number;
  readonly chunk: number;
  /** Extension-process MB at +45 s, or null when not alive and measured (never read as 0). */
  readonly extMb: number | null;
}

export interface GrowthReport {
  readonly verdict: "PASS" | "FAIL" | "NOT_VERIFIED";
  readonly reasons: readonly string[];
  readonly series: readonly SeriesPoint[];
  readonly netMb: number | null;
  readonly longestIncreasingRun: number;
  readonly thresholds: typeof GROWTH;
  /** Identity of the first chunk, which every other chunk must match. */
  readonly identity: Identity | null;
  readonly chunkIdentities: readonly Identity[];
  /** The growth parameters are a proposed operationalisation of "no monotonic growth"; the founder has not ratified them. */
  readonly parametersRatified: false;
  readonly label: string;
  readonly limitations: readonly string[];
}

export const GROWTH_LABEL =
  "proposed operationalisation, founder to ratify; results are PASS/FAIL under the proposed parameters only";
export const GROWTH_LIMITATIONS = [
  "the browser restarts at every chunk boundary, so baselines differ across chunks",
  "the longest strictly increasing run is counted inside one chunk only",
  "chunk 1 warm-up (cycle 1 is an outlier in earlier runs) falls in the head block",
] as const;

const OFFSET = "post_+45s";

const point = (s: Sample | undefined): number | null => {
  if (s === undefined) return null;
  const r = extReading(s);
  return r.state === "alive" ? r.mb : null;
};

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Stitches the per-chunk results into one series (cycle numbers continue across chunks) and judges growth of the live extension
 * process. Needs a live process, so mode must be `keepalive`; any chunk problem or missing point is NOT_VERIFIED, never PASS.
 * The browser restarts between chunks, so the longest increasing run is counted inside a chunk only.
 */
export function analyzeGrowth(plan: ChunkedPlan, chunks: readonly MeasurementV1[]): GrowthReport {
  const reasons: string[] = [];
  if (plan.mode !== "keepalive") reasons.push(`mode ${plan.mode} has no live extension process to track`);
  const identity = chunks[0] === undefined ? null : identityOf(chunks[0]);
  const chunkIdentities = chunks.map(identityOf);
  const series: SeriesPoint[] = [];
  let offset = 0;
  let longest = 0;
  chunks.forEach((m, i) => {
    const cycles = Math.min(plan.chunkSize, plan.total - i * plan.chunkSize);
    for (const prob of chunkProblems(m, plan, cycles, i === 0 ? undefined : (identity ?? undefined)))
      reasons.push(`chunk ${i + 1}: ${prob}`);
    const byCycle = new Map<number, Sample>();
    for (const s of m.samples) if (s.name === OFFSET && s.cycle >= 1) byCycle.set(s.cycle, s);
    let run = 1;
    let prev: number | null = null;
    for (let c = 1; c <= m.cycles; c++) {
      const v = point(byCycle.get(c));
      if (v === null) reasons.push(`chunk ${i + 1} cycle ${c}: no live measured sample at +45 s`);
      series.push({ cycle: offset + c, chunk: i + 1, extMb: v });
      run = prev !== null && v !== null && v > prev ? run + 1 : 1;
      longest = Math.max(longest, run);
      prev = v;
    }
    offset += m.cycles;
  });
  if (offset < plan.total) reasons.push(`only ${offset} of ${plan.total} cycles present`);
  const vals = series.flatMap((p) => (p.extMb === null ? [] : [p.extMb]));
  const enough = vals.length >= 2 * GROWTH.block;
  if (!enough) reasons.push(`fewer than ${2 * GROWTH.block} measured cycles for head/tail blocks`);
  const meta = {
    identity,
    chunkIdentities,
    parametersRatified: false as const,
    label: GROWTH_LABEL,
    limitations: GROWTH_LIMITATIONS,
  };
  const net = enough ? mean(vals.slice(-GROWTH.block)) - mean(vals.slice(0, GROWTH.block)) : null;
  if (reasons.length > 0)
    return {
      verdict: "NOT_VERIFIED",
      reasons,
      series,
      netMb: net,
      longestIncreasingRun: longest,
      thresholds: GROWTH,
      ...meta,
    };
  const fail: string[] = [];
  if (net !== null && net > GROWTH.netBoundMb)
    fail.push(`net growth ${net.toFixed(1)} MB exceeds ${GROWTH.netBoundMb} MB`);
  if (longest >= GROWTH.maxIncreasingRun) fail.push(`strictly increasing run of ${longest} cycles`);
  return {
    verdict: fail.length > 0 ? "FAIL" : "PASS",
    reasons: fail,
    series,
    netMb: net,
    longestIncreasingRun: longest,
    thresholds: GROWTH,
    ...meta,
  };
}
