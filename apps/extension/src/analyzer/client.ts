// Service-worker side of the analyzer protocol (CIB-27). It replaces the `unavailableClient` stub with a client that speaks the
// validated protocol through an injectable port. Fail closed: a timeout, a send failure, a forged or malformed reply, an error
// message or a verdict that contradicts the request ALL become an `unavailable` verdict, never an empty successful result.
// One in-flight job per snapshot key: a second request for the same key shares the first job's promise. Cancel targets: the
// offscreen side acknowledges within `cancelAckMs`, and gets `releaseMs` to free its resources before the client forces release.

import { isWellFormedKey, keyString, type SnapshotKey } from "../snapshot";
import {
  type AnalyzerPort,
  type FilesPayload,
  LIMITS,
  type MessageSender,
  type OffscreenToSw,
  type ProgressPhase,
  parseOffscreenToSw,
  peekId,
  type ResultMsg,
  senderIsOffscreen,
  type WireVerdict,
  wrap,
} from "./protocol";

export type ClientUnavailableReason =
  | Extract<WireVerdict, { status: "unavailable" }>["reason"]
  | "timeout"
  | "cancelled"
  | "bad-key"
  | "send-failed"
  | "offscreen-error"
  | "conflicting-request"
  | "busy"
  | "protocol-error";

export type ClientVerdict =
  | Exclude<WireVerdict, { status: "unavailable" }>
  | { status: "unavailable"; reason: ClientUnavailableReason };

export type AnalyzeInput = {
  key: SnapshotKey;
  language: string;
  files: FilesPayload;
  inputComplete: boolean;
  /** Real file counts from the offscreen indexer (`done <= total`, validated by the protocol parser). Only the request that starts a job is called back. */
  onProgress?: (done: number, total: number) => void;
};
export type CancelOutcome = "acked" | "ack-timeout" | "not-running";

export type ClientOptions = {
  port: AnalyzerPort;
  runtimeId: string;
  /** The offscreen document URL (`chrome.runtime.getURL("offscreen.html")`): the only accepted reply origin. */
  offscreenUrl: string;
  /** Close/recreate the offscreen document: called when a cancelled job did not release its resources in time. */
  forceRelease: () => void;
  timeoutMs?: number;
  cancelAckMs?: number;
  releaseMs?: number;
  newId?: () => string;
  onProgress?: (key: SnapshotKey, phase: ProgressPhase) => void;
};

/** Concurrent analyze jobs per client (active-peak footprint: one request and one reply, each at most LIMITS.maxTotalBytes). */
export const MAX_IN_FLIGHT = 1;

export const DEFAULTS = { timeoutMs: 120_000, cancelAckMs: 250, releaseMs: 30_000, finishedMemory: 1024 } as const;

export interface AnalyzerClient {
  analyze(input: AnalyzeInput): Promise<ClientVerdict>;
  /** Cancel the in-flight job for this key; the pending `analyze` resolves `unavailable/cancelled` immediately. */
  cancel(key: SnapshotKey): Promise<CancelOutcome>;
  dispose(): void;
}

type Timer = ReturnType<typeof setTimeout>;
type Job = {
  id: string;
  key: SnapshotKey;
  keyStr: string;
  inputComplete: boolean;
  language: string;
  files: FilesPayload;
  promise: Promise<ClientVerdict>;
  onProgress: AnalyzeInput["onProgress"];
  settle: (v: ClientVerdict) => void;
  timer: Timer | undefined;
};
type Cancelling = { finish: (o: CancelOutcome, released: boolean) => void; clear: () => void };

/** Upper bound on the bytes compared byte-for-byte when deciding that two requests are the same; beyond it they conflict. */
export const SAME_FILES_COMPARE_BUDGET = 4 * 1024 * 1024;

/**
 * Same payload, or identical entries (path and content). Anything else is a different request. Cost is bounded: the same
 * reference (payload or buffer) and any length mismatch decide without reading content; distinct buffers of equal length are
 * compared only while the running total stays within SAME_FILES_COMPARE_BUDGET, and a request over it is refused as conflicting
 * (fail closed) instead of costing O(total bytes) on every duplicate call.
 */
function sameFiles(a: FilesPayload, b: FilesPayload): boolean {
  if (a === b) return true;
  if (a.kind === "ref" || b.kind === "ref") return a.kind === "ref" && b.kind === "ref" && a.ref === b.ref;
  if (a.entries.length !== b.entries.length) return false;
  const other = new Map(b.entries.map((e) => [e.path, e.bytes]));
  let budget = SAME_FILES_COMPARE_BUDGET;
  for (const e of a.entries) {
    const o = other.get(e.path);
    if (o === undefined || o.byteLength !== e.bytes.byteLength) return false;
    if (o === e.bytes) continue;
    budget -= e.bytes.byteLength;
    if (budget < 0) return false;
    for (let i = 0; i < o.byteLength; i++) if (o[i] !== e.bytes[i]) return false;
  }
  return true;
}

const unavailable = (reason: ClientUnavailableReason): ClientVerdict => ({ status: "unavailable", reason });

/** Does the verdict agree with what the request said? The loader's `inputComplete` gate lives here. */
function contradictsRequest(job: Job, msg: ResultMsg): boolean {
  const v = msg.verdict;
  if (v.status === "complete") return !job.inputComplete;
  if (v.status === "partial") return !job.inputComplete && !v.reasons.includes("input-incomplete");
  return false;
}

export function createAnalyzerClient(opts: ClientOptions): AnalyzerClient {
  const timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs;
  const cancelAckMs = opts.cancelAckMs ?? DEFAULTS.cancelAckMs;
  const releaseMs = opts.releaseMs ?? DEFAULTS.releaseMs;
  const newId = opts.newId ?? ((): string => crypto.randomUUID());
  const byId = new Map<string, Job>();
  const byKey = new Map<string, Job>();
  const cancelling = new Map<string, Cancelling>();
  const finished = new Set<string>();

  const remember = (id: string): void => {
    finished.add(id);
    if (finished.size > DEFAULTS.finishedMemory) finished.delete(finished.values().next().value as string);
  };

  /** Never throws: a port that throws synchronously or rejects both count as a failed send. */
  async function safeSend(message: unknown): Promise<boolean> {
    try {
      await opts.port.send(message);
      return true;
    } catch {
      return false;
    }
  }

  function detach(job: Job): void {
    if (job.timer !== undefined) clearTimeout(job.timer);
    byId.delete(job.id);
    if (byKey.get(job.keyStr) === job) byKey.delete(job.keyStr);
    remember(job.id);
  }

  function settle(job: Job, v: ClientVerdict): void {
    detach(job);
    job.settle(v);
  }

  function startCancel(job: Job, why: ClientUnavailableReason): Promise<CancelOutcome> {
    settle(job, unavailable(why));
    return new Promise<CancelOutcome>((resolve) => {
      let done = false;
      const timers: Timer[] = [];
      const finish = (outcome: CancelOutcome, released: boolean): void => {
        if (done) return;
        done = true;
        for (const t of timers) clearTimeout(t);
        cancelling.delete(job.id);
        if (!released) opts.forceRelease();
        resolve(outcome);
      };
      cancelling.set(job.id, {
        finish,
        clear: () => {
          for (const t of timers) clearTimeout(t);
          resolve("ack-timeout");
        },
      });
      // The ack window only reports; the release window is the hard stop that forces the offscreen document down.
      timers.push(setTimeout(() => resolve("ack-timeout"), cancelAckMs));
      timers.push(setTimeout(() => finish("ack-timeout", false), releaseMs));
      void safeSend(wrap({ type: "cancel", id: job.id })).then((sent) => {
        if (!sent) finish("ack-timeout", false);
      });
    });
  }

  function onMessage(message: unknown, sender: MessageSender): void {
    if (!senderIsOffscreen(sender, opts.runtimeId, opts.offscreenUrl)) return; // forged or foreign: never touches a job
    const parsed = parseOffscreenToSw(message);
    const id = parsed.ok ? parsed.value.id : peekId(message);
    if (id === null) return;
    const cancel = cancelling.get(id);
    if (cancel !== undefined) {
      // After a cancel, any terminal message (or an invalid one) from the offscreen side means it is done with the job.
      if (!parsed.ok || parsed.value.type !== "progress")
        cancel.finish(parsed.ok && parsed.value.type === "cancel-ack" ? "acked" : "ack-timeout", true);
      return;
    }
    const job = byId.get(id);
    if (job === undefined) return; // unknown or already finished: a replay or a spoof
    if (parsed.ok) handleForJob(job, parsed.value);
    else settle(job, unavailable("protocol-error"));
  }

  function handleForJob(job: Job, msg: OffscreenToSw): void {
    switch (msg.type) {
      case "progress":
        opts.onProgress?.(job.key, msg.phase);
        if (msg.done !== undefined && msg.total !== undefined) {
          try {
            job.onProgress?.(msg.done, msg.total);
          } catch {
            // an observer must not change the job
          }
        }
        return;
      case "result":
        settle(job, contradictsRequest(job, msg) ? unavailable("protocol-error") : msg.verdict);
        return;
      case "error":
        settle(job, unavailable("offscreen-error"));
        return;
      case "cancel-ack": // never asked to cancel this job
        settle(job, unavailable("protocol-error"));
        return;
    }
  }

  const unsubscribe = opts.port.subscribe(onMessage);

  return {
    analyze(input) {
      if (!isWellFormedKey(input.key)) return Promise.resolve(unavailable("bad-key"));
      const keyStr = keyString(input.key);
      const existing = byKey.get(keyStr);
      if (existing !== undefined) {
        // Sharing a job is safe only for the same question: a different inputComplete, language or file set must never be
        // answered with the other request's verdict (a `complete` for incomplete input would be cached as the whole snapshot).
        const same =
          existing.inputComplete === input.inputComplete &&
          existing.language === input.language &&
          sameFiles(existing.files, input.files);
        return same ? existing.promise : Promise.resolve(unavailable("conflicting-request"));
      }
      // One analyze in flight (or still being cancelled) per client: each can hold up to 64 MiB in both contexts, so a second
      // key is refused with `busy` rather than queued (the caller retries). The same key still shares the first job above.
      if (byId.size + cancelling.size >= MAX_IN_FLIGHT) return Promise.resolve(unavailable("busy"));
      const id = newId();
      // The id is ours: a malformed, reused or still-pending id would let a stale reply be taken for a fresh one.
      if (!LIMITS.idPattern.test(id) || byId.has(id) || finished.has(id) || cancelling.has(id))
        return Promise.resolve(unavailable("protocol-error"));
      let settleFn: (v: ClientVerdict) => void = () => undefined;
      const promise = new Promise<ClientVerdict>((r) => {
        settleFn = r;
      });
      const job: Job = {
        id,
        key: input.key,
        keyStr,
        inputComplete: input.inputComplete,
        language: input.language,
        files: input.files,
        promise,
        onProgress: input.onProgress,
        settle: settleFn,
        timer: undefined,
      };
      byId.set(id, job);
      byKey.set(keyStr, job);
      job.timer = setTimeout(() => void startCancel(job, "timeout"), timeoutMs);
      const request = wrap({
        type: "analyze" as const,
        id,
        key: input.key,
        language: input.language,
        files: input.files,
        inputComplete: input.inputComplete,
      });
      void safeSend(request).then((sent) => {
        if (!sent && byId.get(id) === job) settle(job, unavailable("send-failed"));
      });
      return promise;
    },
    cancel(key) {
      if (!isWellFormedKey(key)) return Promise.resolve("not-running");
      const job = byKey.get(keyString(key));
      return job === undefined ? Promise.resolve("not-running") : startCancel(job, "cancelled");
    },
    dispose() {
      unsubscribe();
      for (const c of [...cancelling.values()]) c.clear();
      cancelling.clear();
      for (const job of [...byId.values()]) {
        settle(job, unavailable("cancelled"));
        void safeSend(wrap({ type: "cancel", id: job.id })); // best effort: free the offscreen side
      }
    },
  };
}
