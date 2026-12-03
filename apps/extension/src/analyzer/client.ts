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
  | "protocol-error";

export type ClientVerdict =
  | Exclude<WireVerdict, { status: "unavailable" }>
  | { status: "unavailable"; reason: ClientUnavailableReason };

export type AnalyzeInput = { key: SnapshotKey; language: string; files: FilesPayload; inputComplete: boolean };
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
  promise: Promise<ClientVerdict>;
  settle: (v: ClientVerdict) => void;
  timer: Timer | undefined;
};
type Cancelling = { finish: (o: CancelOutcome, released: boolean) => void };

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
      cancelling.set(job.id, { finish });
      // The ack window only reports; the release window is the hard stop that forces the offscreen document down.
      timers.push(setTimeout(() => resolve("ack-timeout"), cancelAckMs));
      timers.push(setTimeout(() => finish("ack-timeout", false), releaseMs));
      opts.port.send(wrap({ type: "cancel", id: job.id })).catch(() => finish("ack-timeout", false));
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
      if (existing !== undefined) return existing.promise;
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
        promise,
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
      opts.port.send(request).catch(() => {
        if (byId.get(id) === job) settle(job, unavailable("send-failed"));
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
      for (const job of [...byId.values()]) settle(job, unavailable("cancelled"));
    },
  };
}
