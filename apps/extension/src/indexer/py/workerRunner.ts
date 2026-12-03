// Python analyzer worker runner (CIB-29, ADR-0002 cancellation, ADR-0003 addendum). Pure: the Worker is injected through
// `createWorker`, so this module never touches a real Worker, a bundle, the offscreen handler or the network. The engine runs in a
// dedicated worker and cannot be interrupted from inside, so cancellation is `worker.terminate()`:
//  - `cancel` (or an aborted signal) terminates the worker and settles the job as `cancelled` at once; the host answers with
//    cancel-ack and publishes NO result for that job, even if the dead worker had already queued a reply;
//  - the engine inside the worker gets no cancellation token (it is never asked to stop, it is killed);
//  - the next job lazily respawns a fresh worker; replies are matched to the worker instance that produced them, so a reply from a
//    terminated instance is ignored;
//  - a worker error, a message error, a malformed reply or a failing `postMessage` is `unavailable`, never a hang or a throw.
// One job at a time (client.ts MAX_IN_FLIGHT): a second `run` while one is in flight is refused with `busy`, not queued.
// There are no timers: idle workers are kept until `dispose`, and the ack deadline is met by settling synchronously on cancel.
// Snapshot buffers are TRANSFERRED to the worker (the caller's views are detached after `run`); shard buffers come back by the
// worker's own transfer. No SharedArrayBuffer, no new wire message types: the runner/worker messages below are internal.
// Not wired into offscreenHandler.ts or any entrypoint yet; real Worker behaviour and the cancel latency are NOT_VERIFIED.

import { isSafePath, LIMITS } from "../../analyzer/protocol";
import type { PyIndexOutcome } from "./port";

/** The slice of `Worker` this runner uses; a fake implements it in tests. */
export type WorkerLike = {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
};

/** Runner to worker. `token` ties the reply to this run. */
export type PyWorkerRequest = { type: "index"; token: number; files: { path: string; bytes: Uint8Array }[] };
/** Worker to runner. A cancelled outcome is never sent: the worker is terminated instead. */
export type PyWorkerReply = {
  type: "outcome";
  token: number;
  outcome: Exclude<PyIndexOutcome, { status: "cancelled" }>;
};

export type PyRunJob = { id: string; files: ReadonlyMap<string, Uint8Array> };

/** Same vocabulary as the wire (`analyzer-error`) and the client (`busy`); no new reasons. */
export type PyRunUnavailableReason = "analyzer-error" | "busy";

export type PyRunOutcome =
  | Exclude<PyIndexOutcome, { status: "cancelled" }>
  | { status: "unavailable"; reason: PyRunUnavailableReason }
  /** Cancelled, aborted or disposed: the caller answers cancel-ack and publishes nothing. */
  | { status: "cancelled" };

export type PyWorkerRunner = {
  run(job: PyRunJob, signal?: AbortSignal): Promise<PyRunOutcome>;
  /** Terminate the in-flight job `id`. False when `id` is not the job in flight. */
  cancel(id: string): boolean;
  /** Terminate the worker and settle the in-flight job as cancelled. Later `run` calls are `unavailable`. */
  dispose(): void;
};

// Exact key set and plain-object check, as in analyzer/protocol.ts: arrays, class instances and extra keys are refused.
function plainObject(x: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) return null;
  const own = Object.keys(x);
  if (own.length !== keys.length || !keys.every((k) => own.includes(k))) return null;
  return x as Record<string, unknown>;
}

const isCount = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= LIMITS.maxCount;
const isName = (x: unknown): x is string => typeof x === "string" && x.length <= LIMITS.maxKeyField;
/** A plain object whose values are all counts (the `*ByReason` tables); keys are bounded names. */
const isCountTable = (x: unknown): boolean => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.entries(x).every(([k, v]) => isName(k) && isCount(v));
};

function validCoverage(x: unknown): boolean {
  const c = plainObject(x, ["engine", "files", "occurrences", "limits", "cancelled"]);
  if (c === null || typeof c["cancelled"] !== "boolean") return false;
  const engine = plainObject(c["engine"], ["id", "version"]);
  const f = plainObject(c["files"], ["indexed", "skipped", "skippedByReason", "ignored"]);
  const o = plainObject(c["occurrences"], [
    "total",
    "answered",
    "constructorToClass",
    "external",
    "abstained",
    "abstainedByReason",
    "multiDeclaration",
  ]);
  const l = plainObject(c["limits"], ["filesDropped", "totalStepsExhausted", "aborted"]);
  if (engine === null || f === null || o === null || l === null) return false;
  return (
    isName(engine["id"]) &&
    isName(engine["version"]) &&
    isCount(f["indexed"]) &&
    isCount(f["skipped"]) &&
    isCount(f["ignored"]) &&
    isCountTable(f["skippedByReason"]) &&
    ["total", "answered", "constructorToClass", "external", "abstained", "multiDeclaration"].every((k) =>
      isCount(o[k]),
    ) &&
    isCountTable(o["abstainedByReason"]) &&
    isCount(l["filesDropped"]) &&
    typeof l["totalStepsExhausted"] === "boolean" &&
    typeof l["aborted"] === "boolean"
  );
}

/**
 * Shape-check a worker reply; the worker is untrusted. Exact keys, a plain shards Map capped like a request (file count and total
 * bytes reuse LIMITS: one shard per file, and no single shard can exceed the total), safe shard paths, and only ArrayBuffer-backed
 * bytes (a SharedArrayBuffer view is refused). The shards' contents are validated later by the caller. Each property is read once.
 */
export function parsePyWorkerReply(x: unknown): PyWorkerReply | null {
  const r = plainObject(x, ["type", "token", "outcome"]);
  if (r === null || r["type"] !== "outcome" || !isCount(r["token"])) return null;
  const o = plainObject(r["outcome"], ["status", "shards", "coverage"]);
  if (o === null || (o["status"] !== "complete" && o["status"] !== "partial")) return null;
  const shards = o["shards"];
  const coverage = o["coverage"];
  if (!(shards instanceof Map) || shards.size > LIMITS.maxFiles || !validCoverage(coverage)) return null;
  let total = 0;
  for (const [k, v] of shards) {
    if (!isSafePath(k) || !(v instanceof Uint8Array) || !(v.buffer instanceof ArrayBuffer)) return null;
    total += v.byteLength;
    if (total > LIMITS.maxTotalBytes) return null;
  }
  return {
    type: "outcome",
    token: r["token"],
    outcome: { status: o["status"], shards, coverage } as PyWorkerReply["outcome"],
  };
}

/** Distinct transferable buffers behind the files; a duplicate in a transfer list would throw, so views sharing one are deduped. */
function transferList(files: readonly { bytes: Uint8Array }[]): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const f of files) if (f.bytes.buffer instanceof ArrayBuffer) seen.add(f.bytes.buffer);
  return [...seen];
}

type Active = { id: string; token: number; instance: WorkerLike; settle: (o: PyRunOutcome) => void };

export function createPyWorkerRunner(opts: { createWorker: () => WorkerLike }): PyWorkerRunner {
  let worker: WorkerLike | null = null;
  let active: Active | null = null;
  let nextToken = 0;
  let disposed = false;

  function kill(): void {
    const w = worker;
    worker = null;
    if (w === null) return;
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    try {
      w.terminate();
    } catch {
      // A worker that refuses to terminate is already unusable; it is dropped either way.
    }
  }

  function finish(job: Active, outcome: PyRunOutcome, keepWorker: boolean): void {
    if (active !== job) return;
    active = null;
    if (!keepWorker) kill();
    job.settle(outcome);
  }

  const fail = (job: Active): void => finish(job, { status: "unavailable", reason: "analyzer-error" }, false);

  function spawn(): WorkerLike {
    const instance = opts.createWorker();
    // Every handler checks the instance: events from a terminated or replaced worker reach no job.
    const current = (): Active | null =>
      active !== null && active.instance === instance && worker === instance ? active : null;
    instance.onmessage = (event) => {
      const job = current();
      if (job === null) return;
      try {
        const reply = parsePyWorkerReply(event.data);
        if (reply === null || reply.token !== job.token) {
          fail(job);
          return;
        }
        finish(job, reply.outcome, true);
      } catch {
        fail(job); // a throwing getter or proxy in the reply must not leave the job hanging
      }
    };
    // An error while idle poisons the worker: it is dropped so the next job respawns instead of posting to a dead instance.
    instance.onerror = () => {
      const job = current();
      if (job !== null) fail(job);
      else if (worker === instance) kill();
    };
    instance.onmessageerror = instance.onerror;
    worker = instance;
    return instance;
  }

  function run(job: PyRunJob, signal?: AbortSignal): Promise<PyRunOutcome> {
    if (disposed) return Promise.resolve({ status: "unavailable", reason: "analyzer-error" });
    if (active !== null) return Promise.resolve({ status: "unavailable", reason: "busy" });
    if (signal?.aborted === true) return Promise.resolve({ status: "cancelled" });
    return new Promise<PyRunOutcome>((resolve) => {
      let onAbort: (() => void) | null = null;
      const settle = (o: PyRunOutcome): void => {
        if (onAbort !== null) signal?.removeEventListener("abort", onAbort);
        resolve(o);
      };
      // A view over a SharedArrayBuffer cannot be transferred and would be shared with the worker: refuse before spawning.
      if ([...job.files.values()].some((b) => !(b.buffer instanceof ArrayBuffer))) {
        settle({ status: "unavailable", reason: "analyzer-error" });
        return;
      }
      let instance: WorkerLike;
      try {
        instance = worker ?? spawn();
      } catch {
        kill();
        settle({ status: "unavailable", reason: "analyzer-error" });
        return;
      }
      const entry: Active = { id: job.id, token: ++nextToken, instance, settle };
      active = entry;
      if (signal !== undefined) {
        onAbort = () => cancelEntry(entry);
        signal.addEventListener("abort", onAbort, { once: true });
      }
      const files = [...job.files].map(([path, bytes]) => ({ path, bytes }));
      const request: PyWorkerRequest = { type: "index", token: entry.token, files };
      try {
        instance.postMessage(request, transferList(files));
      } catch {
        fail(entry);
      }
    });
  }

  function cancelEntry(job: Active): boolean {
    if (active !== job) return false;
    finish(job, { status: "cancelled" }, false);
    return true;
  }

  return {
    run,
    cancel: (id) => active !== null && active.id === id && cancelEntry(active),
    dispose() {
      disposed = true;
      const job = active;
      if (job !== null) finish(job, { status: "cancelled" }, false);
      kill();
    },
  };
}
