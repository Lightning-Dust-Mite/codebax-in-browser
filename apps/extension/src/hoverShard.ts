// Hover shard (CIB-31): the per-file, per-snapshot map from a reference occurrence to a short plain-text hover string
// (signature, type, doc summary). Occurrences are keyed by (line, start) exactly as in the same file's DefShard (CBXS), so a
// hover lookup is "find the DefShard occurrence under the cursor, then look up its (line, start) here". Positions are UTF-16
// code units, lines 1-based, columns 0-based (ADR-0004). Like CBXS, a shard is a flat, bounds-checked record: a corrupt or
// hostile store entry is refused, never trusted. Not imported from content/lazy entry points in this slice.
//
// Layout (little endian): magic "CBXH", u8 version(1), u8 reserved(0), u16 pathBytes, `pathBytes` bytes of UTF-8 (the
// REFERENCING file's path), u32 entryCount, u32 strCount, u32 strBytes, then entryCount x {u32 line, u32 start, u32 str}
// sorted strictly by (line, start), then u32 offsets[strCount + 1] (offsets[0] = 0, monotone, offsets[strCount] = strBytes),
// then strBytes bytes of UTF-8 strings (each <= 512 bytes, deduplicated). Nothing may follow; a shard is <= 512 KiB.
//
// ShardError reasons are reused from defShard.ts (not widened): bad-order = entry keys not strictly increasing or line < 1;
// bad-target = string index out of range; bad-range = offsets not monotone / outside strBytes, string > 512 B, non-UTF-8 or
// duplicate string; bad-paths = path empty or not UTF-8; too-large = shard or counts over the limits.

import { type DefShard, type ShardError } from "./defShard";

export const HOVER_MAGIC = [0x43, 0x42, 0x58, 0x48] as const; // "CBXH"
export const HOVER_VERSION = 1;
export const MAX_HOVER_SHARD_BYTES = 512 * 1024;
export const MAX_HOVER_STRING_BYTES = 512;
const MAX_LINE = 10_000_000; // same generous bound as defShard.ts
const MAX_COLUMN = 10_000_000;
const FIXED_HEAD = 8; // magic, version, reserved, pathBytes
const COUNTS = 12; // entryCount, strCount, strBytes

export type HoverShard = {
  /** The REFERENCING file this shard describes (not the definition's file). */
  path: string;
  /** Per entry i: entries[3i] = line, entries[3i+1] = UTF-16 start, entries[3i+2] = string index. Sorted by (line, start). */
  entries: Uint32Array;
  /** `strCount + 1` monotone byte offsets into `strings`; string k is `strings[offsets[k]..offsets[k+1])`. */
  offsets: Uint32Array;
  /** Concatenated UTF-8 hover strings. */
  strings: Uint8Array;
};

export type HoverDecoded = { ok: true; shard: HoverShard } | { ok: false; reason: ShardError };

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function strictDecode(b: Uint8Array): string | null {
  try {
    return dec.decode(b);
  } catch {
    return null;
  }
}

/** Checks the offsets/strings pair; returns the failing reason or null. Shared by encode (via decode) and decode. */
function checkStrings(offsets: Uint32Array, strings: Uint8Array): ShardError | null {
  const strCount = offsets.length - 1;
  if (offsets[0] !== 0 || offsets[strCount] !== strings.length) return "bad-range";
  const seen = new Set<string>();
  for (let k = 0; k < strCount; k++) {
    const a = offsets[k] as number;
    const b = offsets[k + 1] as number;
    if (b < a || b > strings.length) return "bad-range";
    if (b - a > MAX_HOVER_STRING_BYTES) return "bad-range";
    const s = strictDecode(strings.subarray(a, b));
    if (s === null || seen.has(s)) return "bad-range";
    seen.add(s);
  }
  return null;
}

/** Throws RangeError on a shard that violates the invariants: producers must not write a shard the reader would refuse. */
export function encodeHoverShard(s: HoverShard): Uint8Array {
  if (s.entries.length % 3 !== 0 || s.offsets.length === 0) throw new RangeError("column lengths disagree");
  const n = s.entries.length / 3;
  const strCount = s.offsets.length - 1;
  const pathBytes = enc.encode(s.path);
  if (pathBytes.length === 0 || pathBytes.length > 0xffff || s.path !== s.path.toWellFormed())
    throw new RangeError("bad path");
  const total =
    FIXED_HEAD + pathBytes.length + COUNTS + 12 * n + 4 * (strCount + 1) + s.strings.length;
  if (total > MAX_HOVER_SHARD_BYTES) throw new RangeError("shard too large");
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  out.set(HOVER_MAGIC, 0);
  out[4] = HOVER_VERSION;
  v.setUint16(6, pathBytes.length, true);
  out.set(pathBytes, FIXED_HEAD);
  let at = FIXED_HEAD + pathBytes.length;
  v.setUint32(at, n, true);
  v.setUint32(at + 4, strCount, true);
  v.setUint32(at + 8, s.strings.length, true);
  at += COUNTS;
  for (let i = 0; i < 3 * n; i++, at += 4) v.setUint32(at, s.entries[i] as number, true);
  for (let i = 0; i <= strCount; i++, at += 4) v.setUint32(at, s.offsets[i] as number, true);
  out.set(s.strings, at);
  const check = decodeHoverShard(out, s.path);
  if (!check.ok) throw new RangeError(`invalid shard: ${check.reason}`);
  return out;
}

/** `expectedPath`: the referencing file this shard must describe; a shard stored under another file's key is refused. Never throws. */
export function decodeHoverShard(bytes: Uint8Array, expectedPath: string): HoverDecoded {
  if (bytes.length > MAX_HOVER_SHARD_BYTES) return { ok: false, reason: "too-large" };
  if (bytes.length < FIXED_HEAD) return { ok: false, reason: "truncated" };
  if (HOVER_MAGIC.some((b, i) => bytes[i] !== b)) return { ok: false, reason: "bad-magic" };
  if (bytes[4] !== HOVER_VERSION || bytes[5] !== 0) return { ok: false, reason: "bad-version" };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pathLen = v.getUint16(6, true);
  const countsAt = FIXED_HEAD + pathLen;
  if (bytes.length < countsAt + COUNTS) return { ok: false, reason: "truncated" };
  const n = v.getUint32(countsAt, true);
  const strCount = v.getUint32(countsAt + 4, true);
  const strBytes = v.getUint32(countsAt + 8, true);
  if (n > MAX_HOVER_SHARD_BYTES || strCount > MAX_HOVER_SHARD_BYTES || strBytes > MAX_HOVER_SHARD_BYTES)
    return { ok: false, reason: "too-large" };
  const entriesAt = countsAt + COUNTS;
  const offsetsAt = entriesAt + 12 * n;
  const stringsAt = offsetsAt + 4 * (strCount + 1);
  const need = stringsAt + strBytes;
  if (bytes.length < need) return { ok: false, reason: "truncated" };
  if (bytes.length > need) return { ok: false, reason: "trailing-bytes" };
  const path = pathLen === 0 ? null : strictDecode(bytes.subarray(FIXED_HEAD, countsAt));
  if (path === null) return { ok: false, reason: "bad-paths" };
  if (path !== expectedPath) return { ok: false, reason: "wrong-file" };
  const entries = new Uint32Array(3 * n);
  let prevLine = 0;
  let prevStart = 0;
  for (let i = 0; i < n; i++) {
    const at = entriesAt + 12 * i;
    const line = v.getUint32(at, true);
    const start = v.getUint32(at + 4, true);
    const str = v.getUint32(at + 8, true);
    if (line > MAX_LINE || start > MAX_COLUMN) return { ok: false, reason: "bad-order" };
    if (line < 1) return { ok: false, reason: "bad-order" };
    if (i > 0 && (line < prevLine || (line === prevLine && start <= prevStart)))
      return { ok: false, reason: "bad-order" };
    if (str >= strCount) return { ok: false, reason: "bad-target" };
    entries[3 * i] = line;
    entries[3 * i + 1] = start;
    entries[3 * i + 2] = str;
    prevLine = line;
    prevStart = start;
  }
  const offsets = new Uint32Array(strCount + 1);
  for (let k = 0; k <= strCount; k++) offsets[k] = v.getUint32(offsetsAt + 4 * k, true);
  const strings = bytes.slice(stringsAt, need);
  const bad = checkStrings(offsets, strings);
  if (bad !== null) return { ok: false, reason: bad };
  return { ok: true, shard: { path, entries, offsets, strings } };
}

/** Start column of the DefShard occurrence covering `col` of `line`, or null. defShard.ts exports no index-returning
 *  helper (its `lookup` returns the target, not the occurrence) and must not be widened, so this mirrors its binary search. */
function occurrenceStart(def: DefShard, line: number, col: number): number | null {
  let lo = 0;
  let hi = def.flags.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const l = def.occ[3 * mid] as number;
    const s = def.occ[3 * mid + 1] as number;
    const e = def.occ[3 * mid + 2] as number;
    if (line < l || (line === l && col < s)) hi = mid - 1;
    else if (line > l || col >= e) lo = mid + 1;
    else return s;
  }
  return null;
}

/**
 * Hover text for the token covering UTF-16 column `col` of `line`, or null when no occurrence covers it or it has no entry.
 * The result is PLAIN TEXT, never HTML: consumers must render it with `textContent` (or equivalent), never `innerHTML`.
 */
export function hoverAt(h: HoverShard, def: DefShard, line: number, col: number): string | null {
  const start = occurrenceStart(def, line, col);
  if (start === null) return null;
  let lo = 0;
  let hi = h.entries.length / 3 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const l = h.entries[3 * mid] as number;
    const s = h.entries[3 * mid + 1] as number;
    if (line < l || (line === l && start < s)) hi = mid - 1;
    else if (line > l || start > s) lo = mid + 1;
    else {
      const k = h.entries[3 * mid + 2] as number;
      const a = h.offsets[k];
      const b = h.offsets[k + 1];
      if (a === undefined || b === undefined) return null;
      return strictDecode(h.strings.subarray(a, b));
    }
  }
  return null;
}
