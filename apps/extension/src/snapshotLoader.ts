// Snapshot loading (CIB-26): download a commit tarball and read it into memory with every cap applied. The commit identity is
// decided before this runs (`identifyCommit`); this module only turns an already verified owner/repo/SHA into files plus an
// honest coverage report. A partial read is returned as a partial read, never presented as the whole repository.

import { type FetchOptions, fetchSnapshotTar } from "./fetcher";
import { extractTar, type SkipReason, type StopReason, type TarOptions } from "./tar";

export type Coverage = {
  /** True only when the whole archive was read to its end without hitting a cap. */
  complete: boolean;
  stopReason?: StopReason;
  entries: number;
  keptFiles: number;
  keptBytes: number;
  streamBytes: number;
  skipped: number;
  skippedByReason: Partial<Record<SkipReason, number>>;
};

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
  | "timeout";

export type LoadOutcome =
  | ({ ok: true } & SnapshotFiles)
  | { ok: false; reason: LoadFailure; retryAfterMs?: number; status?: number };

export type LoadOptions = {
  fetch?: Omit<FetchOptions, "signal">;
  tar?: Omit<TarOptions, "signal">;
  signal?: AbortSignal;
};

export async function loadSnapshot(
  owner: string,
  repo: string,
  sha: string,
  options: LoadOptions = {},
): Promise<LoadOutcome> {
  const signalPart = options.signal === undefined ? {} : { signal: options.signal };
  const got = await fetchSnapshotTar(owner, repo, sha, { ...options.fetch, ...signalPart });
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
      return { ok: false, reason: got.aborted ? "aborted" : "network-error" };
    default:
      return { ok: false, reason: got.kind };
  }
  const result = await extractTar(got.tar, { ...options.tar, ...signalPart });
  // A cut or cancelled read is a failed load, not a successful smaller repository; the other stops stay visible in `coverage`.
  if (result.stopReason === "aborted") return { ok: false, reason: "aborted" };
  if (result.stopReason === "timeout") return { ok: false, reason: "timeout" };
  // The download counter errors the stream past the compressed cap; the tar reader can only call that "corrupt".
  if (result.stopReason === "corrupt" && got.exceededCap()) return { ok: false, reason: "too-large" };
  const skippedByReason: Partial<Record<SkipReason, number>> = {};
  for (const s of result.skipped) skippedByReason[s.reason] = (skippedByReason[s.reason] ?? 0) + 1;
  const coverage: Coverage = {
    complete: result.complete,
    ...(result.stopReason === undefined ? {} : { stopReason: result.stopReason }),
    entries: result.entries,
    keptFiles: result.files.size,
    keptBytes: result.keptBytes,
    streamBytes: result.streamBytes,
    skipped: result.skipped.length,
    skippedByReason,
  };
  return { ok: true, files: result.files, coverage };
}
