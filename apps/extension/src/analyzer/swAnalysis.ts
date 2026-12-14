// Service-worker analysis step (CIB-28): turns a loaded snapshot into a verdict summary for the content script. The files the loader
// extracted go to the analyzer client as ONE payload object (the client's duplicate check compares distinct buffers only up to 4 MiB,
// so every retry passes the same reference), the verdict is paired with the key this module built, and the shards are published to
// the store for a complete verdict and, flagged partial, for a TypeScript/JavaScript partial verdict (ADR-0007 A5). The reply carries counts and reasons, never shards or paths. Fail closed: every failure is an
// `unavailable` reply, and "not found" is never derived here (that needs a complete verdict and a shard lookup).

import { isWellFormedKey, type SnapshotKey } from "../snapshot";
import type { SnapshotIdentity } from "../snapshot/identity";
import type { Coverage } from "../snapshotLoader";
import type { ShardStore } from "../store/shardStore";
import type { Cooperative } from "../sw/cooperative";
import { cacheClientVerdict } from "./analysisCache";
import {
  type AnalyzerLanguage,
  configFingerprint,
  configFingerprintSliced,
  snapshotKeyFor,
  TS_ANALYZER,
} from "./analysisKey";
import type { AnalyzerClient, CancelOutcome, ClientUnavailableReason, ClientVerdict } from "./client";
import { type FilesPayload, LIMITS, type PartialReason } from "./protocol";

/**
 * `internal-error`: this module failed before or around the client (e.g. the client could not be constructed); never a wire fault.
 * `no-host`: this browser offers no analyzer host (hostSelect.ts); no client or port was created.
 */
export type AnalysisUnavailableReason = ClientUnavailableReason | "payload-too-large" | "internal-error" | "no-host";

/**
 * What the content script learns: a verdict summary. `cached` says the shards were published to the store for this key: as a complete
 * snapshot for a `complete` reply, as an explicitly partial entry for a `partial` reply (never as complete).
 */
export type AnalysisReply =
  | { status: "complete"; indexed: number; skipped: number; cached: boolean }
  | { status: "partial"; reasons: readonly PartialReason[]; indexed: number; skipped: number; cached: boolean }
  | { status: "unavailable"; reason: AnalysisUnavailableReason };

export type AnalysisJob = {
  identity: SnapshotIdentity;
  language: AnalyzerLanguage;
  files: ReadonlyMap<string, Uint8Array>;
  coverage: Pick<Coverage, "complete">;
  /** Cancels this request's pending analysis and retry sleeps; overrides `AnalysisDeps.signal`. */
  signal?: AbortSignal;
  /**
   * Called with the offscreen client's cancel outcome each time an abort of `signal` makes this job cancel an analysis, so the caller
   * can report `acked` / `ack-timeout` honestly. Absent: the outcome is dropped, as before. A throwing hook is ignored.
   */
  onCancel?: (outcome: Promise<CancelOutcome>) => void;
  /** Real indexed-file counts (`done <= total`) while the offscreen indexer runs; absent for Python, which reports none. */
  onProgress?: (done: number, total: number) => void;
};

/** Never rejects. */
export type AnalyzeSnapshot = (job: AnalysisJob) => Promise<AnalysisReply>;

export type BusyBackoff = { attempts: number; baseMs: number; maxMs: number };
/** About 1.75 s in all (250, 500, 1000 ms): long enough for a finishing job, short enough that the page is told promptly. */
export const DEFAULT_BACKOFF: BusyBackoff = { attempts: 4, baseMs: 250, maxMs: 1000 };

export type AnalysisDeps = {
  /** Called only when there is something to analyze: the client (and with it the listener) does not exist before that. */
  client: () => AnalyzerClient;
  /** Opened only for a complete verdict and closed right after the write. */
  openStore: () => Promise<Pick<ShardStore, "putSnapshot" | "close">>;
  signal?: AbortSignal;
  backoff?: BusyBackoff;
  /** Resolves after `ms`, or early when `signal` aborts. Default: a timer that exists only while a retry is pending. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * CIB-26: builds the slicing helper for one request, given the predicate that turns true when that request is cancelled. With it
   * the payload, the fingerprint and the hand-over to the client run in slices, so a cancel queued behind them is acknowledged
   * within one slice. Absent (the worker host, tests): the same steps run synchronously, as before.
   */
  cooperative?: (stop: () => boolean) => Cooperative;
};

const unavailable = (reason: AnalysisUnavailableReason): AnalysisReply => ({ status: "unavailable", reason });

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Per-request cap on analyzable payload bytes in the service worker. The loader may hold up to 128 MiB; the SW path is bounded well
 * below that (and below the protocol's `LIMITS.maxTotalBytes`) because one request can hold the extracted files, their base64 form
 * (about 4/3 of the size) and a re-encoding on every `send-failed` retry at the same time. Over the cap the reply is
 * `unavailable/payload-too-large` and nothing is encoded. The figure is a budget, not a measurement (NOT_VERIFIED in a real worker).
 */
export const SW_MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

/** The loader's files as the one payload every attempt sends; null when it exceeds the protocol limits (never truncated). */
export function payloadOf(files: ReadonlyMap<string, Uint8Array>): FilesPayload | null {
  if (files.size > LIMITS.maxFiles) return null;
  let total = 0;
  const entries: { path: string; bytes: Uint8Array }[] = [];
  for (const [path, bytes] of files) {
    total += bytes.byteLength;
    if (total > Math.min(SW_MAX_PAYLOAD_BYTES, LIMITS.maxTotalBytes)) return null;
    entries.push({ path, bytes });
  }
  return { kind: "bytes", entries };
}

/** `payloadOf` in slices (CIB-26): the same payload (or null) for every input; "aborted" when `co`'s stop predicate fired. */
export async function payloadOfSliced(
  files: ReadonlyMap<string, Uint8Array>,
  co: Cooperative,
): Promise<FilesPayload | null | "aborted"> {
  if (files.size > LIMITS.maxFiles) return null;
  const cap = Math.min(SW_MAX_PAYLOAD_BYTES, LIMITS.maxTotalBytes);
  let total = 0;
  const entries: { path: string; bytes: Uint8Array }[] = [];
  const verdict = await co.eachSliced([...files], ([path, bytes]) => {
    total += bytes.byteLength;
    if (total > cap) return true;
    entries.push({ path, bytes });
    return false;
  });
  if (verdict === "aborted") return "aborted";
  return verdict === "stopped" ? null : { kind: "bytes", entries };
}

// A busy client frees up when the running job ends; a send that failed right after the document was created may succeed once its
// listener is registered. Both are retried, within the budget; everything else is final.
const RETRIABLE: ReadonlySet<ClientUnavailableReason> = new Set(["busy", "send-failed"]);

async function run(
  deps: AnalysisDeps,
  key: SnapshotKey,
  job: AnalysisJob,
  files: FilesPayload,
): Promise<ClientVerdict> {
  const { attempts, baseMs, maxMs } = deps.backoff ?? DEFAULT_BACKOFF;
  const signal = job.signal ?? deps.signal;
  const sleep = deps.sleep ?? defaultSleep;
  const inputComplete = job.coverage.complete;
  let verdict: ClientVerdict = { status: "unavailable", reason: "busy" };
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal?.aborted === true) return { status: "unavailable", reason: "cancelled" };
    const client = deps.client();
    const onAbort = (): void => {
      const outcome = client.cancel(key);
      try {
        job.onCancel?.(outcome);
      } catch {
        // an observer must not change the cancel
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      verdict = await client.analyze({
        key,
        language: job.language,
        files,
        inputComplete,
        ...(job.onProgress === undefined ? {} : { onProgress: job.onProgress }),
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (verdict.status !== "unavailable" || !RETRIABLE.has(verdict.reason)) return verdict;
    if (attempt < attempts - 1) await sleep(Math.min(maxMs, baseMs * 2 ** attempt), signal);
  }
  return verdict;
}

export function createAnalysis(deps: AnalysisDeps): AnalyzeSnapshot {
  return async (job) => {
    try {
      const co = deps.cooperative?.(() => (job.signal ?? deps.signal)?.aborted === true);
      const files = co === undefined ? payloadOf(job.files) : await payloadOfSliced(job.files, co);
      if (files === "aborted") return unavailable("cancelled");
      if (files === null) return unavailable("payload-too-large");
      const fingerprint =
        co === undefined
          ? await configFingerprint(job.files, job.language)
          : await configFingerprintSliced(job.files, job.language, co);
      if (fingerprint === null) return unavailable("cancelled");
      const key = snapshotKeyFor(job.identity, fingerprint, job.language);
      if (!isWellFormedKey(key)) return unavailable("bad-key");
      if (co !== undefined && !(await co.checkpoint())) return unavailable("cancelled");
      const verdict = await run(deps, key, job, files);
      switch (verdict.status) {
        case "unavailable":
          return unavailable(verdict.reason);
        case "partial":
        case "complete": {
          let cached = false;
          try {
            if (verdict.status === "complete" || key.analyzer.id === TS_ANALYZER.id) {
              const store = await deps.openStore();
              try {
                cached = (await cacheClientVerdict(store, key, verdict)).ok;
              } finally {
                store.close();
              }
            }
          } catch {
            // A store that cannot be opened or written does not change the verdict: the index was built, it is just not kept.
          }
          return verdict.status === "partial"
            ? { status: "partial", reasons: verdict.reasons, ...verdict.coverage, cached }
            : { status: "complete", ...verdict.coverage, cached };
        }
      }
    } catch {
      return unavailable("internal-error");
    }
  };
}
