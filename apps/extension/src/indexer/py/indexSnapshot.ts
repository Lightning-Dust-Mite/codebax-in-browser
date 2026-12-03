// Whole-snapshot Python definition indexer driver (CIB-29 phase 1). It owns everything except name resolution: ordering, bounds,
// cooperative cancellation, validation of what the engine returns, the CBXS shard writer, and the coverage/abstention counts.
// The engine (a `PyEngine`) is injected; which one is OPEN (see port.ts).
//
// Determinism: files are processed in sorted key order, occurrences are sorted by (line, start), and the shard path table is built
// in first-use order, so the same snapshot and engine give byte-identical shards. The driver is synchronous; cancellation is
// checked before each file and inside `ctx.step`. Hard termination of a runaway engine call is the offscreen worker's job later.

import {
  encodeShard,
  FLAG_ABSTAIN,
  FLAG_EXTERNAL,
  MAX_COLUMN,
  MAX_LINE,
  MAX_PATH_TABLE_BYTES,
  MAX_PATHS,
} from "../../defShard";
import {
  type CancellationToken,
  DEFAULT_PY_LIMITS,
  PY_ABSTAIN_REASONS,
  type PyAbstainReason,
  type PyAnalysisContext,
  PyCancelled,
  type PyCoverage,
  type PyEngine,
  type PyFileSkip,
  type PyIndexOutcome,
  PyLimitError,
  type PyLimits,
  type PyOccurrence,
  type PyPosition,
  type PySnapshotVfs,
} from "./port";
import { createPyVfs } from "./vfs";

export type PyIndexOptions = { cancel?: CancellationToken; limits?: Partial<PyLimits> };

const encoder = new TextEncoder();
const LONE_CR = /\r(?!\n)/;

type Counters = {
  indexed: number;
  skipped: Partial<Record<PyFileSkip, number>>;
  total: number;
  answered: number;
  ctor: number;
  external: number;
  abstained: Partial<Record<PyAbstainReason, number>>;
  multi: number;
};

type Row = { occ: PyOccurrence; target: PyPosition | null; flag: number; reason: PyAbstainReason | null };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

function validPos(p: unknown): p is PyPosition {
  return isObject(p) && typeof p.path === "string" && isInt(p.line, 1, MAX_LINE) && isInt(p.col, 0, MAX_COLUMN);
}

const ABSTAIN_REASONS: ReadonlySet<unknown> = new Set(PY_ABSTAIN_REASONS);

/** Shape-check one engine occurrence against the file text; the engine is untrusted. */
function validOccurrence(o: unknown, lineLengths: readonly number[]): o is PyOccurrence {
  if (!isObject(o) || !isObject(o.target)) return false;
  if (!isInt(o.line, 1, MAX_LINE) || !isInt(o.start, 0, MAX_COLUMN) || !isInt(o.end, 1, MAX_COLUMN) || o.end <= o.start)
    return false;
  const len = lineLengths[o.line - 1];
  if (len === undefined || o.end > len) return false; // beyond the file text
  const t = o.target;
  switch (t.kind) {
    case "definition":
      return validPos(t.at) && (t.multi === undefined || typeof t.multi === "boolean");
    case "constructor":
      return validPos(t.cls) && (t.init === undefined || validPos(t.init));
    case "external":
      return true;
    case "abstain":
      return ABSTAIN_REASONS.has(t.reason);
    default:
      return false;
  }
}

/** Index every Python file (`.py`, `.pyi`) of the snapshot with the given engine. */
export function indexPySnapshot(
  files: ReadonlyMap<string, Uint8Array>,
  engine: PyEngine,
  options: PyIndexOptions = {},
): PyIndexOutcome {
  const limits: PyLimits = { ...DEFAULT_PY_LIMITS, ...options.limits };
  const vfs = createPyVfs(files, limits);
  const c: Counters = {
    indexed: 0,
    skipped: { ...vfs.skipped },
    total: 0,
    answered: 0,
    ctor: 0,
    external: 0,
    abstained: {},
    multi: 0,
  };
  const skip = (r: PyFileSkip, n = 1): void => {
    c.skipped[r] = (c.skipped[r] ?? 0) + n;
  };
  let cancelled = false;
  let aborted = false;
  let totalExhausted = false;
  let totalSteps = 0;
  // A throwing cancellation token is an unexpected failure, not a cancel: stop and report `partial` with `aborted`.
  const isCancelled = (): boolean => {
    try {
      if (options.cancel?.isCancellationRequested()) cancelled = true;
    } catch {
      aborted = true;
    }
    return cancelled;
  };
  const shards = new Map<string, Uint8Array>();

  try {
    for (const [i, path] of vfs.paths.entries()) {
      if (isCancelled() || aborted) break;
      if (totalExhausted) {
        skip("not-analyzed", vfs.paths.length - i);
        break;
      }
      const text = vfs.readText(path);
      if (text === undefined) {
        skip("not-utf8");
        continue;
      }
      if (LONE_CR.test(text)) {
        skip("lone-cr"); // engine line breaks would disagree with the `\n`-only line model (port.ts)
        continue;
      }
      let fileSteps = 0;
      let depth = 0;
      // Sticky: once a bound trips, the file is skipped even if the engine swallows the error and returns normally.
      const trip: { reason: PyLimitError["reason"] | null } = { reason: null };
      const fail = (r: PyLimitError["reason"]): PyLimitError => {
        if (trip.reason === null || r === "total-step-budget") trip.reason = r;
        return new PyLimitError(r);
      };
      const ctx: PyAnalysisContext = {
        vfs,
        step(n = 1) {
          if (isCancelled() || aborted) throw new PyCancelled();
          fileSteps += n;
          totalSteps += n;
          if (fileSteps > limits.maxStepsPerFile) throw fail("step-budget");
          if (totalSteps > limits.maxStepsTotal) throw fail("total-step-budget");
        },
        enter() {
          if (++depth > limits.maxDepth) throw fail("depth-limit");
        },
        leave() {
          depth = Math.max(0, depth - 1);
        },
      };
      let found: readonly PyOccurrence[];
      try {
        found = engine.analyzeFile({ path, text }, ctx);
      } catch (e) {
        if (e instanceof PyCancelled) {
          if (isCancelled() || aborted) break;
          skip("engine-error"); // a PyCancelled nobody requested must not end the run as complete
          continue;
        }
        skip(trip.reason === null ? "engine-error" : trip.reason === "total-step-budget" ? "step-budget" : trip.reason);
        if (trip.reason === "total-step-budget") totalExhausted = true;
        continue;
      }
      if (trip.reason !== null) {
        skip(trip.reason === "total-step-budget" ? "step-budget" : trip.reason);
        if (trip.reason === "total-step-budget") totalExhausted = true;
        continue;
      }
      if (text.length > 0 && fileSteps === 0) {
        skip("contract-violation"); // an engine that never calls ctx.step cannot be bounded or cancelled
        continue;
      }
      const bytes = writeShard(path, text, found, c, vfs, limits);
      if (bytes !== null) shards.set(path, bytes);
    }
  } catch {
    aborted = true;
  }
  if (isCancelled()) cancelled = true;

  const skippedTotal = Object.values(c.skipped).reduce((a, b) => a + (b ?? 0), 0);
  const coverage: PyCoverage = {
    engine: { id: String(engine.id), version: String(engine.version) },
    files: { indexed: c.indexed, skipped: skippedTotal, skippedByReason: c.skipped, ignored: vfs.ignored },
    occurrences: {
      total: c.total,
      answered: c.answered,
      constructorToClass: c.ctor,
      external: c.external,
      abstained: Object.values(c.abstained).reduce((a, b) => a + (b ?? 0), 0),
      abstainedByReason: c.abstained,
      multiDeclaration: c.multi,
    },
    limits: { filesDropped: vfs.filesDropped, totalStepsExhausted: totalExhausted, aborted },
    cancelled,
  };
  if (cancelled && !aborted) return { status: "cancelled", coverage };
  return { status: skippedTotal === 0 && !aborted ? "complete" : "partial", shards, coverage };
}

/** Validate the engine's output and encode it. Fails closed: any throw or malformed shape is a counted `contract-violation`. */
function writeShard(
  key: string,
  text: string,
  found: unknown,
  c: Counters,
  vfs: PySnapshotVfs,
  limits: PyLimits,
): Uint8Array | null {
  try {
    return encodeFile(key, text, found, c, vfs, limits);
  } catch {
    c.skipped["contract-violation"] = (c.skipped["contract-violation"] ?? 0) + 1;
    return null;
  }
}

function encodeFile(
  key: string,
  text: string,
  found: unknown,
  c: Counters,
  vfs: PySnapshotVfs,
  limits: PyLimits,
): Uint8Array | null {
  const violation = (): null => {
    c.skipped["contract-violation"] = (c.skipped["contract-violation"] ?? 0) + 1;
    return null;
  };
  if (!Array.isArray(found)) return violation();
  if (found.length > limits.maxOccurrencesPerFile) {
    c.skipped["occurrence-limit"] = (c.skipped["occurrence-limit"] ?? 0) + 1;
    return null;
  }
  const lineLengths = text.split("\n").map((l) => l.length);
  const sorted: PyOccurrence[] = [];
  for (const o of found as unknown[]) {
    if (!validOccurrence(o, lineLengths)) return violation();
    sorted.push(o);
  }
  sorted.sort((a, b) => a.line - b.line || a.start - b.start);
  const paths: string[] = [key];
  const pathIndex = new Map<string, number>([[key, 0]]);
  let pathBytes = encoder.encode(key).length;
  const rows: Row[] = [];
  let prevLine = 0;
  let prevEnd = 0;
  for (const occ of sorted) {
    if (occ.line === prevLine && occ.start < prevEnd) return violation(); // overlap or duplicate
    prevLine = occ.line;
    prevEnd = occ.end;
    const t = occ.target;
    if (t.kind === "external") rows.push({ occ, target: null, flag: FLAG_EXTERNAL, reason: null });
    else if (t.kind === "abstain") rows.push({ occ, target: null, flag: FLAG_ABSTAIN, reason: t.reason });
    else rows.push({ occ, target: t.kind === "definition" ? t.at : t.cls, flag: 0, reason: null });
  }

  const occArr: number[] = [];
  const tgtArr: number[] = [];
  const flagArr: number[] = [];
  const local: Counters = { ...c, abstained: {}, total: 0, answered: 0, ctor: 0, external: 0, multi: 0 };
  const abstain = (reason: PyAbstainReason): void => {
    local.abstained[reason] = (local.abstained[reason] ?? 0) + 1;
  };
  for (const row of rows) {
    const { occ, target } = row;
    local.total++;
    occArr.push(occ.line, occ.start, occ.end);
    let index = -1;
    if (target !== null) {
      const known = pathIndex.get(target.path);
      if (known !== undefined) index = known;
      else if (!vfs.has(target.path)) index = -2;
      else {
        const bytes = pathBytes + 1 + encoder.encode(target.path).length;
        if (paths.length >= MAX_PATHS || bytes > MAX_PATH_TABLE_BYTES) index = -3;
        else {
          index = paths.length;
          pathIndex.set(target.path, index);
          paths.push(target.path);
          pathBytes = bytes;
        }
      }
    }
    if (row.flag === FLAG_EXTERNAL) {
      tgtArr.push(0, 0, 0);
      flagArr.push(FLAG_EXTERNAL);
      local.external++;
    } else if (row.flag === FLAG_ABSTAIN || index < 0) {
      tgtArr.push(0, 0, 0);
      flagArr.push(FLAG_ABSTAIN);
      abstain(row.reason ?? (index === -3 ? "path-table-full" : "target-outside-snapshot"));
    } else {
      const tp = target as PyPosition;
      tgtArr.push(index, tp.line, tp.col);
      flagArr.push(0);
      local.answered++;
      if (occ.target.kind === "constructor") local.ctor++;
      if (occ.target.kind === "definition" && occ.target.multi === true) local.multi++;
    }
  }
  let bytes: Uint8Array;
  try {
    bytes = encodeShard({
      paths,
      occ: Uint32Array.from(occArr),
      targets: Uint32Array.from(tgtArr),
      flags: Uint8Array.from(flagArr),
    });
  } catch {
    c.skipped["shard-invalid"] = (c.skipped["shard-invalid"] ?? 0) + 1;
    return null;
  }
  c.indexed++;
  c.total += local.total;
  c.answered += local.answered;
  c.ctor += local.ctor;
  c.external += local.external;
  c.multi += local.multi;
  for (const [r, n] of Object.entries(local.abstained) as [PyAbstainReason, number][])
    c.abstained[r] = (c.abstained[r] ?? 0) + n;
  return bytes;
}
