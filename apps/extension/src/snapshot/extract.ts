// Snapshot acquisition core (CIB-26, threat model T1/T3/T7). Pure and network-free: it takes the bytes of a GitHub codeload
// `.tar.gz` that something else downloaded and returns the `Map<string, Uint8Array>` the indexers consume, or a typed refusal.
//
//  - The archive is untrusted. gunzip is bounded (output cap + ratio cap), the tar is read as a stream with entry, size, depth
//    and path caps, and nothing is ever written anywhere: kept files are bytes in a map keyed by a repository-relative path.
//  - Only allowlisted sources and configs are kept (./allowlist). Symlinks, hardlinks and special files are listed and dropped,
//    never followed. Hostile paths (traversal, absolute, backslash, NUL/control, drive letter, undecodable) refuse the archive.
//  - The single wrapper directory must carry the requested commit SHA: any other root is `refused: wrong-commit`.
//  - Outcome mirrors `IndexOutcome`: `complete` (every source file kept), `partial` (a source-bearing file was dropped or a cap
//    was hit: usable but never presented as the whole repository), `refused` (nothing is returned), `cancelled`.

import { MAX_PATH_BYTES } from "../defShard";
import { extractTar, type SkipReason, type TarLimits } from "../tar";
import { isAllowlisted } from "./allowlist";
import { DEFAULT_GUNZIP_LIMITS, gunzipBounded } from "./gunzip";
import { isValidIdentity, rootMatchesSha, type SnapshotIdentity } from "./identity";

export type CancellationToken = { isCancellationRequested(): boolean };

export type ExtractLimits = {
  maxEntries: number;
  maxFileBytes: number;
  maxKeptBytes: number;
  maxInflatedBytes: number;
  maxRatio: number;
  maxDepth: number;
  maxPathBytes: number;
  maxMillis: number;
  maxLineBytes: number;
};

export const DEFAULT_EXTRACT_LIMITS: ExtractLimits = {
  maxEntries: 100_000,
  maxFileBytes: 4 * 1024 * 1024,
  maxKeptBytes: 128 * 1024 * 1024,
  maxInflatedBytes: DEFAULT_GUNZIP_LIMITS.maxOutputBytes,
  maxRatio: DEFAULT_GUNZIP_LIMITS.maxRatio,
  maxDepth: 40,
  maxPathBytes: MAX_PATH_BYTES,
  maxMillis: 120_000,
  maxLineBytes: 100_000,
};

/** Why an archive was refused outright. */
export type RefusalReason =
  | "bad-identity"
  | "missing-root"
  | "wrong-commit"
  | "path-traversal"
  | "absolute-path"
  | "bad-path"
  | "bad-encoding"
  | "drive-letter"
  | "duplicate-path"
  | "too-many-entries"
  | "gzip-bomb"
  | "corrupt-archive";

/** Why a source-bearing file is missing from a partial snapshot. */
export type DropReason =
  | "symlink"
  | "hardlink"
  | "special-file"
  | "file-too-large"
  | "too-deep"
  | "path-too-long"
  | "case-collision"
  | "binary"
  | "long-line"
  | "non-canonical-path";

/** Entries that were never source (not a loss): outside the allowlist, or a link that is not named like a source file. */
export type IgnoreReason = "not-allowlisted" | "symlink" | "hardlink" | "special-file";

export type Coverage = {
  /** Entries read from the archive (metadata headers excluded). */
  entries: number;
  keptFiles: number;
  keptBytes: number;
  inflatedBytes: number;
  compressedBytes: number;
  droppedByReason: Partial<Record<DropReason, number>>;
  ignoredByReason: Partial<Record<IgnoreReason, number>>;
  /** Bounds that were hit; any true flag makes the outcome partial. */
  limits: { keptBytesCapped: boolean; inflatedCapped: boolean; timedOut: boolean };
  /** Up to 200 dropped or ignored link/hostile entries, in archive order, for display. Never materialised. */
  skipped: { path: string; reason: string }[];
  skippedTruncated: boolean;
};

export type ExtractOutcome =
  | { status: "complete"; identity: SnapshotIdentity; files: Map<string, Uint8Array>; coverage: Coverage }
  | { status: "partial"; identity: SnapshotIdentity; files: Map<string, Uint8Array>; coverage: Coverage }
  | { status: "refused"; identity: SnapshotIdentity; reason: RefusalReason; coverage: Coverage }
  | { status: "cancelled"; identity: SnapshotIdentity; coverage: Coverage };

export type ExtractOptions = { limits?: Partial<ExtractLimits>; cancel?: CancellationToken };

const SKIPPED_LIST_CAP = 200;
const HOSTILE: Partial<Record<SkipReason, RefusalReason>> = {
  "path-traversal": "path-traversal",
  "absolute-path": "absolute-path",
  "bad-path": "bad-path",
  "bad-encoding": "bad-encoding",
  "duplicate-path": "duplicate-path",
};
const LINKS = new Set<SkipReason>(["symlink", "hardlink", "special-file"]);
const DROPPED = new Set<SkipReason>([
  "file-too-large",
  "too-deep",
  "path-too-long",
  "case-collision",
  "binary",
  "long-line",
]);
const DRIVE_LETTER = /^[A-Za-z]:/;

function emptyCoverage(compressedBytes: number): Coverage {
  return {
    entries: 0,
    keptFiles: 0,
    keptBytes: 0,
    inflatedBytes: 0,
    compressedBytes,
    droppedByReason: {},
    ignoredByReason: {},
    limits: { keptBytesCapped: false, inflatedCapped: false, timedOut: false },
    skipped: [],
    skippedTruncated: false,
  };
}

function bump<K extends string>(counts: Partial<Record<K, number>>, key: K): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

/**
 * Extract the allowlisted sources of the commit `identity` from `gz` (a codeload `.tar.gz` held in memory). Never throws on
 * hostile content: every failure is a typed outcome. `files` iterates in code-unit path order, so output is deterministic.
 */
export async function extractSnapshot(
  gz: Uint8Array,
  identity: SnapshotIdentity,
  options: ExtractOptions = {},
): Promise<ExtractOutcome> {
  const coverage = emptyCoverage(gz.length);
  if (!isValidIdentity(identity)) return { status: "refused", identity, reason: "bad-identity", coverage };
  if (options.cancel?.isCancellationRequested()) return { status: "cancelled", identity, coverage };
  const limits: ExtractLimits = { ...DEFAULT_EXTRACT_LIMITS };
  for (const [key, value] of Object.entries(options.limits ?? {})) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) limits[key as keyof ExtractLimits] = value;
  }

  const gunzip = gunzipBounded(
    gz,
    { maxOutputBytes: limits.maxInflatedBytes, maxRatio: limits.maxRatio, ratioGraceBytes: 4 * 1024 * 1024 },
    options.cancel,
  );
  const mine: { path: string; reason: "drive-letter" | "non-canonical-path" }[] = [];
  let notAllowlisted = 0;
  const accept = (path: string): boolean => {
    // Hostile shapes refuse the archive whatever the extension, so they are tested before the allowlist.
    if (DRIVE_LETTER.test(path)) {
      mine.push({ path, reason: "drive-letter" });
      return false;
    }
    if (!isAllowlisted(path)) {
      notAllowlisted += 1;
      return false;
    }
    if (path !== path.normalize("NFC") || path !== path.toWellFormed()) {
      mine.push({ path, reason: "non-canonical-path" });
      return false;
    }
    return true;
  };
  const tarLimits: Partial<TarLimits> = {
    maxEntries: limits.maxEntries,
    maxFileBytes: limits.maxFileBytes,
    maxKeptBytes: limits.maxKeptBytes,
    maxStreamBytes: Number.MAX_SAFE_INTEGER, // the gunzip cap is the stream bound
    maxDepth: limits.maxDepth,
    maxPathBytes: limits.maxPathBytes,
    maxMillis: limits.maxMillis,
  };
  let rootSeen = false;
  let firstRoot: string | undefined;
  const result = await extractTar(gunzip.stream, {
    limits: tarLimits,
    accept,
    maxLineBytes: limits.maxLineBytes,
    onRoot: (root) => {
      rootSeen = true;
      // One wrapper only: a second top-level directory, even one carrying the right SHA, is never merged into the snapshot.
      firstRoot ??= root;
      return root === firstRoot && rootMatchesSha(root, identity.sha);
    },
    ...(options.cancel === undefined ? {} : { cancel: options.cancel }),
  });

  coverage.entries = result.entries;
  coverage.keptFiles = result.files.size;
  coverage.keptBytes = result.keptBytes;
  coverage.inflatedBytes = gunzip.inflatedBytes();
  coverage.ignoredByReason = notAllowlisted > 0 ? { "not-allowlisted": notAllowlisted } : {};
  const note = (path: string, reason: string): void => {
    if (coverage.skipped.length < SKIPPED_LIST_CAP) coverage.skipped.push({ path, reason });
    else coverage.skippedTruncated = true;
  };
  let hostile: RefusalReason | undefined;
  for (const s of result.skipped) {
    const refusal = HOSTILE[s.reason];
    if (refusal !== undefined) {
      hostile ??= refusal;
      note(s.path, s.reason);
    } else if (LINKS.has(s.reason)) {
      // A link named like a source file is a lost source (partial); any other link is just not source.
      if (isAllowlisted(s.path)) bump(coverage.droppedByReason, s.reason as DropReason);
      else bump(coverage.ignoredByReason, s.reason as IgnoreReason);
      note(s.path, s.reason);
    } else if (DROPPED.has(s.reason)) {
      bump(coverage.droppedByReason, s.reason as DropReason);
      note(s.path, s.reason);
    }
    // "filtered" cannot occur: `accept` is the only filter and its rejections are counted above.
  }
  for (const m of mine) {
    if (m.reason === "drive-letter") hostile ??= "drive-letter";
    else bump(coverage.droppedByReason, m.reason);
    note(m.path, m.reason);
  }
  const trip = gunzip.tripped();
  coverage.limits = {
    keptBytesCapped: result.stopReason === "max-kept-bytes",
    inflatedCapped: trip === "output-cap" || result.stopReason === "max-stream-bytes",
    timedOut: result.stopReason === "timeout",
  };

  const refused = (reason: RefusalReason): ExtractOutcome => ({ status: "refused", identity, reason, coverage });
  if (result.stopReason === "aborted" || trip === "cancelled") return { status: "cancelled", identity, coverage };
  if (result.stopReason === "root-mismatch") return refused("wrong-commit");
  if (trip === "ratio") return refused("gzip-bomb");
  if (hostile !== undefined) return refused(hostile);
  if (result.stopReason === "max-entries") return refused("too-many-entries");
  const capped = coverage.limits.inflatedCapped || coverage.limits.keptBytesCapped || coverage.limits.timedOut;
  // A stream error that is not one of our own caps is a truncated or malformed archive.
  if (result.stopReason !== undefined && !capped) return refused("corrupt-archive");

  // An archive that never showed a wrapper directory proved nothing about its commit (an empty or all-zero tar ends at once).
  if (!rootSeen) return refused("missing-root");

  const files = new Map([...result.files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  const lost = Object.keys(coverage.droppedByReason).length > 0;
  const status = capped || lost || !result.complete ? "partial" : "complete";
  return { status, identity, files, coverage };
}
