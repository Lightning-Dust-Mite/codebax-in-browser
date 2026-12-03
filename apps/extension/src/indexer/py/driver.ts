// Python analyzer driver for the offscreen document (CIB-29). It sits between the analyzer protocol (protocol.ts) and the worker runner
// (workerRunner.ts) and decides what the runner is allowed to see and what is allowed back out:
//  - the input snapshot is validated BEFORE any worker exists: every key must satisfy `isSafePath` (the extractor's rules, which the
//    overlay's `validateSnapshotKeys` is never looser than; a test pins that), no two keys may differ only by case, the file count and
//    total bytes obey `LIMITS`, and every view must be ArrayBuffer-backed. A bad snapshot is `files-unavailable`, no worker is spawned;
//  - only `.py` and `.pyi` files are sent to the worker; the rest of the snapshot is never copied or detached;
//  - one job in flight (a second `analyze` is `busy`); `cancel(id)` terminates the worker through the runner and the verdict is
//    `cancelled` synchronously (the runner settles inside `cancel`), with nothing published for that job;
//  - a deadline (`timeoutMs`, injected timers) terminates the worker and answers `analyzer-error`, never a hang;
//  - the worker is untrusted: the runner validates the reply shape and LIMITS; this driver additionally requires every returned shard to
//    decode under its own path and to belong to a submitted Python file, else the job is `analyzer-error` and nothing is published.
// OWNERSHIP: the runner TRANSFERS the Python files' ArrayBuffers to the worker (documented in workerRunner.ts). After `analyze` the
// caller's views over those buffers are detached; pass bytes this job owns. Messages carry no SharedArrayBuffer.
// This module never creates a Worker (`createWorker` is injected), so no Worker, eval, WebAssembly or network name appears here, and it
// does not import the Pyright overlay, which is not in the offscreen chunk. It is not wired into the offscreen handler yet.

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

/** The Python files to send, or null when the snapshot must be refused. */
function pythonInput(request: PyAnalyzeRequest): Map<string, Uint8Array> | null {
  if (request.files.size > LIMITS.maxFiles) return null;
  if (firstInvalidSnapshotKey(request.files.keys()) !== undefined) return null;
  let total = 0;
  const out = new Map<string, Uint8Array>();
  for (const [path, bytes] of request.files) {
    if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer)) return null;
    total += bytes.byteLength;
    if (total > LIMITS.maxTotalBytes) return null;
    if (PY_SOURCE.test(path)) out.set(path, bytes);
  }
  return out;
}

/** Every shard decodes under its own path and belongs to a submitted file; the worker's contents are not trusted. */
function shardsAreSound(shards: ReadonlyMap<string, Uint8Array>, sent: ReadonlyMap<string, Uint8Array>): boolean {
  for (const [path, bytes] of shards) {
    if (!sent.has(path) || !decodeShard(bytes, path).ok) return false;
  }
  return true;
}

export function createPyAnalyzer(opts: PyAnalyzerOptions): PyAnalyzer {
  const runner: PyWorkerRunner = createPyWorkerRunner({ createWorker: opts.createWorker });
  const timers = opts.timers ?? defaultTimers;

  async function analyze(id: string, request: PyAnalyzeRequest, signal?: AbortSignal): Promise<PyAnalyzeVerdict> {
    if (!LIMITS.idPattern.test(id)) return { status: "unavailable", reason: "files-unavailable" };
    const sent = pythonInput(request);
    if (sent === null) return { status: "unavailable", reason: "files-unavailable" };
    let timedOut = false;
    const handle = timers.set(() => {
      timedOut = true;
      runner.cancel(id);
    }, opts.timeoutMs);
    let outcome: Awaited<ReturnType<PyWorkerRunner["run"]>>;
    try {
      outcome = await runner.run({ id, files: sent }, signal);
    } catch {
      return { status: "unavailable", reason: "analyzer-error" }; // the runner never rejects; defensive only
    } finally {
      timers.clear(handle);
    }
    if (outcome.status === "cancelled") {
      return timedOut ? { status: "unavailable", reason: "analyzer-error" } : { status: "cancelled" };
    }
    if (outcome.status === "unavailable") {
      return { status: "unavailable", reason: outcome.reason === "busy" ? "busy" : "analyzer-error" };
    }
    if (!shardsAreSound(outcome.shards, sent)) return { status: "unavailable", reason: "analyzer-error" };
    const reasons: PartialReason[] = [];
    if (!request.inputComplete) reasons.push("input-incomplete");
    if (outcome.status === "partial") reasons.push("index-partial");
    if (outcome.coverage.files.skipped > 0) reasons.push("files-skipped");
    return reasons.length === 0
      ? { status: "complete", cacheable: true, shards: outcome.shards, coverage: outcome.coverage }
      : { status: "partial", cacheable: false, reasons, shards: outcome.shards, coverage: outcome.coverage };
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
