// Definition shard (CIB-30a): the per-file, per-snapshot answer to "what does the token at this position define?". Positions
// are UTF-16 code units, as in the page DOM and JS strings (ADR-0004); the scorer converts to code points exactly once at its
// boundary. A shard is a flat, bounds-checked binary record so a corrupt or hostile store entry is refused, never trusted.
//
// Layout (little endian): magic "CBXS", u8 version, u8 reserved(0), u16 pathCount, u32 occCount, u16 pathBytesLen,
// then `pathBytesLen` bytes of UTF-8 paths separated by "\n" (index 0 is the shard's own file path), then per occurrence:
// u32 line, u32 start, u32 end, u32 targetPath, u32 targetLine, u32 targetStart, u8 flags. Occurrences are sorted by
// (line, start) and never overlap. Lines are 1-based, columns 0-based (UTF-16).

export const MAGIC = [0x43, 0x42, 0x58, 0x53] as const; // "CBXS"
export const VERSION = 1;
export const MAX_OCCURRENCES = 2_000_000;
export const MAX_PATHS = 4096;
export const MAX_PATH_BYTES = 1024;
export const MAX_PATH_TABLE_BYTES = 60_000;
export const MAX_LINE = 10_000_000; // generous: no real source file has more lines or a longer line
export const MAX_COLUMN = 10_000_000;

export const FLAG_ABSTAIN = 1; // no answer (dynamic, unresolved): the UI shows nothing
export const FLAG_EXTERNAL = 2; // target outside the snapshot (library, stdlib): the UI may label it, never navigates
const KNOWN_FLAGS = FLAG_ABSTAIN | FLAG_EXTERNAL;

export type DefShard = {
  /** `paths[0]` is the file this shard describes; other entries are target files inside the same snapshot. */
  paths: string[];
  /** Per occurrence i: occ[3i] = line, occ[3i+1] = UTF-16 start, occ[3i+2] = UTF-16 end (exclusive). */
  occ: Uint32Array;
  /** Per occurrence i: targets[3i] = index into `paths`, targets[3i+1] = line, targets[3i+2] = UTF-16 start. */
  targets: Uint32Array;
  /** Per occurrence i: FLAG_* bits. */
  flags: Uint8Array;
};

export type ShardError =
  | "bad-magic"
  | "bad-version"
  | "truncated"
  | "trailing-bytes"
  | "too-large"
  | "bad-paths"
  | "bad-flags"
  | "bad-order"
  | "bad-target"
  | "bad-range"
  | "wrong-file";

export type Decoded = { ok: true; shard: DefShard } | { ok: false; reason: ShardError };

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Well-formed (no lone surrogates, no BOM), NFC, relative, no empty, `.` or `..` segment, no backslash, newline or NUL. */
function validPath(p: string): boolean {
  if (p === "" || p.includes("\n") || p.includes("\0") || p.includes("\\") || p.includes("\uFEFF")) return false;
  if (p !== p.toWellFormed() || p !== p.normalize("NFC")) return false;
  if (p.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return false;
  return enc.encode(p).length <= MAX_PATH_BYTES;
}

/** Throws RangeError on a shard that violates the invariants: producers must not write a shard the reader would refuse. */
export function encodeShard(shard: DefShard): Uint8Array {
  const n = shard.flags.length;
  if (shard.occ.length !== 3 * n || shard.targets.length !== 3 * n) throw new RangeError("column lengths disagree");
  if (n > MAX_OCCURRENCES || shard.paths.length === 0 || shard.paths.length > MAX_PATHS)
    throw new RangeError("size limits");
  if (!shard.paths.every(validPath) || new Set(shard.paths).size !== shard.paths.length)
    throw new RangeError("bad paths");
  const pathBytes = enc.encode(shard.paths.join("\n"));
  if (pathBytes.length > MAX_PATH_TABLE_BYTES) throw new RangeError("path table too large");
  const out = new Uint8Array(4 + 1 + 1 + 2 + 4 + 2 + pathBytes.length + n * 25);
  const v = new DataView(out.buffer);
  out.set(MAGIC, 0);
  out[4] = VERSION;
  v.setUint16(6, shard.paths.length, true);
  v.setUint32(8, n, true);
  v.setUint16(12, pathBytes.length, true);
  out.set(pathBytes, 14);
  let at = 14 + pathBytes.length;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      v.setUint32(at, shard.occ[3 * i + k] as number, true);
      at += 4;
    }
    for (let k = 0; k < 3; k++) {
      v.setUint32(at, shard.targets[3 * i + k] as number, true);
      at += 4;
    }
    out[at++] = shard.flags[i] as number;
  }
  const check = decodeShard(out);
  if (!check.ok) throw new RangeError(`invalid shard: ${check.reason}`);
  return out;
}

/** `expectedPath`: the file this shard must describe (`paths[0]`); a shard stored under another file's key is refused. */
export function decodeShard(bytes: Uint8Array, expectedPath?: string): Decoded {
  if (bytes.length < 14) return { ok: false, reason: "truncated" };
  if (MAGIC.some((b, i) => bytes[i] !== b)) return { ok: false, reason: "bad-magic" };
  if (bytes[4] !== VERSION || bytes[5] !== 0) return { ok: false, reason: "bad-version" };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pathCount = v.getUint16(6, true);
  const n = v.getUint32(8, true);
  const pathLen = v.getUint16(12, true);
  if (n > MAX_OCCURRENCES || pathCount === 0 || pathCount > MAX_PATHS || pathLen > MAX_PATH_TABLE_BYTES)
    return { ok: false, reason: "too-large" };
  const need = 14 + pathLen + n * 25;
  if (bytes.length < need) return { ok: false, reason: "truncated" };
  if (bytes.length > need) return { ok: false, reason: "trailing-bytes" };
  let paths: string[];
  try {
    paths = dec.decode(bytes.subarray(14, 14 + pathLen)).split("\n");
  } catch {
    return { ok: false, reason: "bad-paths" };
  }
  if (paths.length !== pathCount || !paths.every(validPath) || new Set(paths).size !== paths.length)
    return { ok: false, reason: "bad-paths" };
  if (expectedPath !== undefined && paths[0] !== expectedPath) return { ok: false, reason: "wrong-file" };
  const occ = new Uint32Array(3 * n);
  const targets = new Uint32Array(3 * n);
  const flags = new Uint8Array(n);
  let at = 14 + pathLen;
  let prevLine = 0;
  let prevEnd = 0;
  for (let i = 0; i < n; i++) {
    const line = v.getUint32(at, true);
    const start = v.getUint32(at + 4, true);
    const end = v.getUint32(at + 8, true);
    const tPath = v.getUint32(at + 12, true);
    const tLine = v.getUint32(at + 16, true);
    const tStart = v.getUint32(at + 20, true);
    const f = bytes[at + 24] as number;
    at += 25;
    if (f & ~KNOWN_FLAGS || f === KNOWN_FLAGS) return { ok: false, reason: "bad-flags" }; // abstain and external are exclusive
    if (line > MAX_LINE || end > MAX_COLUMN || tLine > MAX_LINE || tStart > MAX_COLUMN)
      return { ok: false, reason: "bad-range" };
    if (line < 1 || end <= start) return { ok: false, reason: "bad-order" };
    if (i > 0 && (line < prevLine || (line === prevLine && start < prevEnd))) return { ok: false, reason: "bad-order" };
    const answered = (f & (FLAG_ABSTAIN | FLAG_EXTERNAL)) === 0;
    if (answered && (tPath >= pathCount || tLine < 1)) return { ok: false, reason: "bad-target" };
    if (!answered && (tPath !== 0 || tLine !== 0 || tStart !== 0)) return { ok: false, reason: "bad-target" };
    occ.set([line, start, end], 3 * i);
    targets.set([tPath, tLine, tStart], 3 * i);
    flags[i] = f;
    prevLine = line;
    prevEnd = end;
  }
  return { ok: true, shard: { paths, occ, targets, flags } };
}

export type Hit =
  | { kind: "definition"; path: string; line: number; start: number }
  | { kind: "external" }
  | { kind: "abstain" };

/** The answer for the token covering UTF-16 column `col` of `line`, or null when no occurrence covers it. */
export function lookup(shard: DefShard, line: number, col: number): Hit | null {
  let lo = 0;
  let hi = shard.flags.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const l = shard.occ[3 * mid] as number;
    const s = shard.occ[3 * mid + 1] as number;
    const e = shard.occ[3 * mid + 2] as number;
    if (line < l || (line === l && col < s)) hi = mid - 1;
    else if (line > l || col >= e) lo = mid + 1;
    else {
      const f = shard.flags[mid] as number;
      if (f & FLAG_ABSTAIN) return { kind: "abstain" };
      if (f & FLAG_EXTERNAL) return { kind: "external" };
      return {
        kind: "definition",
        path: shard.paths[shard.targets[3 * mid] as number] as string,
        line: shard.targets[3 * mid + 1] as number,
        start: shard.targets[3 * mid + 2] as number,
      };
    }
  }
  return null;
}
