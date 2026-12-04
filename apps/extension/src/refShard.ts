// Reference shard (CIB-31, CBXR v1): the per-declaring-file inverse of the definition shards: "where is the symbol declared at
// this position used?". It is a separate record kind from CBXS (defShard.ts), which is untouched: decodeShard refuses any
// version other than 1 and any trailing byte, so extending CBXS in place would break every stored shard. Positions are UTF-16
// code units, lines 1-based, columns 0-based (ADR-0004). A shard is a flat, bounds-checked binary record so a corrupt or
// hostile store entry is refused, never trusted.
//
// Layout (little endian): magic "CBXR", u8 version, u8 reserved(0), u32 pathCount, u32 pathBytes, u32 symCount, u32 rowCount,
// then `pathBytes` bytes of UTF-8 paths separated by "\n" (index 0 is the declaring file this shard describes), then per
// symbol: u32 line, u32 start, u32 rowCount, u8 flags; then per row: u32 pathIndex, u32 line, u32 start, u32 end.
// Symbols (one per declaration name position in the declaring file) are strictly sorted by (line, start). Each symbol owns the
// next `rowCount` rows; those rows are strictly sorted by (path string, line, start) where path strings compare by UTF-16 code
// unit (JS `<`). The declaration itself (the row whose position equals its own symbol in paths[0]) is never a row.

import { MAX_COLUMN, MAX_LINE, MAX_PATH_BYTES, type ShardError } from "./defShard";

export const REF_MAGIC = [0x43, 0x42, 0x58, 0x52] as const; // "CBXR"
export const REF_VERSION = 1;
export const MAX_REF_SHARD_BYTES = 8 * 1024 * 1024;
export const MAX_REF_PATHS = 65_535;

export const SYM_PARTIAL = 1; // some usages are missing (cap or abstained occurrences): the UI must say so
const KNOWN_SYM_FLAGS = SYM_PARTIAL;

const HEADER = 22;
const SYM_BYTES = 13;
const ROW_BYTES = 16;

export type RefShard = {
  /** `paths[0]` is the declaring file this shard describes; other entries are referencing files in the same snapshot. */
  paths: string[];
  /** Per symbol i: syms[3i] = line, syms[3i+1] = UTF-16 start of the declaration name, syms[3i+2] = number of rows. */
  syms: Uint32Array;
  /** Per symbol i: SYM_* bits. */
  symFlags: Uint8Array;
  /** Per row j: rows[4j] = index into `paths`, rows[4j+1] = line, rows[4j+2] = UTF-16 start, rows[4j+3] = end (exclusive). */
  rows: Uint32Array;
};

export type RefDecoded = { ok: true; shard: RefShard } | { ok: false; reason: ShardError };

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Well-formed (no lone surrogates, no BOM), NFC, relative, no empty, `.` or `..` segment, no backslash, newline or NUL. */
function validPath(p: string): boolean {
  if (p === "" || p.includes("\n") || p.includes("\0") || p.includes("\\") || p.includes("﻿")) return false;
  if (p !== p.toWellFormed() || p !== p.normalize("NFC")) return false;
  if (p.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return false;
  return enc.encode(p).length <= MAX_PATH_BYTES;
}

/** Throws RangeError on a shard that violates the invariants: producers must not write a shard the reader would refuse. */
export function encodeRefShard(shard: RefShard): Uint8Array {
  const symCount = shard.symFlags.length;
  const rowCount = shard.rows.length / 4;
  if (shard.syms.length !== 3 * symCount || !Number.isInteger(rowCount))
    throw new RangeError("column lengths disagree");
  if (shard.paths.length === 0 || shard.paths.length > MAX_REF_PATHS) throw new RangeError("size limits");
  if (!shard.paths.every(validPath) || new Set(shard.paths).size !== shard.paths.length)
    throw new RangeError("bad paths");
  const pathBytes = enc.encode(shard.paths.join("\n"));
  const total = HEADER + pathBytes.length + symCount * SYM_BYTES + rowCount * ROW_BYTES;
  if (total > MAX_REF_SHARD_BYTES) throw new RangeError("shard too large");
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  out.set(REF_MAGIC, 0);
  out[4] = REF_VERSION;
  v.setUint32(6, shard.paths.length, true);
  v.setUint32(10, pathBytes.length, true);
  v.setUint32(14, symCount, true);
  v.setUint32(18, rowCount, true);
  out.set(pathBytes, HEADER);
  let at = HEADER + pathBytes.length;
  for (let i = 0; i < symCount; i++) {
    for (let k = 0; k < 3; k++) {
      v.setUint32(at, shard.syms[3 * i + k] as number, true);
      at += 4;
    }
    out[at++] = shard.symFlags[i] as number;
  }
  for (let j = 0; j < rowCount; j++) {
    for (let k = 0; k < 4; k++) {
      v.setUint32(at, shard.rows[4 * j + k] as number, true);
      at += 4;
    }
  }
  const check = decodeRefShard(out, shard.paths[0] as string);
  if (!check.ok) throw new RangeError(`invalid shard: ${check.reason}`);
  return out;
}

/** `expectedPath`: the declaring file this shard must describe (`paths[0]`); a shard stored under another file's key is refused. */
export function decodeRefShard(bytes: Uint8Array, expectedPath: string): RefDecoded {
  if (bytes.length > MAX_REF_SHARD_BYTES) return { ok: false, reason: "too-large" };
  if (bytes.length < HEADER) return { ok: false, reason: "truncated" };
  if (REF_MAGIC.some((b, i) => bytes[i] !== b)) return { ok: false, reason: "bad-magic" };
  if (bytes[4] !== REF_VERSION || bytes[5] !== 0) return { ok: false, reason: "bad-version" };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pathCount = v.getUint32(6, true);
  const pathLen = v.getUint32(10, true);
  const symCount = v.getUint32(14, true);
  const rowCount = v.getUint32(18, true);
  if (pathCount === 0 || pathCount > MAX_REF_PATHS) return { ok: false, reason: "too-large" };
  const need = HEADER + pathLen + symCount * SYM_BYTES + rowCount * ROW_BYTES; // exact in a double: at most about 2^36
  if (need > MAX_REF_SHARD_BYTES) return { ok: false, reason: "too-large" };
  if (bytes.length < need) return { ok: false, reason: "truncated" };
  if (bytes.length > need) return { ok: false, reason: "trailing-bytes" };
  let paths: string[];
  try {
    paths = dec.decode(bytes.subarray(HEADER, HEADER + pathLen)).split("\n");
  } catch {
    return { ok: false, reason: "bad-paths" };
  }
  if (paths.length !== pathCount || !paths.every(validPath) || new Set(paths).size !== paths.length)
    return { ok: false, reason: "bad-paths" };
  if (paths[0] !== expectedPath) return { ok: false, reason: "wrong-file" };
  const syms = new Uint32Array(3 * symCount);
  const symFlags = new Uint8Array(symCount);
  const rows = new Uint32Array(4 * rowCount);
  let at = HEADER + pathLen;
  let rowSum = 0;
  let prevLine = 0;
  let prevStart = 0;
  for (let i = 0; i < symCount; i++) {
    const line = v.getUint32(at, true);
    const start = v.getUint32(at + 4, true);
    const n = v.getUint32(at + 8, true);
    const f = bytes[at + 12] as number;
    at += SYM_BYTES;
    if (f & ~KNOWN_SYM_FLAGS) return { ok: false, reason: "bad-flags" };
    if (line > MAX_LINE || start > MAX_COLUMN || n > rowCount) return { ok: false, reason: "bad-range" };
    if (line < 1) return { ok: false, reason: "bad-order" };
    if (i > 0 && (line < prevLine || (line === prevLine && start <= prevStart)))
      return { ok: false, reason: "bad-order" };
    syms.set([line, start, n], 3 * i);
    symFlags[i] = f;
    rowSum += n;
    prevLine = line;
    prevStart = start;
  }
  if (rowSum !== rowCount) return { ok: false, reason: "bad-range" };
  let row = 0;
  for (let i = 0; i < symCount; i++) {
    const symLine = syms[3 * i] as number;
    const symStart = syms[3 * i + 1] as number;
    const n = syms[3 * i + 2] as number;
    let prevPath = -1;
    let prevRowLine = 0;
    let prevRowStart = 0;
    for (let k = 0; k < n; k++, row++) {
      const p = v.getUint32(at, true);
      const line = v.getUint32(at + 4, true);
      const start = v.getUint32(at + 8, true);
      const end = v.getUint32(at + 12, true);
      at += ROW_BYTES;
      if (p >= pathCount) return { ok: false, reason: "bad-target" };
      if (line > MAX_LINE || end > MAX_COLUMN) return { ok: false, reason: "bad-range" };
      if (line < 1 || end <= start) return { ok: false, reason: "bad-order" };
      if (p === 0 && line === symLine && start === symStart) return { ok: false, reason: "bad-target" }; // the declaration
      if (k > 0) {
        if (p !== prevPath) {
          if ((paths[p] as string) < (paths[prevPath] as string)) return { ok: false, reason: "bad-order" };
        } else if (line < prevRowLine || (line === prevRowLine && start <= prevRowStart)) {
          return { ok: false, reason: "bad-order" };
        }
      }
      rows.set([p, line, start, end], 4 * row);
      prevPath = p;
      prevRowLine = line;
      prevRowStart = start;
    }
  }
  return { ok: true, shard: { paths, syms, symFlags, rows } };
}

/** Per shard prefix sums (first row of each symbol), built on first lookup: a decoded shard is read-only. */
const rowStarts = new WeakMap<RefShard, Uint32Array>();

function startsOf(shard: RefShard): Uint32Array {
  let starts = rowStarts.get(shard);
  if (starts === undefined) {
    const n = shard.symFlags.length;
    starts = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) starts[i + 1] = (starts[i] as number) + (shard.syms[3 * i + 2] as number);
    rowStarts.set(shard, starts);
  }
  return starts;
}

/**
 * The usages of the symbol declared at exactly (`line`, `start`) in this shard's file, or null when no symbol is declared
 * there. `rows` is a view of the shard's row column (4 values per row, layout as in `RefShard.rows`); do not mutate it.
 */
export function usagesOf(shard: RefShard, line: number, start: number): { rows: Uint32Array; partial: boolean } | null {
  let lo = 0;
  let hi = shard.symFlags.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const l = shard.syms[3 * mid] as number;
    const s = shard.syms[3 * mid + 1] as number;
    if (line < l || (line === l && start < s)) hi = mid - 1;
    else if (line > l || start > s) lo = mid + 1;
    else {
      const first = (startsOf(shard)[mid] as number) * 4;
      const last = first + (shard.syms[3 * mid + 2] as number) * 4;
      return {
        rows: shard.rows.subarray(first, last),
        partial: ((shard.symFlags[mid] as number) & SYM_PARTIAL) !== 0,
      };
    }
  }
  return null;
}
