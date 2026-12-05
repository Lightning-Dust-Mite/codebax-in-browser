// Snapshot loading (CIB-26): download a commit tarball and turn it into files through the VERIFIED extractor
// (`extractSnapshot`): wrapper SHA must equal the requested commit, only allowlisted sources are kept, hostile paths and
// corrupt or bomb archives are refused, and the gzip trailer is validated. The commit identity is decided before this runs
// (`identifyCommit` plus the repository id from the API); this module only turns that verified identity into files plus an
// honest coverage report. A partial read is returned as a partial read (`coverage.complete === false`), never as the whole
// repository, and a refusal is a typed failure that carries no files.

import { type FetchOptions, fetchSnapshotTar } from "./fetcher";
import { type Clock, DEFAULT_PHASE_BUDGETS, defaultClock, usableMillis } from "./phaseBudgets";
import {
  type Coverage as ExtractCoverage,
  type ExtractLimits,
  extractSnapshot,
  type RefusalReason,
} from "./snapshot/extract";
import type { SnapshotIdentity } from "./snapshot/identity";

/** The extractor's coverage plus `complete`: true only when the whole archive was read, kept and no source file was dropped. */
export type Coverage = ExtractCoverage & { complete: boolean };

export type SnapshotFiles = { files: Map<string, Uint8Array>; coverage: Coverage };

export type LoadFailure =
  | "not-found"
  | "rate-limited"
  | "too-large"
  | "off-allowlist"
  | "unexpected-redirect"
  | "invalid-target"
  | "http-error"
  | "network-error"
  | "aborted"
  /** The download phase ran past its budget (`DEFAULT_PHASE_BUDGETS.downloadMillis`). */
  | "timeout"
  /** The decompress/untar phase ran past its budget (`DEFAULT_PHASE_BUDGETS.extractMillis`). */
  | "extract-timeout"
  /** The archive was refused by the verified extractor (wrong commit, hostile path, corrupt or bomb archive...). */
  | RefusalReason;

export type LoadOutcome =
  | ({ ok: true } & SnapshotFiles)
  | { ok: false; reason: LoadFailure; retryAfterMs?: number; status?: number };

/**
 * What the loader can say about its own progress, and nothing it cannot measure: `done` counts compressed bytes received; `total` is
 * the response's Content-Length and is absent when the header is missing or untrusted. Extraction reports the phase only (the
 * extractor has no entry counter yet).
 */
export type LoadProgress = { phase: "downloading"; done: number; total?: number } | { phase: "extracting" };

export type LoadOptions = {
  fetch?: Omit<FetchOptions, "signal" | "compressed">;
  limits?: Partial<ExtractLimits>;
  signal?: AbortSignal;
  /** Optional observer; a throwing observer is ignored and never changes the outcome. */
  onProgress?: (progress: LoadProgress) => void;
  /** Monotonic millisecond clock for the phase budgets; tests inject one. Defaults to `performance.now`. */
  now?: Clock;
};

/**
 * The body as one buffer. With a trusted-size hint the buffer is allocated once and filled in place (peak is the body size, not
 * twice it); a body longer than the hint, or no hint, falls back to chunks plus one final copy. `signal` abort cancels a pending
 * read (a stalled download), which ends the stream early: the caller must check the signal afterwards.
 */
async function readAll(
  stream: ReadableStream<Uint8Array>,
  hint: number | undefined,
  signal: AbortSignal,
  expired: () => boolean,
  onBytes?: (received: number) => void,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    let buf: Uint8Array = new Uint8Array(hint ?? 0);
    let filled = 0;
    let chunks: Uint8Array[] | undefined;
    let received = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      // The clock budget is checked per received chunk; the real timer (`AbortSignal.timeout`) still covers a stalled body.
      if (expired()) {
        void reader.cancel().catch(() => undefined);
        throw new Error("download budget");
      }
      received += next.value.length;
      onBytes?.(received);
      if (chunks === undefined && filled + next.value.length <= buf.length) {
        buf.set(next.value, filled);
        filled += next.value.length;
        continue;
      }
      chunks ??= filled > 0 ? [buf.subarray(0, filled)] : [];
      chunks.push(next.value);
      filled += next.value.length;
    }
    if (chunks === undefined) return filled === buf.length ? buf : buf.subarray(0, filled);
    buf = new Uint8Array(filled);
    let at = 0;
    for (const c of chunks) {
      buf.set(c, at);
      at += c.length;
    }
    return buf;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Download-phase default cap on compressed bytes: bigger bodies would exceed the 256 MiB inflate cap anyway (`too-large`). */
const DEFAULT_MAX_COMPRESSED = 64_000_000;
const DEFAULT_DOWNLOAD_MILLIS = DEFAULT_PHASE_BUDGETS.downloadMillis;

export async function loadSnapshot(identity: SnapshotIdentity, options: LoadOptions = {}): Promise<LoadOutcome> {
  // The download is time-capped like the extraction: a stalled body must not hold the service worker forever.
  const millis = usableMillis(options.limits?.maxMillis, DEFAULT_DOWNLOAD_MILLIS);
  const now = options.now ?? defaultClock;
  const startedAt = now();
  let overBudget = false;
  const expired = (): boolean => {
    if (!overBudget && now() - startedAt > millis) overBudget = true;
    return overBudget;
  };
  const timeout = AbortSignal.timeout(millis);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  const stopped = (): LoadFailure | null =>
    options.signal?.aborted === true ? "aborted" : timeout.aborted || overBudget ? "timeout" : null;
  const report = (p: LoadProgress): void => {
    try {
      options.onProgress?.(p);
    } catch {
      // an observer must not change the load
    }
  };
  report({ phase: "downloading", done: 0 });
  const got = await fetchSnapshotTar(identity.owner, identity.repo, identity.sha, {
    maxCompressedBytes: DEFAULT_MAX_COMPRESSED,
    ...options.fetch,
    signal,
    compressed: true,
  });
  switch (got.kind) {
    case "ok":
      break;
    case "rate-limited":
      return got.retryAfterMs === undefined
        ? { ok: false, reason: "rate-limited" }
        : { ok: false, reason: "rate-limited", retryAfterMs: got.retryAfterMs };
    case "http-error":
      return { ok: false, reason: "http-error", status: got.status };
    case "network-error":
      return { ok: false, reason: (got.aborted ? stopped() : null) ?? "network-error" };
    default:
      return { ok: false, reason: got.kind };
  }
  let gz: Uint8Array;
  try {
    gz = await readAll(got.tar, got.compressedBytes, signal, expired, (done) =>
      report(
        got.compressedBytes === undefined
          ? { phase: "downloading", done }
          : { phase: "downloading", done, total: got.compressedBytes },
      ),
    );
  } catch {
    // The download counter errors the stream past the compressed cap; anything else is a cut connection or a cancel.
    if (got.exceededCap()) return { ok: false, reason: "too-large" };
    return { ok: false, reason: stopped() ?? "network-error" };
  }
  const halted = stopped();
  if (halted !== null) return { ok: false, reason: halted };
  report({ phase: "extracting" });
  const cancel = { isCancellationRequested: (): boolean => options.signal?.aborted === true };
  const out = await extractSnapshot(gz, identity, {
    cancel,
    now,
    ...(options.limits === undefined ? {} : { limits: { ...options.limits, maxMillis: millis } }),
  });
  switch (out.status) {
    case "cancelled":
      return { ok: false, reason: "aborted" };
    case "refused":
      return { ok: false, reason: out.reason };
    case "partial":
      // A stopped clock is a failed load (as before); every other cap stays visible as an incomplete read.
      if (out.coverage.limits.timedOut) return { ok: false, reason: "extract-timeout" };
      return { ok: true, files: out.files, coverage: { ...out.coverage, complete: false } };
    case "complete":
      return { ok: true, files: out.files, coverage: { ...out.coverage, complete: true } };
  }
}
