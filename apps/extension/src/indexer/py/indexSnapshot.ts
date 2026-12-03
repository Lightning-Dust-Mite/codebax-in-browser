// Whole-snapshot Python definition indexer driver (CIB-29 phase 1). It owns everything except name resolution: ordering, bounds,
// cooperative cancellation, validation of what the engine returns, the CBXS shard writer, and the coverage/abstention counts.
// The engine (a `PyEngine`) is injected; which one is OPEN (see port.ts).
//
// Determinism: files are processed in sorted key order, occurrences are sorted by (line, start), and the shard path table is built
// in first-use order, so the same snapshot and engine give byte-identical shards. The driver is synchronous; cancellation is
// checked before each file and inside `ctx.step`. Hard termination of a runaway engine call is the offscreen worker's job later.

import { encodeShard, FLAG_ABSTAIN, FLAG_EXTERNAL, MAX_PATH_TABLE_BYTES, MAX_PATHS } from "../../defShard";
import {
  type CancellationToken,
  DEFAULT_PY_LIMITS,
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

function validPos(p: PyPosition): boolean {
  return Number.isInteger(p.line) && Number.isInteger(p.col) && p.line >= 1 && p.col >= 0;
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
  let totalExhausted = false;
  let totalSteps = 0;
  const isCancelled = (): boolean => {
    if (options.cancel?.isCancellationRequested()) cancelled = true;
    return cancelled;
  };
  const shards = new Map<string, Uint8Array>();

  for (const [i, path] of vfs.paths.entries()) {
    if (isCancelled()) break;
    if (totalExhausted) {
      skip("not-analyzed", vfs.paths.length - i);
      break;
    }
    const text = vfs.readText(path);
    if (text === undefined) {
      skip("not-utf8");
      continue;
    }
    let fileSteps = 0;
    let depth = 0;
    const ctx: PyAnalysisContext = {
      vfs,
      step(n = 1) {
        if (isCancelled()) throw new PyCancelled();
        fileSteps += n;
        totalSteps += n;
        if (fileSteps > limits.maxStepsPerFile) throw new PyLimitError("step-budget");
        if (totalSteps > limits.maxStepsTotal) throw new PyLimitError("total-step-budget");
      },
      enter() {
        if (++depth > limits.maxDepth) throw new PyLimitError("depth-limit");
      },
      leave() {
        depth--;
      },
    };
    let found: readonly PyOccurrence[];
    try {
      found = engine.analyzeFile({ path, text }, ctx);
    } catch (e) {
      if (e instanceof PyCancelled) break;
      if (e instanceof PyLimitError) {
        if (e.reason === "total-step-budget") {
          totalExhausted = true;
          skip("step-budget");
          continue;
        }
        skip(e.reason);
        continue;
      }
      skip("engine-error");
      continue;
    }
    const bytes = writeShard(path, found, c, vfs);
    if (bytes !== null) shards.set(path, bytes);
  }
  if (isCancelled()) cancelled = true;

  const skippedTotal = Object.values(c.skipped).reduce((a, b) => a + (b ?? 0), 0);
  const coverage: PyCoverage = {
    engine: { id: engine.id, version: engine.version },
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
    limits: { filesDropped: vfs.filesDropped, totalStepsExhausted: totalExhausted, aborted: false },
    cancelled,
  };
  if (cancelled) return { status: "cancelled", coverage };
  return { status: skippedTotal === 0 ? "complete" : "partial", shards, coverage };
}

/** Validate the engine's occurrences and encode them; null (and a counted skip) when the file cannot be written. */
function writeShard(key: string, found: readonly PyOccurrence[], c: Counters, vfs: PySnapshotVfs): Uint8Array | null {
  const sorted = [...found].sort((a, b) => a.line - b.line || a.start - b.start);
  const paths: string[] = [key];
  const pathIndex = new Map<string, number>([[key, 0]]);
  let pathBytes = encoder.encode(key).length;
  const rows: Row[] = [];
  let prevLine = 0;
  let prevEnd = 0;
  for (const occ of sorted) {
    const ok =
      Number.isInteger(occ.line) &&
      Number.isInteger(occ.start) &&
      Number.isInteger(occ.end) &&
      occ.line >= 1 &&
      occ.start >= 0 &&
      occ.end > occ.start &&
      !(occ.line === prevLine && occ.start < prevEnd);
    if (!ok) {
      c.skipped["contract-violation"] = (c.skipped["contract-violation"] ?? 0) + 1;
      return null;
    }
    prevLine = occ.line;
    prevEnd = occ.end;
    const t = occ.target;
    let pos: PyPosition | null = null;
    if (t.kind === "definition") pos = t.at;
    else if (t.kind === "constructor") pos = t.cls;
    if (pos !== null && !validPos(pos)) {
      c.skipped["contract-violation"] = (c.skipped["contract-violation"] ?? 0) + 1;
      return null;
    }
    if (t.kind === "external") rows.push({ occ, target: null, flag: FLAG_EXTERNAL, reason: null });
    else if (t.kind === "abstain") rows.push({ occ, target: null, flag: FLAG_ABSTAIN, reason: t.reason });
    else rows.push({ occ, target: pos, flag: 0, reason: null });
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
