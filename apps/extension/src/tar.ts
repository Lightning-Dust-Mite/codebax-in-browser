// Safe streaming tar reader for snapshot tarballs (threat model T1/T7, CIB-26). Pure and dependency-free.
//
// The archive is untrusted. Nothing here touches a file system: kept entries are returned as bytes keyed by a normalized,
// repository-relative path, and every refusal is recorded in a coverage report instead of being dropped silently.
//
//  - Only regular files are kept. Symlinks, hardlinks, devices, FIFOs, absolute paths, `..`/`.`/empty segments, backslashes,
//    control characters, undecodable names and paths over the depth or length caps are SKIPPED and reported (real repositories
//    contain symlinks, so refusing the whole archive would make them unusable; skipping is what makes them harmless).
//  - A kept file that is binary (NUL in its first 8 KiB) or has an over-long line is reported (`binary`, `long-line`), not kept.
//    A duplicate path, or a path differing only by letter case, keeps the FIRST entry and reports the later one.
//  - Hard caps bound the work: entries, bytes per file, total kept bytes, total bytes read from the stream, wall-clock time.
//    Reaching one stops extraction with `complete: false` and a `stopReason`: a visible partial state, never a silent truncation.
//  - Entries over the per-file cap are discarded while streaming (never buffered); skipped data is never held in memory.
//  - An AbortSignal cancels a pending read immediately when the caller passes one to `extractTar`. The production path passes only
//    the polled `cancel` token, so there cancellation is acknowledged at the next stream-chunk boundary or, while a kept file is
//    being scanned, at the next 64 KiB scan slice (`contentVerdictCooperative`) once the runtime delivers the cancel message; delivery order
//    and browser wall-clock latency are not guaranteed here (NOT_VERIFIED).

import { type Clock, DEFAULT_PHASE_BUDGETS } from "./phaseBudgets";

export type TarLimits = {
  maxEntries: number;
  maxFileBytes: number;
  maxKeptBytes: number;
  /** Bytes read from the (already gunzipped) stream, kept or not: bounds decompression bombs. */
  maxStreamBytes: number;
  maxDepth: number;
  maxPathBytes: number;
  maxMillis: number;
  /** Milliseconds the content scan of ONE kept file may take; past it the file is dropped as `scan-timeout`. */
  maxScanMillis: number;
};

export const DEFAULT_LIMITS: TarLimits = {
  maxEntries: 200_000,
  maxFileBytes: 5_000_000,
  maxKeptBytes: 300_000_000,
  maxStreamBytes: 1_000_000_000,
  maxDepth: 40,
  maxPathBytes: 1024,
  maxMillis: DEFAULT_PHASE_BUDGETS.extractMillis,
  maxScanMillis: DEFAULT_PHASE_BUDGETS.fileScanMillis,
};

export type SkipReason =
  | "symlink"
  | "hardlink"
  | "special-file"
  | "absolute-path"
  | "path-traversal"
  | "bad-path"
  | "bad-encoding"
  | "too-deep"
  | "path-too-long"
  | "file-too-large"
  | "duplicate-path"
  | "case-collision"
  | "binary"
  | "long-line"
  | "scan-timeout"
  | "filtered";

export type StopReason =
  | "max-entries"
  | "max-kept-bytes"
  | "max-stream-bytes"
  | "timeout"
  | "aborted"
  | "corrupt"
  | "root-mismatch";

export type Skipped = { path: string; reason: SkipReason };

export type TarResult = {
  files: Map<string, Uint8Array>;
  /** The first `MAX_SKIPPED_DETAIL` skips, in archive order. Use `skippedCounts` for totals: this list is bounded on purpose. */
  skipped: Skipped[];
  /** Every skip, by reason (unbounded count, bounded size). */
  skippedCounts: Partial<Record<SkipReason, number>>;
  complete: boolean;
  stopReason?: StopReason;
  entries: number;
  keptBytes: number;
  streamBytes: number;
};

export type TarOptions = {
  limits?: Partial<TarLimits>;
  signal?: AbortSignal;
  /** Return false to keep a path out (reported as `filtered`); the data is discarded while streaming. */
  accept?: (path: string) => boolean;
  /** A kept file with a NUL in its first 8 KiB or a line over this many bytes is reported (`binary`, `long-line`) and not kept. */
  maxLineBytes?: number;
  now?: Clock;
  /**
   * Called with the wrapper directory name of every entry that has one. Returning false stops extraction with
   * `root-mismatch` (nothing after it is read), so an archive whose wrapper directory is not the expected one is never trusted.
   */
  onRoot?: (root: string) => boolean;
  /** Cooperative cancellation, polled before every entry and every stream chunk; true stops extraction with `aborted`. */
  cancel?: { isCancellationRequested(): boolean };
  /** Called for EVERY skip (the result keeps only the first `MAX_SKIPPED_DETAIL`), so a caller can classify without unbounded memory. */
  onSkip?: (skip: Skipped) => void;
  /**
   * After the end marker keep reading the stream to its end (still under every cap and the cancel token) and require that only
   * zero bytes follow. This is what lets a gzip layer validate its trailer; a read error or non-zero tail stops with `corrupt`.
   */
  drain?: boolean;
};

const BLOCK = 512;
/** Elapsed ms on the injected clock between event-loop turns while reading chunks; time-based so the overhead stays small. */
export const EXTRACT_YIELD_MS = 40;
export const MAX_SKIPPED_DETAIL = 200;

class Stop extends Error {
  constructor(readonly reason: StopReason) {
    super(reason);
  }
}

/** Pull-based byte reader over a stream; every read is accounted against the stream cap and the deadline. */
class Source {
  private chunk: Uint8Array = new Uint8Array(0);
  private offset = 0;
  streamBytes = 0;
  private lastYield: number;

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    private readonly limits: TarLimits,
    private readonly now: () => number,
    private readonly deadline: number,
    private readonly signal: AbortSignal | undefined,
    private readonly timedOut: () => boolean,
    private readonly cancel: { isCancellationRequested(): boolean } | undefined,
  ) {
    this.lastYield = now();
  }

  private async fill(): Promise<boolean> {
    // A pure-JS source (an inflater, a test stream) never gives the event loop a turn, so a queued cancel message could not run.
    if (this.now() - this.lastYield >= EXTRACT_YIELD_MS) {
      await yieldToEventLoop();
      this.lastYield = this.now();
    }
    if (this.signal?.aborted || this.cancel?.isCancellationRequested()) throw new Stop("aborted");
    if (this.now() > this.deadline) throw new Stop("timeout");
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await this.reader.read();
    } catch {
      throw new Stop(this.signal?.aborted ? "aborted" : this.timedOut() ? "timeout" : "corrupt");
    }
    if (this.signal?.aborted || this.cancel?.isCancellationRequested()) throw new Stop("aborted");
    if (this.timedOut()) throw new Stop("timeout");
    if (next.done) return false;
    this.streamBytes += next.value.length;
    if (this.streamBytes > this.limits.maxStreamBytes) throw new Stop("max-stream-bytes");
    this.chunk = next.value;
    this.offset = 0;
    return true;
  }

  /** Exactly `n` bytes, or fewer at a clean end of stream (the caller decides whether that is corruption). */
  async take(n: number): Promise<Uint8Array> {
    const out = new Uint8Array(n);
    let got = 0;
    while (got < n) {
      if (this.offset >= this.chunk.length && !(await this.fill())) return out.subarray(0, got);
      const part = Math.min(n - got, this.chunk.length - this.offset);
      out.set(this.chunk.subarray(this.offset, this.offset + part), got);
      this.offset += part;
      got += part;
    }
    return out;
  }

  /** Read to the end of the stream; any non-zero byte is corruption (trailing data after the end marker). */
  async drainZeros(): Promise<void> {
    for (;;) {
      for (let i = this.offset; i < this.chunk.length; i++) if (this.chunk[i] !== 0) throw new Stop("corrupt");
      this.offset = this.chunk.length;
      if (!(await this.fill())) return;
    }
  }

  /** Discard `n` bytes without buffering them. Returns false if the stream ended first. */
  async skip(n: number): Promise<boolean> {
    let left = n;
    while (left > 0) {
      if (this.offset >= this.chunk.length && !(await this.fill())) return false;
      const part = Math.min(left, this.chunk.length - this.offset);
      this.offset += part;
      left -= part;
    }
    return true;
  }
}

// Characters that make a name display as something else and are never legitimate in a path: control characters (C0, DEL, C1)
// and bidi overrides and isolates. Refused as `bad-path`. Invisible FORMAT characters (ZWNJ/ZWJ, BOM, soft hyphen...) occur in
// ordinary Persian and emoji file names, so they are not refused here; the snapshot layer drops such entries instead.
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

const decoder = new TextDecoder("utf-8", { fatal: true });

function cString(bytes: Uint8Array): Uint8Array {
  const end = bytes.indexOf(0);
  return end === -1 ? bytes : bytes.subarray(0, end);
}

function parseOctal(field: Uint8Array): number | null {
  const first = field[0];
  if (first !== undefined && first >= 0x80) {
    // GNU base-256: only non-negative values that fit a safe integer are accepted.
    let value = first & 0x3f;
    if ((first & 0x40) !== 0) return null;
    for (let i = 1; i < field.length; i++) {
      value = value * 256 + (field[i] ?? 0);
      if (!Number.isSafeInteger(value)) return null;
    }
    return value;
  }
  const text = new TextDecoder().decode(cString(field)).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  const value = Number.parseInt(text, 8);
  return Number.isSafeInteger(value) ? value : null;
}

function checksumOk(header: Uint8Array): boolean {
  const stored = parseOctal(header.subarray(148, 156));
  if (stored === null) return false;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
  return sum === stored;
}

function isZero(block: Uint8Array): boolean {
  for (const b of block) if (b !== 0) return false;
  return true;
}

/** Records of a pax extended header: `<len> <key>=<value>\n`. Malformed records are ignored. */
function parsePax(data: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space === -1) break;
    const len = Number.parseInt(new TextDecoder().decode(data.subarray(pos, space)), 10);
    if (!Number.isSafeInteger(len) || len <= space - pos + 1 || pos + len > data.length) break;
    const record = data.subarray(space + 1, pos + len - 1); // drop the trailing newline
    const eq = record.indexOf(0x3d);
    if (eq !== -1) out.set(new TextDecoder().decode(record.subarray(0, eq)), record.subarray(eq + 1));
    pos += len;
  }
  return out;
}

/** `root` is the wrapper directory name, set whenever the path decoded cleanly and has one. */
type Verdict =
  | { ok: true; path: string; root: string }
  | { ok: false; reason: SkipReason; shown: string; root?: string };

/** Normalize an archive path. The first segment (`<repo>-<sha>/`) is the tarball's wrapper directory and is removed. */
function normalizePath(raw: Uint8Array, limits: TarLimits): Verdict {
  if (raw.length > limits.maxPathBytes) return { ok: false, reason: "path-too-long", shown: "(too long)" };
  let text: string;
  try {
    text = decoder.decode(raw);
  } catch {
    return { ok: false, reason: "bad-encoding", shown: "(undecodable)" };
  }
  if (HIDDEN_CHARS.test(text) || text.includes("\\"))
    return { ok: false, reason: "bad-path", shown: JSON.stringify(text) };
  if (text.startsWith("/")) return { ok: false, reason: "absolute-path", shown: text };
  const segments = text.split("/");
  if (segments.at(-1) === "") segments.pop(); // directory entries end with "/"
  if (segments.some((s) => s === "..")) return { ok: false, reason: "path-traversal", shown: text };
  if (segments.some((s) => s === "." || s === "")) return { ok: false, reason: "bad-path", shown: text };
  const rest = segments.slice(1);
  if (rest.length === 0) return { ok: false, reason: "bad-path", shown: text, root: segments[0] ?? "" };
  if (rest.length > limits.maxDepth) return { ok: false, reason: "too-deep", shown: text };
  return { ok: true, path: rest.join("/"), root: segments[0] ?? "" };
}

/** Read a (gunzipped) tar stream. Never throws on hostile content: it returns what was safely read and why it stopped. */
export async function extractTar(stream: ReadableStream<Uint8Array>, options: TarOptions = {}): Promise<TarResult> {
  const limits: TarLimits = { ...DEFAULT_LIMITS };
  for (const [key, value] of Object.entries(options.limits ?? {})) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) limits[key as keyof TarLimits] = value;
  }
  // A zero time budget would expire at once and a negative one is meaningless: like `usableMillis`, fall back to the default.
  for (const key of ["maxMillis", "maxScanMillis"] as const) if (!(limits[key] > 0)) limits[key] = DEFAULT_LIMITS[key];
  const now = options.now ?? (() => performance.now());
  const reader = stream.getReader();
  let timedOut = false;
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined); // unblocks a pending read at once
  };
  // A stalled source never returns from `read()`, so the deadline needs a real timer, not only a check between chunks.
  // setTimeout overflows above 2**31 - 1 ms (it would fire at once), so a larger cap is enforced only by the checks between chunks.
  const timer =
    limits.maxMillis <= 2_147_483_647
      ? setTimeout(() => {
          timedOut = true;
          onAbort();
        }, limits.maxMillis)
      : undefined;
  if (options.signal?.aborted) onAbort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const result: TarResult = {
    files: new Map(),
    skipped: [],
    skippedCounts: {},
    complete: false,
    entries: 0,
    keptBytes: 0,
    streamBytes: 0,
  };
  const src = new Source(reader, limits, now, now() + limits.maxMillis, options.signal, () => timedOut, options.cancel);
  let paxPath: Uint8Array | undefined;
  let paxSize: number | undefined;
  let longName: Uint8Array | undefined;
  let metadataHeaders = 0;
  const record = (skip: Skipped): void => {
    result.skippedCounts[skip.reason] = (result.skippedCounts[skip.reason] ?? 0) + 1;
    if (result.skipped.length < MAX_SKIPPED_DETAIL) result.skipped.push(skip);
    try {
      options.onSkip?.(skip);
    } catch {
      throw new Stop("corrupt"); // a throwing caller callback must not escape
    }
  };
  const seen = new Map<string, string>(); // lower-cased path -> kept path
  try {
    for (;;) {
      if (options.cancel?.isCancellationRequested()) throw new Stop("aborted");
      const header = await src.take(BLOCK);
      if (header.length === 0) throw new Stop("corrupt"); // ended at an entry boundary without an end marker: truncated
      if (isZero(header)) {
        result.complete = true; // data after the first zero block is ignored, as tar does (unless `drain`)
        if (options.drain === true) await src.drainZeros();
        break;
      }
      if (header.length < BLOCK || !checksumOk(header)) throw new Stop("corrupt");
      const type = String.fromCharCode(header[156] ?? 0);
      let size = parseOctal(header.subarray(124, 136));
      if (size === null) throw new Stop("corrupt");
      if (paxSize !== undefined && (type === "0" || type === "\0" || type === "")) size = paxSize;
      const padded = Math.ceil(size / BLOCK) * BLOCK;

      if (type === "x" || type === "g" || type === "L") {
        metadataHeaders += 1;
        if (result.entries + metadataHeaders > limits.maxEntries) throw new Stop("max-entries");
        if (size > 1_000_000) throw new Stop("corrupt"); // metadata records are tiny
        const data = (await src.take(padded)).subarray(0, size);
        if (data.length < size) throw new Stop("corrupt");
        if (type === "x") {
          const rec = parsePax(data);
          paxPath = rec.get("path") ?? paxPath;
          const s = rec.get("size");
          if (s !== undefined) {
            const n = Number.parseInt(new TextDecoder().decode(s), 10);
            if (!Number.isSafeInteger(n) || n < 0) throw new Stop("corrupt");
            paxSize = n;
          }
        } else if (type === "L") {
          longName = cString(data);
        }
        continue; // "g" (global header, e.g. the commit comment) carries nothing we trust or need
      }

      result.entries += 1;
      if (result.entries > limits.maxEntries) throw new Stop("max-entries");
      const prefix = cString(header.subarray(345, 500));
      const name = cString(header.subarray(0, 100));
      let rawPath = paxPath ?? longName;
      if (rawPath === undefined) {
        rawPath = new Uint8Array(prefix.length > 0 ? prefix.length + 1 + name.length : name.length);
        if (prefix.length > 0) {
          rawPath.set(prefix, 0);
          rawPath[prefix.length] = 0x2f;
        }
        rawPath.set(name, prefix.length > 0 ? prefix.length + 1 : 0);
      }
      paxPath = undefined;
      longName = undefined;
      paxSize = undefined;

      const verdict = normalizePath(rawPath, limits);
      if (verdict.root !== undefined && options.onRoot !== undefined && !callOnRoot(options.onRoot, verdict.root))
        throw new Stop("root-mismatch");
      const discard = async (reason: SkipReason, shown: string): Promise<void> => {
        record({ path: shown, reason });
        if (!(await src.skip(padded))) throw new Stop("corrupt");
      };

      if (type === "5") {
        if (!(await src.skip(padded))) throw new Stop("corrupt");
        continue;
      }
      if (type === "2") {
        await discard("symlink", verdict.ok ? verdict.path : verdict.shown);
        continue;
      }
      if (type === "1") {
        await discard("hardlink", verdict.ok ? verdict.path : verdict.shown);
        continue;
      }
      if (type !== "0" && type !== "\0" && type !== "7") {
        await discard("special-file", verdict.ok ? verdict.path : verdict.shown);
        continue;
      }
      if (!verdict.ok) {
        await discard(verdict.reason, verdict.shown);
        continue;
      }
      if (rawPath[rawPath.length - 1] === 0x2f) {
        await discard("bad-path", JSON.stringify(verdict.path)); // a regular file named like a directory
        continue;
      }
      let wanted = true;
      try {
        wanted = options.accept === undefined || options.accept(verdict.path);
      } catch {
        throw new Stop("corrupt"); // a throwing caller callback must not escape: extractTar reports instead of throwing
      }
      if (!wanted) {
        await discard("filtered", verdict.path);
        continue;
      }
      const earlier = seen.get(verdict.path.toLowerCase());
      if (earlier !== undefined) {
        await discard(earlier === verdict.path ? "duplicate-path" : "case-collision", verdict.path);
        continue;
      }
      if (size > limits.maxFileBytes) {
        await discard("file-too-large", verdict.path);
        continue;
      }
      if (result.keptBytes + size > limits.maxKeptBytes) throw new Stop("max-kept-bytes");
      const body = await src.take(padded);
      if (body.length < padded) throw new Stop("corrupt");
      const content = body.slice(0, size);
      const verdictOfContent = await contentVerdictCooperative(
        content,
        options.maxLineBytes,
        options.signal !== undefined || options.cancel !== undefined
          ? () => options.signal?.aborted === true || options.cancel?.isCancellationRequested() === true
          : undefined,
        SCAN_SLICE_BYTES,
        { now, millis: limits.maxScanMillis },
      );
      if (verdictOfContent === "aborted") throw new Stop("aborted");
      if (verdictOfContent !== "ok") {
        record({ path: verdict.path, reason: verdictOfContent });
        continue;
      }
      seen.set(verdict.path.toLowerCase(), verdict.path);
      result.files.set(verdict.path, content);
      result.keptBytes += size;
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    result.stopReason = error.reason;
    result.complete = false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    result.streamBytes = src.streamBytes;
    void reader.cancel().catch(() => undefined);
  }
  return result;
}

function callOnRoot(onRoot: (root: string) => boolean, root: string): boolean {
  try {
    return onRoot(root);
  } catch {
    return false; // a throwing caller callback must fail closed, not escape
  }
}

export type ContentVerdict = "ok" | "binary" | "long-line";

/** The per-file scan budget: elapsed time past `millis` on `now` stops the scan. */
export type ScanBudget = { now: Clock; millis: number };

/**
 * Whether a kept file is worth analysing: a NUL byte in the first 8 KiB marks it binary, and a line longer than
 * `maxLineBytes` (minified or generated code, the "1M-token line" case) would make a tokenizer quadratic. Both are reported
 * in the coverage list by the caller, never analysed and never silently dropped.
 */
export function contentVerdict(bytes: Uint8Array, maxLineBytes = 100_000): ContentVerdict {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return "binary";
  let run = 0;
  for (const b of bytes) {
    run = b === 0x0a ? 0 : run + 1;
    if (run > maxLineBytes) return "long-line";
  }
  return "ok";
}

/** Bytes scanned between cancel polls: conservative, so one slice stays far below the 250 ms cancel budget on a slow CPU. */
export const SCAN_SLICE_BYTES = 64 * 1024;

function messageChannelYield(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });
}

interface PostTaskScheduler {
  postTask?: (callback: () => void, options: { priority: "background" }) => Promise<unknown>;
}

/**
 * One event-loop turn. Looked up at call time: a background-priority `scheduler.postTask` task where it exists, else a
 * MessageChannel turn. A MessageChannel continuation is queued like any other message, so a cancel message arriving mid-extraction
 * waits behind the continuations already queued; a background task lets the queued messages run first (CIB-26).
 */
export function yieldToEventLoop(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: PostTaskScheduler }).scheduler;
  if (typeof scheduler?.postTask === "function")
    return scheduler.postTask(() => {}, { priority: "background" }).then(() => {});
  return messageChannelYield();
}

/**
 * `contentVerdict` for the extraction path: the same verdict for every input, but a file longer than one slice is scanned in
 * `sliceBytes` steps. Before each slice the `stop` predicate is polled and, between slices, one event-loop turn is yielded so a
 * cancel delivered as a message can flip the token (a synchronous loop could never observe it). The line run carries across
 * slice boundaries, so the result cannot differ from the whole-buffer scan. Returns `aborted` as soon as `stop` is true.
 * With a `budget`, the elapsed time since the scan began is checked before each slice (after the cancel poll) and past
 * `budget.millis` the scan returns `scan-timeout`; the whole-file time of a file of at most one slice is not checked (about
 * 3 ms, see SNAPSHOT-CAPS.md). A file of at most one slice, or neither `stop` nor `budget`, is exactly `contentVerdict`.
 */
export async function contentVerdictCooperative(
  bytes: Uint8Array,
  maxLineBytes: number | undefined,
  stop: (() => boolean) | undefined,
  sliceBytes = SCAN_SLICE_BYTES,
  budget?: ScanBudget,
): Promise<ContentVerdict | "scan-timeout" | "aborted"> {
  if ((stop === undefined && budget === undefined) || bytes.length <= sliceBytes)
    return contentVerdict(bytes, maxLineBytes); // one slice or nothing to poll
  const limit = maxLineBytes ?? 100_000;
  if (bytes.subarray(0, 8192).includes(0)) return "binary";
  let run = 0;
  const startedAt = budget?.now() ?? 0;
  for (let start = 0; start < bytes.length; start += sliceBytes) {
    if (start > 0) await yieldToEventLoop();
    if (stop?.() === true) return "aborted";
    if (budget !== undefined && budget.now() - startedAt > budget.millis) return "scan-timeout";
    const end = Math.min(start + sliceBytes, bytes.length);
    for (let i = start; i < end; i++) {
      run = bytes[i] === 0x0a ? 0 : run + 1;
      if (run > limit) return "long-line";
    }
  }
  return "ok";
}
