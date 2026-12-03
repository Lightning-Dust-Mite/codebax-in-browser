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

import {
  isSafePath,
  LIMITS,
  type PartialReason,
  type UnavailableReason,
  type WireVerdict,
} from "../../analyzer/protocol";
import { decodeShard } from "../../defShard";
import type { PyCoverage } from "./port";
import { createPyWorkerRunner, type PyWorkerRunner, type WorkerLike } from "./workerRunner";

export type PyAnalyzeRequest = {
  files: ReadonlyMap<string, Uint8Array>;
  /** The loader's `coverage.complete`. */
  inputComplete: boolean;
};

export type PyAnalyzeVerdict =
  /** `busy` is local (one job at a time) and has no wire code; see `toWirePyVerdict`. */
  | { status: "unavailable"; reason: UnavailableReason | "busy" }
  | { status: "cancelled" }
  | { status: "complete"; cacheable: true; shards: Map<string, Uint8Array>; coverage: PyCoverage }
  | {
      status: "partial";
      cacheable: false;
      reasons: PartialReason[];
      shards: Map<string, Uint8Array>;
      coverage: PyCoverage;
    };

export type PyTimers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };

export type PyAnalyzerOptions = {
  createWorker: () => WorkerLike;
  /** Wall-clock budget of one job. Required: the caller owns the number (the client's own release timer is the outer bound). */
  timeoutMs: number;
  timers?: PyTimers;
};

export type PyAnalyzer = {
  /** Never throws. `id` must match `LIMITS.idPattern` (the protocol id) or the job is refused as `files-unavailable`. */
  analyze(id: string, request: PyAnalyzeRequest, signal?: AbortSignal): Promise<PyAnalyzeVerdict>;
  /** Terminate the job in flight; false when `id` is not that job. The verdict is settled as `cancelled` before this returns. */
  cancel(id: string): boolean;
  dispose(): void;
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
 * only sent files. `complete` additionally requires that nothing was skipped.
 */
function replyIsSound(
  status: "complete" | "partial",
  shards: ReadonlyMap<string, Uint8Array>,
  coverage: PyCoverage,
  sent: ReadonlyMap<string, Uint8Array>,
): boolean {
  const { indexed, skipped } = coverage.files;
  if (indexed + skipped !== sent.size || shards.size !== indexed) return false;
  if (status === "complete" && skipped !== 0) return false;
  for (const [path, bytes] of shards) {
    const decoded = decodeShard(bytes, path);
    if (!sent.has(path) || !decoded.ok || !decoded.shard.paths.every((p) => sent.has(p))) return false;
  }
  return true;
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
      if (!replyIsSound(outcome.status, outcome.shards, outcome.coverage, sent)) return failed;
      const reasons: PartialReason[] = [];
      if (!request.inputComplete) reasons.push("input-incomplete");
      if (outcome.status === "partial") reasons.push("index-partial");
      if (outcome.coverage.files.skipped > 0) reasons.push("files-skipped");
      return reasons.length === 0
        ? { status: "complete", cacheable: true, shards: outcome.shards, coverage: outcome.coverage }
        : { status: "partial", cacheable: false, reasons, shards: outcome.shards, coverage: outcome.coverage };
    } catch {
      return failed; // timers.set threw, or the runner rejected (it never does): fail closed, never throw
    }
  }

  return { analyze, cancel: (id) => runner.cancel(id), dispose: () => runner.dispose() };
}

/** The wire form of a non-cancelled verdict; `busy` has no wire code and is reported as `analyzer-error`. */
export function toWirePyVerdict(v: Exclude<PyAnalyzeVerdict, { status: "cancelled" }>): WireVerdict {
  if (v.status === "unavailable")
    return { status: "unavailable", reason: v.reason === "busy" ? "analyzer-error" : v.reason };
  const shards = [...v.shards].map(([path, bytes]) => ({ path, bytes }));
  const coverage = { indexed: v.coverage.files.indexed, skipped: v.coverage.files.skipped };
  return v.status === "complete"
    ? { status: "complete", shards, coverage }
    : { status: "partial", reasons: v.reasons, shards, coverage };
}
