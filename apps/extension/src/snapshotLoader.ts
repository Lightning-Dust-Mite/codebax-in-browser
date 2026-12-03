// Snapshot loading (CIB-26): download a commit tarball and turn it into files through the VERIFIED extractor
// (`extractSnapshot`): wrapper SHA must equal the requested commit, only allowlisted sources are kept, hostile paths and
// corrupt or bomb archives are refused, and the gzip trailer is validated. The commit identity is decided before this runs
// (`identifyCommit` plus the repository id from the API); this module only turns that verified identity into files plus an
// honest coverage report. A partial read is returned as a partial read (`coverage.complete === false`), never as the whole
// repository, and a refusal is a typed failure that carries no files.

import { type FetchOptions, fetchSnapshotTar } from "./fetcher";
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
  | "timeout"
  /** The archive was refused by the verified extractor (wrong commit, hostile path, corrupt or bomb archive...). */
  | RefusalReason;

export type LoadOutcome =
  | ({ ok: true } & SnapshotFiles)
  | { ok: false; reason: LoadFailure; retryAfterMs?: number; status?: number };

export type LoadOptions = {
  fetch?: Omit<FetchOptions, "signal" | "compressed">;
  limits?: Partial<ExtractLimits>;
  signal?: AbortSignal;
};

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
    total += next.value.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export async function loadSnapshot(identity: SnapshotIdentity, options: LoadOptions = {}): Promise<LoadOutcome> {
  const signalPart = options.signal === undefined ? {} : { signal: options.signal };
  const got = await fetchSnapshotTar(identity.owner, identity.repo, identity.sha, {
    ...options.fetch,
    ...signalPart,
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
      return { ok: false, reason: got.aborted ? "aborted" : "network-error" };
    default:
      return { ok: false, reason: got.kind };
  }
  let gz: Uint8Array;
  try {
    gz = await readAll(got.tar);
  } catch {
    // The download counter errors the stream past the compressed cap; anything else is a cut connection or a cancel.
    if (got.exceededCap()) return { ok: false, reason: "too-large" };
    return { ok: false, reason: options.signal?.aborted === true ? "aborted" : "network-error" };
  }
  const cancel = { isCancellationRequested: (): boolean => options.signal?.aborted === true };
  const out = await extractSnapshot(gz, identity, {
    cancel,
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  switch (out.status) {
    case "cancelled":
      return { ok: false, reason: "aborted" };
    case "refused":
      return { ok: false, reason: out.reason };
    case "partial":
      // A stopped clock is a failed load (as before); every other cap stays visible as an incomplete read.
      if (out.coverage.limits.timedOut) return { ok: false, reason: "timeout" };
      return { ok: true, files: out.files, coverage: { ...out.coverage, complete: false } };
    case "complete":
      return { ok: true, files: out.files, coverage: { ...out.coverage, complete: true } };
  }
}
