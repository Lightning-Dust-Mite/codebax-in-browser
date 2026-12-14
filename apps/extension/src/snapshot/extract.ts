// Snapshot acquisition core (CIB-26, threat model T1/T3/T7). Pure and network-free: it takes the bytes of a GitHub codeload
// `.tar.gz` that something else downloaded and returns the `Map<string, Uint8Array>` the indexers consume, or a typed refusal.
//
//  - The archive is untrusted. gunzip is bounded (output cap + ratio cap), the tar is read as a stream with entry, size, depth
//    and path caps, and nothing is ever written anywhere: kept files are bytes in a map keyed by a repository-relative path.
//  - Only allowlisted sources and configs are kept (./allowlist). Symlinks, hardlinks and special files are listed and dropped,
//    never followed. Hostile paths (traversal, absolute, backslash, NUL/control, drive letter, undecodable) refuse the archive.
//  - The single wrapper directory must carry the requested commit SHA: any other root is `refused: wrong-commit`.
//  - After the tar end marker the gunzip stream is drained under the same caps, so the gzip trailer (CRC32, ISIZE), trailing
//    garbage, a second gzip member and any non-zero byte after the end marker all refuse as `corrupt-archive`. A drained zero
//    tail is accepted. NOT_VERIFIED: how Chromium's DecompressionStream treats trailing data and extra members (tested on Node).
//  - `.git/` and `node_modules/` subtrees are excluded (counted as `excluded-dir`, not partial).
//  - Integrity is NOT authenticity: gzip has no key, so an attacker who can alter the bytes can also fix the CRC, and a byte
//    flipped inside the zero padding after the end marker that still decodes cleanly yields `complete`. The caller must keep the
//    transport guarantees (HTTPS to codeload, SHA-pinned URL) and re-check the identity it receives back.
//  - Outcome mirrors `IndexOutcome`: `complete` (every source file kept), `partial` (a source-bearing file was dropped or a cap
//    was hit: usable but never presented as the whole repository), `refused` (nothing is returned), `cancelled`.

import { MAX_PATH_BYTES } from "../defShard";
import { type Clock, DEFAULT_PHASE_BUDGETS, defaultClock } from "../phaseBudgets";
import { createCooperative } from "../sw/cooperative";
import { extractTar, type SkipReason, type TarLimits, yieldToEventLoop } from "../tar";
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
  /** Milliseconds one kept file's content scan may take (`DEFAULT_PHASE_BUDGETS.fileScanMillis`). */
  maxScanMillis: number;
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
  maxMillis: DEFAULT_PHASE_BUDGETS.extractMillis,
  maxScanMillis: DEFAULT_PHASE_BUDGETS.fileScanMillis,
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
  | "non-canonical-path"
  | "hidden-char"
  /** The content scan of this one file ran past `maxScanMillis`. */
  | "scan-timeout";

/** Entries that were never source (not a loss): outside the allowlist, or a link that is not named like a source file. */
export type IgnoreReason = "not-allowlisted" | "excluded-dir" | "hidden-char" | "symlink" | "hardlink" | "special-file";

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

export type ExtractOptions = { limits?: Partial<ExtractLimits>; cancel?: CancellationToken; now?: Clock };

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
  "scan-timeout",
]);
// Invisible format characters (ZWSP/ZWNJ/ZWJ, LRM/RLM, word joiner, BOM, soft hyphen, Arabic letter mark, Mongolian vowel
// separator). Legitimate in Persian and emoji names, so such an entry is dropped, never a reason to refuse the archive.
const FORMAT_CHARS = /[\u00ad\u061c\u180e\u200b-\u200f\u2060\ufeff]/;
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
  // Same rule as `usableMillis`: a zero or negative time budget falls back to the default instead of expiring at once.
  for (const key of ["maxMillis", "maxScanMillis"] as const)
    if (!(limits[key] > 0)) limits[key] = DEFAULT_EXTRACT_LIMITS[key];

  const gunzip = gunzipBounded(
    gz,
    { maxOutputBytes: limits.maxInflatedBytes, maxRatio: limits.maxRatio, ratioGraceBytes: 4 * 1024 * 1024 },
    options.cancel,
  );
  let driveLetter = false;
  let nonCanonical = 0;
  let notAllowlisted = 0;
  let hiddenSource = 0;
  let hiddenOther = 0;
  let excludedDir = 0;
  const note = (path: string, reason: string): void => {
    if (coverage.skipped.length < SKIPPED_LIST_CAP) coverage.skipped.push({ path, reason });
    else coverage.skippedTruncated = true;
  };
  // Every classification is folded into counters as entries stream by: nothing here grows with the entry count.
  let hostile: RefusalReason | undefined;
  const onSkip = (s: { path: string; reason: SkipReason }): void => {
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
    // "filtered" cannot occur: `accept` is the only filter and its rejections are counted by `accept`.
  };
  const accept = (path: string): boolean => {
    // Hostile shapes refuse the archive whatever the extension, so they are tested before the allowlist.
    if (DRIVE_LETTER.test(path)) {
      driveLetter = true;
      note(path, "drive-letter");
      return false;
    }
    // Trees the indexers must never see: a config planted under .git/ or node_modules/ could otherwise steer project discovery.
    if (path.split("/").some((seg) => seg === ".git" || seg === "node_modules")) {
      excludedDir += 1;
      return false;
    }
    if (FORMAT_CHARS.test(path)) {
      // Dropped, and partial only when it would have been a source the indexers read.
      if (isAllowlisted(path)) {
        hiddenSource += 1;
        note(path, "hidden-char");
      } else hiddenOther += 1;
      return false;
    }
    if (!isAllowlisted(path)) {
      notAllowlisted += 1;
      return false;
    }
    if (path !== path.normalize("NFC") || path !== path.toWellFormed()) {
      nonCanonical += 1;
      note(path, "non-canonical-path");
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
    maxScanMillis: limits.maxScanMillis,
  };
  let rootSeen = false;
  let firstRoot: string | undefined;
  const result = await extractTar(gunzip.stream, {
    limits: tarLimits,
    accept,
    maxLineBytes: limits.maxLineBytes,
    onSkip,
    drain: true,
    onRoot: (root) => {
      rootSeen = true;
      // One wrapper only: a second top-level directory, even one carrying the right SHA, is never merged into the snapshot.
      firstRoot ??= root;
      return root === firstRoot && rootMatchesSha(root, identity.sha);
    },
    ...(options.cancel === undefined ? {} : { cancel: options.cancel }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  coverage.entries = result.entries;
  coverage.keptFiles = result.files.size;
  coverage.keptBytes = result.keptBytes;
  coverage.inflatedBytes = gunzip.inflatedBytes();
  if (notAllowlisted > 0) coverage.ignoredByReason["not-allowlisted"] = notAllowlisted;
  if (nonCanonical > 0) coverage.droppedByReason["non-canonical-path"] = nonCanonical;
  if (hiddenSource > 0) coverage.droppedByReason["hidden-char"] = hiddenSource;
  if (hiddenOther > 0) coverage.ignoredByReason["hidden-char"] = hiddenOther;
  if (excludedDir > 0) coverage.ignoredByReason["excluded-dir"] = excludedDir;
  if (driveLetter) hostile ??= "drive-letter";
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
  // A run stopped by the clock before the first entry is a timeout (partial, nothing kept), not a missing wrapper.
  if (!rootSeen && !coverage.limits.timedOut) return refused("missing-root");

  // The sort of every kept path is the first of the handoff's O(files) passes (about 10-25 ms for 20k files): sliced, so a cancel
  // queued behind the end of extraction is not held up by it (CIB-26).
  const co = createCooperative({
    now: options.now ?? defaultClock,
    yieldFn: yieldToEventLoop,
    stop: () => options.cancel?.isCancellationRequested() === true,
  });
  const ordered = await co.sorted([...result.files], (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (ordered === null) return { status: "cancelled", identity, coverage };
  const files = new Map(ordered);
  const lost = Object.keys(coverage.droppedByReason).length > 0;
  const status = capped || lost || !result.complete ? "partial" : "complete";
  return { status, identity, files, coverage };
}
