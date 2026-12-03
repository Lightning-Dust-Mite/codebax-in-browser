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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Shape-check a worker reply; the worker is untrusted. The shards' contents are validated later by the caller. */
export function parsePyWorkerReply(x: unknown): PyWorkerReply | null {
  if (!isObject(x) || x.type !== "outcome" || typeof x.token !== "number" || !isObject(x.outcome)) return null;
  const o = x.outcome;
  if (o.status !== "complete" && o.status !== "partial") return null;
  if (!(o.shards instanceof Map) || !isObject(o.coverage)) return null;
  for (const [k, v] of o.shards) if (typeof k !== "string" || !(v instanceof Uint8Array)) return null;
  return x as PyWorkerReply;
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
      const reply = parsePyWorkerReply(event.data);
      if (reply === null || reply.token !== job.token) {
        fail(job);
        return;
      }
      finish(job, reply.outcome, true);
    };
    instance.onerror = () => {
      const job = current();
      if (job !== null) fail(job);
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
