// Python analyzer driver for the offscreen document (CIB-29). It sits between the analyzer protocol (protocol.ts) and the worker runner
// (workerRunner.ts) and decides what the runner is allowed to see and what is allowed back out:
//  - the input snapshot is validated BEFORE any worker exists: every key must satisfy `isSafePath` (the extractor's rules) and no two
//    keys may differ only by case; the file count and total bytes obey `LIMITS`; every view must be ArrayBuffer-backed. The driver's
//    key rules are never looser than the overlay's `validateSnapshotKeys` (a test pins that over a corpus), so the overlay is not
//    expected to refuse a snapshot this driver accepted. A bad snapshot is `files-unavailable` and no worker is spawned;
//  - a snapshot with no `.py`/`.pyi` file is also `files-unavailable`: the wire refuses a `complete` verdict that indexed nothing, and
//    an empty success could read as "no definitions";
//  - only `.py` and `.pyi` files are sent to the worker;
//  - one job in flight (a second `analyze` is `busy`, answered before any copy or key validation of its request; only the id and `timeoutMs` checks come first). The flag clears when
//    the awaiting continuation runs, so a `cancel` or `dispose` followed by `analyze` in the same synchronous turn is still `busy`; `cancel(id)` terminates the worker through the runner and the verdict is
//    `cancelled` (the runner settles inside `cancel`), with nothing published for that job;
//  - a deadline (`timeoutMs`, injected timers) terminates the worker and answers `analyzer-error`, never a hang; an invalid
//    `timeoutMs` makes every job `analyzer-error` (fail closed) instead of throwing; `analyze` never throws;
//  - the worker is untrusted: the runner validates the reply shape and LIMITS; this driver also cross-checks the reply against what it
//    sent. Every file sent is accounted for (`indexed + skipped === sent`), the shard count equals `indexed`, a `complete` reply
//    skipped nothing, every shard decodes under its own path, and every path a shard names is a file that was sent. Any mismatch is
//    `analyzer-error` and nothing is published (a reply that fails this must never reach the shard cache). This is deliberate for an
//    aborted partial reply too: if the worker's indexer aborted, `indexed + skipped < sent` (the unvisited files are not counted) and the
//    job is `analyzer-error`, never a partial verdict that could be cached.
// OWNERSHIP: the runner TRANSFERS the buffers of the files it is given (workerRunner.ts), which detaches every view over them. A Python
// view that owns its whole buffer exclusively (offset 0, full length, no non-Python view of the same buffer) is transferred as is, so the
// caller's view is detached after `analyze`; any other Python view is COPIED first, so views over a shared buffer (for example the
// non-Python files of one archive buffer) are never detached. Messages carry no SharedArrayBuffer.
// This module never creates a worker (`createWorker` is injected) and uses no eval, WebAssembly or network identifier, and it does not
// import the Pyright overlay, which is not in the offscreen chunk. It is not wired into the offscreen handler yet.

import { isSafePath, LIMITS, type PartialReason } from "../../analyzer/protocol";
import type { RefCoverage, RefsOmitted } from "../../analyzer/refCoverage";
import { type DefShard, decodeShard } from "../../defShard";
import { buildRefShards, DEFAULT_REF_CAPS } from "../usages";
import type { PyCoverage } from "./port";
import { type PyAnalyzeRequest, type PyAnalyzer, type PyAnalyzeVerdict, toWirePyVerdict } from "./wirePyVerdict";
import { createPyWorkerRunner, type PyWorkerRunner, type WorkerLike } from "./workerRunner";

// The verdict, request and analyzer types and `toWirePyVerdict` live in wirePyVerdict.ts so the offscreen handler can import them
// without reaching this module (and with it the worker runner and the shard codec); re-exported here for existing callers.
export { type PyAnalyzeRequest, type PyAnalyzer, type PyAnalyzeVerdict, toWirePyVerdict };

export type PyTimers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };

export type PyAnalyzerOptions = {
  createWorker: () => WorkerLike;
  /** Wall-clock budget of one job. Required: the caller owns the number (the client's own release timer is the outer bound). */
  timeoutMs: number;
  timers?: PyTimers;
};

const PY_SOURCE = /\.pyi?$/;

const defaultTimers: PyTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Same rules as the overlay's `validateSnapshotKeys` as far as the extension can know them: every key `isSafePath`, no case-only
 * collision. Returns the first offending key, or undefined.
 */
export function firstInvalidSnapshotKey(keys: Iterable<string>): string | undefined {
  const folded = new Set<string>();
  for (const key of keys) {
    if (!isSafePath(key)) return key;
    const f = key.toLowerCase();
    if (folded.has(f)) return key;
    folded.add(f);
  }
  return undefined;
}

/** The Python files to send (copied where they do not own their buffer), or null when the snapshot must be refused. */
function pythonInput(request: PyAnalyzeRequest): Map<string, Uint8Array> | null {
  if (request.files.size > LIMITS.maxFiles) return null;
  if (firstInvalidSnapshotKey(request.files.keys()) !== undefined) return null;
  let total = 0;
  const others = new Set<ArrayBufferLike>();
  for (const [path, bytes] of request.files) {
    if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer)) return null;
    total += bytes.byteLength;
    if (total > LIMITS.maxTotalBytes) return null;
    if (!PY_SOURCE.test(path)) others.add(bytes.buffer);
  }
  const out = new Map<string, Uint8Array>();
  for (const [path, bytes] of request.files) {
    if (!PY_SOURCE.test(path)) continue;
    const owns = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && !others.has(bytes.buffer);
    out.set(path, owns ? bytes : bytes.slice());
  }
  return out.size === 0 ? null : out;
}

/**
 * The worker's reply checked against what was sent: complete accounting, shard count, every shard decodes under its own path and names
 * only sent files. `complete` additionally requires that nothing was skipped. Returns the decoded shards, or null when the reply is not sound.
 */
function checkedReply(
  status: "complete" | "partial",
  shards: ReadonlyMap<string, Uint8Array>,
  coverage: PyCoverage,
  sent: ReadonlyMap<string, Uint8Array>,
): Map<string, DefShard> | null {
  const { indexed, skipped } = coverage.files;
  if (indexed + skipped !== sent.size || shards.size !== indexed) return null;
  if (status === "complete" && skipped !== 0) return null;
  const defs = new Map<string, DefShard>();
  for (const [path, bytes] of shards) {
    const decoded = decodeShard(bytes, path);
    if (!sent.has(path) || !decoded.ok || !decoded.shard.paths.every((p) => sent.has(p))) return null;
    defs.set(path, decoded.shard);
  }
  return defs;
}

/**
 * The CBXR set of a sound complete reply plus its coverage record (ADR-0012 section 5a). `refs` is undefined when it would not fit the
 * message's byte budget together with the shards (`coverage.omitted` "over-budget") or when producing it throws (`coverage.omitted`
 * "derivation-failed", counters zero): the analysis itself never fails because of them, and the omission is never silent. The shards are
 * never altered. Nothing consumes the result yet (PYTHON_ANALYSIS_ENABLED is false and nothing stores it). The derivation runs
 * synchronously after the job timer is cleared; its cost is bounded by the CBXR caps, acceptable while routing is off.
 */
export function refsOf(
  defs: ReadonlyMap<string, DefShard>,
  shards: ReadonlyMap<string, Uint8Array>,
  multi: number,
  maxTotal: number = LIMITS.maxTotalBytes,
): { refs?: Map<string, Uint8Array>; coverage: RefCoverage } {
  // A withheld set carries all-zero counters: they never exceed the wire caps, whatever the derivation produced, so a size or
  // derivation path can never make the verdict unparseable. A consumer ignores the counters when `omitted` is set.
  const withheld = (omitted: RefsOmitted): { coverage: RefCoverage } => ({
    coverage: {
      shardsComplete: 0,
      shardsPartial: 0,
      shardsOmittedCap: 0,
      shardsOmittedCodec: 0,
      symbols: 0,
      symbolsPartial: 0,
      abstained: 0,
      multi: 0,
      omitted,
    },
  });
  try {
    const built = buildRefShards(defs, DEFAULT_REF_CAPS);
    const c = built.coverage;
    const declaring = c.shardsComplete + c.shardsPartial + c.shardsOmittedCap + c.shardsOmittedCodec;
    let total = 0;
    for (const b of shards.values()) total += b.byteLength;
    for (const b of built.shards.values()) total += b.byteLength;
    const fitsWire =
      declaring <= LIMITS.maxFiles &&
      c.symbols <= LIMITS.maxCount &&
      c.symbolsPartial <= LIMITS.maxCount &&
      c.abstained <= LIMITS.maxCount &&
      multi <= LIMITS.maxCount;
    return built.shards.size <= LIMITS.maxFiles && total <= maxTotal && fitsWire
      ? { refs: built.shards, coverage: { ...c, multi } }
      : withheld("over-budget");
  } catch {
    return withheld("derivation-failed");
  }
}

const MAX_TIMER_MS = 2_147_483_647;
const failed: PyAnalyzeVerdict = { status: "unavailable", reason: "analyzer-error" };

export function createPyAnalyzer(opts: PyAnalyzerOptions): PyAnalyzer {
  const runner: PyWorkerRunner = createPyWorkerRunner({ createWorker: opts.createWorker });
  const timers = opts.timers ?? defaultTimers;
  let inFlight = false;
  const timeoutOk = Number.isSafeInteger(opts.timeoutMs) && opts.timeoutMs > 0 && opts.timeoutMs <= MAX_TIMER_MS;

  async function analyze(id: string, request: PyAnalyzeRequest, signal?: AbortSignal): Promise<PyAnalyzeVerdict> {
    try {
      if (!timeoutOk) return failed;
      if (!LIMITS.idPattern.test(id)) return { status: "unavailable", reason: "files-unavailable" };
      if (inFlight) return { status: "unavailable", reason: "busy" }; // before any copy or validation of this request
      const sent = pythonInput(request);
      if (sent === null) return { status: "unavailable", reason: "files-unavailable" };
      let timedOut = false;
      let settled = false;
      // A stale timer (one whose clear failed) must not cancel a later job that reuses the id.
      const handle = timers.set(() => {
        if (settled) return;
        timedOut = true;
        runner.cancel(id);
      }, opts.timeoutMs);
      let outcome: Awaited<ReturnType<PyWorkerRunner["run"]>>;
      inFlight = true;
      try {
        outcome = await runner.run({ id, files: sent }, signal);
      } finally {
        inFlight = false;
        settled = true;
        try {
          timers.clear(handle);
        } catch {
          // the timer callback is already inert
        }
      }
      if (outcome.status === "cancelled") return timedOut ? failed : { status: "cancelled" };
      if (outcome.status === "unavailable") {
        return { status: "unavailable", reason: outcome.reason === "busy" ? "busy" : "analyzer-error" };
      }
      const defs = checkedReply(outcome.status, outcome.shards, outcome.coverage, sent);
      if (defs === null) return failed;
      const reasons: PartialReason[] = [];
      if (!request.inputComplete) reasons.push("input-incomplete");
      if (outcome.status === "partial") reasons.push("index-partial");
      if (outcome.coverage.files.skipped > 0) reasons.push("files-skipped");
      const derived =
        reasons.length === 0 ? refsOf(defs, outcome.shards, outcome.coverage.occurrences.multiDeclaration) : undefined;
      return derived !== undefined
        ? {
            status: "complete",
            cacheable: true,
            shards: outcome.shards,
            ...(derived.refs === undefined ? {} : { refs: derived.refs }),
            refCoverage: derived.coverage,
            coverage: outcome.coverage,
          }
        : { status: "partial", cacheable: false, reasons, shards: outcome.shards, coverage: outcome.coverage };
    } catch {
      return failed; // timers.set threw, or the runner rejected (it never does): fail closed, never throw
    }
  }

  return { analyze, cancel: (id) => runner.cancel(id), dispose: () => runner.dispose() };
}
