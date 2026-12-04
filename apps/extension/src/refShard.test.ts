import { describe, expect, it } from "vitest";
import { MAX_COLUMN, MAX_LINE, type ShardError } from "./defShard";
import {
  decodeRefShard,
  encodeRefShard,
  MAX_REF_PATHS,
  MAX_REF_SHARD_BYTES,
  type RefShard,
  SYM_PARTIAL,
  usagesOf,
} from "./refShard";

/** One symbol declared at a.ts 3:4 with two usages: a.ts 7:[1,4) and b.ts 2:[5,8). */
function tiny(): RefShard {
  return {
    paths: ["a.ts", "b.ts"],
    syms: Uint32Array.from([3, 4, 2]),
    symFlags: Uint8Array.from([0]),
    rows: Uint32Array.from([0, 7, 1, 4, 1, 2, 5, 8]),
  };
}

// Hand-computed bytes of tiny() (all integers little endian), 76 bytes = 22 header + 9 paths + 13 sym + 2 x 16 rows.
const GOLDEN_HEX = [
  "43425852", // magic "CBXR"
  "01", // version 1
  "00", // reserved
  "02000000", // pathCount 2
  "09000000", // pathBytes 9
  "01000000", // symCount 1
  "02000000", // rowCount 2
  "612e74730a622e7473", // "a.ts\nb.ts"
  "03000000", // sym line 3
  "04000000", // sym start 4
  "02000000", // sym rowCount 2
  "00", // sym flags
  "00000000070000000100000004000000", // row 0: path 0, line 7, start 1, end 4
  "01000000020000000500000008000000", // row 1: path 1, line 2, start 5, end 8
].join("");

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(s: string): Uint8Array {
  return Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
}

function golden(): Uint8Array {
  return fromHex(GOLDEN_HEX);
}

// Offsets in the golden vector.
const O = { pathCount: 6, pathBytes: 10, symCount: 14, rowCount: 18, paths: 22, sym: 31, row0: 44, row1: 60 } as const;

function setByte(i: number, value: number): (bytes: Uint8Array) => void {
  return (bytes) => {
    bytes[i] = value;
  };
}

function patched(...edits: Array<(bytes: Uint8Array, v: DataView) => void>): Uint8Array {
  const bytes = golden();
  const v = new DataView(bytes.buffer);
  for (const edit of edits) edit(bytes, v);
  return bytes;
}

function reason(bytes: Uint8Array, expected = "a.ts"): ShardError | "ok" {
  const r = decodeRefShard(bytes, expected);
  return r.ok ? "ok" : r.reason;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("golden vector", () => {
  it("encodes the tiny shard to the hand-computed bytes", () => {
    expect(hex(encodeRefShard(tiny()))).toBe(GOLDEN_HEX);
    expect(GOLDEN_HEX.length / 2).toBe(76);
  });

  it("decodes the hand-computed bytes back to the tiny shard", () => {
    const r = decodeRefShard(golden(), "a.ts");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.shard).toEqual(tiny());
  });
});

describe("round trip", () => {
  it("round-trips an empty shard (no symbols, no rows)", () => {
    const s: RefShard = {
      paths: ["a.ts"],
      syms: new Uint32Array(0),
      symFlags: new Uint8Array(0),
      rows: new Uint32Array(0),
    };
    const r = decodeRefShard(encodeRefShard(s), "a.ts");
    expect(r).toEqual({ ok: true, shard: s });
  });

  it("round-trips symbols with zero rows and with the partial flag", () => {
    const s: RefShard = {
      paths: ["a.ts", "z/b.ts"],
      syms: Uint32Array.from([1, 0, 0, 2, 3, 1, 9, 9, 0]),
      symFlags: Uint8Array.from([0, SYM_PARTIAL, SYM_PARTIAL]),
      rows: Uint32Array.from([1, 5, 0, 2]),
    };
    expect(decodeRefShard(encodeRefShard(s), "a.ts")).toEqual({ ok: true, shard: s });
  });

  it("round-trips non-ASCII paths and extreme positions", () => {
    const s: RefShard = {
      paths: ["src/é.ts", "日本/語.ts"],
      syms: Uint32Array.from([MAX_LINE, MAX_COLUMN, 1]),
      symFlags: Uint8Array.from([0]),
      rows: Uint32Array.from([1, MAX_LINE, 0, MAX_COLUMN]),
    };
    expect(decodeRefShard(encodeRefShard(s), "src/é.ts")).toEqual({ ok: true, shard: s });
  });
});

/** A random shard satisfying every invariant, and the expected rows per symbol. */
function randomShard(rand: () => number): RefShard {
  const int = (n: number) => Math.floor(rand() * n);
  const others = Array.from({ length: int(5) }, (_, i) => `d${int(3)}/f${i}.ts`);
  const paths = ["decl.ts", ...new Set(others)];
  const symCount = int(9);
  const syms: number[] = [];
  const flags: number[] = [];
  const rows: number[] = [];
  let line = 1 + int(3);
  let start = int(5);
  for (let i = 0; i < symCount; i++) {
    const cand = new Map<string, number[]>();
    for (let k = int(7); k > 0; k--) {
      const p = int(paths.length);
      const l = 1 + int(6);
      const s = int(6);
      if (p === 0 && l === line && s === start) continue; // the declaration is never a row
      cand.set(`${p}:${l}:${s}`, [p, l, s, s + 1 + int(4)]);
    }
    const sorted = [...cand.values()].sort(
      (a, b) =>
        ((paths[a[0] as number] as string) < (paths[b[0] as number] as string)
          ? -1
          : (paths[a[0] as number] as string) > (paths[b[0] as number] as string)
            ? 1
            : 0) ||
        (a[1] as number) - (b[1] as number) ||
        (a[2] as number) - (b[2] as number),
    );
    syms.push(line, start, sorted.length);
    flags.push(int(2) * SYM_PARTIAL);
    for (const r of sorted) rows.push(...r);
    if (rand() < 0.5) {
      line += 1 + int(3);
      start = int(5);
    } else {
      start += 1 + int(5);
    }
  }
  return {
    paths,
    syms: Uint32Array.from(syms),
    symFlags: Uint8Array.from(flags),
    rows: Uint32Array.from(rows),
  };
}

describe("invariant fuzz (seeded)", () => {
  it("every generated valid shard round-trips and usagesOf returns exactly its rows", () => {
    const rand = mulberry32(0xc0ffee);
    for (let iter = 0; iter < 300; iter++) {
      const s = randomShard(rand);
      const r = decodeRefShard(encodeRefShard(s), "decl.ts");
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.shard).toEqual(s);
      let at = 0;
      for (let i = 0; i < s.symFlags.length; i++) {
        const n = s.syms[3 * i + 2] as number;
        const u = usagesOf(r.shard, s.syms[3 * i] as number, s.syms[3 * i + 1] as number);
        expect(u).not.toBeNull();
        expect(Array.from(u?.rows ?? [])).toEqual(Array.from(s.rows.subarray(4 * at, 4 * (at + n))));
        expect(u?.partial).toBe(((s.symFlags[i] as number) & SYM_PARTIAL) !== 0);
        at += n;
      }
    }
  });

  it("random byte corruption of a valid shard never throws", () => {
    const rand = mulberry32(42);
    for (let iter = 0; iter < 300; iter++) {
      const bytes = encodeRefShard(randomShard(rand));
      for (let k = 0; k < 4; k++) bytes[Math.floor(rand() * bytes.length)] = Math.floor(rand() * 256);
      expect(() => decodeRefShard(bytes, "decl.ts")).not.toThrow();
    }
  });
});

describe("decode refusals (one per reason)", () => {
  it("accepts the unmodified golden vector", () => {
    expect(reason(golden())).toBe("ok");
  });

  it("bad-magic", () => {
    expect(reason(patched(setByte(0, 0x43 ^ 1)))).toBe("bad-magic");
    expect(reason(Uint8Array.from([0x43, 0x42, 0x58, 0x53, ...golden().subarray(4)]))).toBe("bad-magic"); // CBXS
  });

  it("bad-version (version byte and reserved byte)", () => {
    expect(reason(patched(setByte(4, 2)))).toBe("bad-version");
    expect(reason(patched(setByte(4, 0)))).toBe("bad-version");
    expect(reason(patched(setByte(5, 1)))).toBe("bad-version");
  });

  it("truncated: every proper prefix is refused", () => {
    const g = golden();
    for (let n = 0; n < g.length; n++) expect(reason(g.subarray(0, n))).toBe("truncated");
  });

  it("trailing-bytes", () => {
    expect(reason(Uint8Array.from([...golden(), 0]))).toBe("trailing-bytes");
  });

  it("too-large: byte length, path count, and declared counts", () => {
    expect(reason(new Uint8Array(MAX_REF_SHARD_BYTES + 1))).toBe("too-large");
    expect(reason(patched((_, v) => v.setUint32(O.pathCount, MAX_REF_PATHS + 1, true)))).toBe("too-large");
    expect(reason(patched((_, v) => v.setUint32(O.pathCount, 0, true)))).toBe("too-large");
    expect(reason(patched((_, v) => v.setUint32(O.symCount, 0xffffffff, true)))).toBe("too-large");
    expect(reason(patched((_, v) => v.setUint32(O.rowCount, 0xffffffff, true)))).toBe("too-large");
    expect(reason(patched((_, v) => v.setUint32(O.pathBytes, 0xffffffff, true)))).toBe("too-large");
  });

  it("bad-paths: non-UTF-8, duplicate, count mismatch, empty segment", () => {
    expect(reason(patched(setByte(O.paths, 0xff)))).toBe("bad-paths");
    expect(reason(patched(setByte(O.paths + 5, 0x61)))).toBe("bad-paths"); // "a.ts\na.ts"
    expect(reason(patched(setByte(O.paths + 4, 0x2f)))).toBe("bad-paths"); // one path "a.ts/b.ts", count says 2
    expect(reason(patched(setByte(O.paths, 0x0a)))).toBe("bad-paths"); // "\n.ts\nb.ts": three entries, count says 2
    expect(reason(patched(setByte(O.paths, 0x5c)))).toBe("bad-paths"); // backslash
  });

  it("wrong-file", () => {
    expect(reason(golden(), "b.ts")).toBe("wrong-file");
    expect(reason(golden(), "")).toBe("wrong-file");
  });

  it("bad-flags", () => {
    expect(reason(patched(setByte(O.sym + 12, 2)))).toBe("bad-flags");
    expect(reason(patched(setByte(O.sym + 12, 0x81)))).toBe("bad-flags");
  });

  it("bad-range", () => {
    expect(reason(patched((_, v) => v.setUint32(O.sym, MAX_LINE + 1, true)))).toBe("bad-range");
    expect(reason(patched((_, v) => v.setUint32(O.sym + 4, MAX_COLUMN + 1, true)))).toBe("bad-range");
    expect(reason(patched((_, v) => v.setUint32(O.row0 + 12, MAX_COLUMN + 1, true)))).toBe("bad-range");
    expect(reason(patched((_, v) => v.setUint32(O.row0 + 4, MAX_LINE + 1, true)))).toBe("bad-range");
    expect(reason(patched((_, v) => v.setUint32(O.sym + 8, 1, true)))).toBe("bad-range"); // per-symbol rows sum != rowCount
    expect(reason(patched((_, v) => v.setUint32(O.sym + 8, 3, true)))).toBe("bad-range");
  });

  it("bad-order: row geometry", () => {
    expect(reason(patched((_, v) => v.setUint32(O.row0 + 12, 1, true)))).toBe("bad-order"); // end == start
    expect(reason(patched((_, v) => v.setUint32(O.row0 + 4, 0, true)))).toBe("bad-order"); // line 0
  });

  it("bad-order: rows out of (path, line, start) order or duplicated", () => {
    // paths swapped: b.ts row first
    expect(
      reason(
        patched((_, v) => {
          v.setUint32(O.row0, 1, true);
          v.setUint32(O.row1, 0, true);
        }),
      ),
    ).toBe("bad-order");
    // same path, line descending (both rows in b.ts)
    expect(
      reason(
        patched((_, v) => {
          v.setUint32(O.row0, 1, true);
          v.setUint32(O.row0 + 4, 9, true);
        }),
      ),
    ).toBe("bad-order");
    // exact duplicate row
    expect(
      reason(
        patched((b) => {
          b.copyWithin(O.row1, O.row0, O.row0 + 16);
        }),
      ),
    ).toBe("bad-order");
    // same path and line, start descending
    expect(
      reason(
        patched((_, v) => {
          v.setUint32(O.row1, 0, true);
          v.setUint32(O.row1 + 4, 7, true);
          v.setUint32(O.row1 + 8, 0, true);
          v.setUint32(O.row1 + 12, 1, true);
        }),
      ),
    ).toBe("bad-order");
  });

  it("bad-order: symbols unsorted, duplicated or at line 0", () => {
    const two = encodeRefShard({
      paths: ["a.ts"],
      syms: Uint32Array.from([1, 0, 0, 2, 0, 0]),
      symFlags: Uint8Array.from([0, 0]),
      rows: new Uint32Array(0),
    });
    const base = 22 + 4; // header + "a.ts"
    const edit = (f: (v: DataView) => void) => {
      const b = two.slice();
      f(new DataView(b.buffer));
      return reason(b);
    };
    expect(reason(two)).toBe("ok");
    expect(
      edit((v) => {
        v.setUint32(base + 4, 5, true);
        v.setUint32(base + 13, 1, true);
        v.setUint32(base + 17, 2, true);
      }),
    ).toBe("bad-order"); // same line, start descending
    expect(
      edit((v) => {
        v.setUint32(base + 13, 1, true);
        v.setUint32(base + 17, 0, true);
      }),
    ).toBe("bad-order"); // duplicate (1,0)
    expect(edit((v) => v.setUint32(base + 13, 0, true))).toBe("bad-order"); // line goes backwards / line 0
    expect(edit((v) => v.setUint32(base, 0, true))).toBe("bad-order"); // first symbol at line 0
  });

  it("bad-target: out-of-range path index and the declaration itself", () => {
    expect(reason(patched((_, v) => v.setUint32(O.row1, 2, true)))).toBe("bad-target");
    expect(reason(patched((_, v) => v.setUint32(O.row1, 0xffffffff, true)))).toBe("bad-target");
    // row 0 moved onto the declaration position a.ts 3:4
    expect(
      reason(
        patched((_, v) => {
          v.setUint32(O.row0 + 4, 3, true);
          v.setUint32(O.row0 + 8, 4, true);
          v.setUint32(O.row0 + 12, 5, true);
        }),
      ),
    ).toBe("bad-target");
  });

  it("a row at the declaration position in ANOTHER file is not the declaration", () => {
    expect(
      reason(
        patched((_, v) => {
          v.setUint32(O.row1 + 4, 3, true);
          v.setUint32(O.row1 + 8, 4, true);
          v.setUint32(O.row1 + 12, 5, true);
        }),
      ),
    ).toBe("ok");
  });
});

describe("mutation negative controls", () => {
  it("flipping any bit of any header byte is refused, never thrown", () => {
    for (let i = 0; i < 22; i++) {
      for (let bit = 0; bit < 8; bit++) {
        const b = golden();
        b[i] = (b[i] as number) ^ (1 << bit);
        expect(() => decodeRefShard(b, "a.ts")).not.toThrow();
        expect(reason(b), `byte ${i} bit ${bit}`).not.toBe("ok");
      }
    }
  });

  it("flipping any bit anywhere never throws", () => {
    const g = golden();
    for (let i = 0; i < g.length; i++) {
      for (let bit = 0; bit < 8; bit++) {
        const b = g.slice();
        b[i] = (b[i] as number) ^ (1 << bit);
        expect(() => decodeRefShard(b, "a.ts")).not.toThrow();
      }
    }
  });

  it("flipping any bit of the symbol and row columns that changes a value is refused or still invariant-valid", () => {
    // A flipped bit may produce another valid shard; whenever decode says ok the result must re-encode to the same bytes.
    const g = golden();
    for (let i = O.sym; i < g.length; i++) {
      for (let bit = 0; bit < 8; bit++) {
        const b = g.slice();
        b[i] = (b[i] as number) ^ (1 << bit);
        const r = decodeRefShard(b, "a.ts");
        if (r.ok) expect(hex(encodeRefShard(r.shard))).toBe(hex(b));
      }
    }
  });

  it("decode never returns a shard that encode would refuse (random bytes after a valid header)", () => {
    const rand = mulberry32(7);
    for (let iter = 0; iter < 200; iter++) {
      const b = golden();
      for (let i = O.paths; i < b.length; i++) if (rand() < 0.1) b[i] = Math.floor(rand() * 256);
      const r = decodeRefShard(b, "a.ts");
      if (r.ok) expect(() => encodeRefShard(r.shard)).not.toThrow();
    }
  });
});

describe("encodeRefShard refuses invalid shards", () => {
  const bad = (edit: (s: RefShard) => RefShard) => () => encodeRefShard(edit(tiny()));

  it("throws RangeError on each invariant breach", () => {
    expect(bad((s) => ({ ...s, syms: Uint32Array.from([3, 4]) }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, rows: Uint32Array.from([0, 7, 1]) }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, paths: [] }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, paths: ["a.ts", "a.ts"] }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, paths: ["a.ts", "../b.ts"] }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, paths: ["a.ts", "b\\c.ts"] }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, symFlags: Uint8Array.from([2]) }))).toThrow(RangeError);
    expect(bad((s) => ({ ...s, rows: Uint32Array.from([0, 7, 1, 4, 2, 2, 5, 8]) }))).toThrow(RangeError); // index range
    expect(bad((s) => ({ ...s, rows: Uint32Array.from([1, 2, 5, 8, 0, 7, 1, 4]) }))).toThrow(RangeError); // order
    expect(bad((s) => ({ ...s, rows: Uint32Array.from([0, 3, 4, 5, 1, 2, 5, 8]) }))).toThrow(RangeError); // declaration
    expect(bad((s) => ({ ...s, syms: Uint32Array.from([3, 4, 1]) }))).toThrow(RangeError); // row sum
  });

  it("throws on too many paths", () => {
    const paths = Array.from({ length: MAX_REF_PATHS + 1 }, (_, i) => `f${i}.ts`);
    const s: RefShard = {
      paths,
      syms: new Uint32Array(0),
      symFlags: new Uint8Array(0),
      rows: new Uint32Array(0),
    };
    expect(() => encodeRefShard(s)).toThrow(RangeError);
  });

  it("does not mutate its input", () => {
    const s = tiny();
    encodeRefShard(s);
    expect(s).toEqual(tiny());
  });
});

describe("usagesOf", () => {
  function two(): RefShard {
    return {
      paths: ["a.ts", "b.ts"],
      // sym 0 (1:0) has 1 row; sym 1 (5:2) has 0 rows and is partial; sym 2 (5:9) has 2 rows
      syms: Uint32Array.from([1, 0, 1, 5, 2, 0, 5, 9, 2]),
      symFlags: Uint8Array.from([0, SYM_PARTIAL, 0]),
      rows: Uint32Array.from([1, 4, 0, 3, 0, 8, 0, 1, 1, 2, 2, 3]),
    };
  }

  it("hit returns exactly the symbol's rows and its partial flag", () => {
    const s = two();
    expect(Array.from(usagesOf(s, 1, 0)?.rows ?? [])).toEqual([1, 4, 0, 3]);
    expect(usagesOf(s, 1, 0)?.partial).toBe(false);
    expect(Array.from(usagesOf(s, 5, 9)?.rows ?? [])).toEqual([0, 8, 0, 1, 1, 2, 2, 3]);
  });

  it("a partial symbol with no rows is a hit with empty rows", () => {
    const u = usagesOf(two(), 5, 2);
    expect(u?.rows.length).toBe(0);
    expect(u?.partial).toBe(true);
  });

  it("miss returns null (before, between, after, wrong column, wrong line)", () => {
    const s = two();
    expect(usagesOf(s, 0, 0)).toBeNull();
    expect(usagesOf(s, 1, 1)).toBeNull();
    expect(usagesOf(s, 2, 0)).toBeNull();
    expect(usagesOf(s, 5, 3)).toBeNull();
    expect(usagesOf(s, 5, 10)).toBeNull();
    expect(usagesOf(s, 6, 0)).toBeNull();
  });

  it("an empty shard has no hit", () => {
    const s: RefShard = {
      paths: ["a.ts"],
      syms: new Uint32Array(0),
      symFlags: new Uint8Array(0),
      rows: new Uint32Array(0),
    };
    expect(usagesOf(s, 1, 0)).toBeNull();
  });

  it("works on a decoded golden shard", () => {
    const r = decodeRefShard(golden(), "a.ts");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Array.from(usagesOf(r.shard, 3, 4)?.rows ?? [])).toEqual([0, 7, 1, 4, 1, 2, 5, 8]);
    expect(usagesOf(r.shard, 3, 5)).toBeNull();
  });
});

/** A shard with no symbols whose path table is exactly `table` (raw bytes) and whose declared path count is `count`. */
function rawShard(table: Uint8Array, count: number): Uint8Array {
  const b = new Uint8Array(22 + table.length);
  const v = new DataView(b.buffer);
  b.set([0x43, 0x42, 0x58, 0x52, 1, 0], 0);
  v.setUint32(6, count, true);
  v.setUint32(10, table.length, true);
  b.set(table, 22);
  return b;
}

const utf8 = (s: string) => new TextEncoder().encode(s);

describe("path validation", () => {
  const empty = (paths: string[]): RefShard => ({
    paths,
    syms: new Uint32Array(0),
    symFlags: new Uint8Array(0),
    rows: new Uint32Array(0),
  });

  it("accepts a plain path and a path of exactly 1024 UTF-8 bytes", () => {
    expect(reason(rawShard(utf8("a.ts"), 1))).toBe("ok");
    const long = `${"a".repeat(1020)}.tsx`;
    expect(reason(rawShard(utf8(long), 1), long)).toBe("ok");
  });

  const hostile: Array<[string, string]> = [
    ["empty path", ""],
    ["empty segment", "a//b.ts"],
    ["dot segment", "a/./b.ts"],
    ["dot-dot segment", "a/../b.ts"],
    ["leading slash", "/a.ts"],
    ["trailing slash", "a/"],
    ["NUL", "a\0b.ts"],
    ["BOM", "\uFEFFa.ts"],
    ["backslash", "a\\b.ts"],
    ["non-NFC", "e\u0301.ts"],
    ["over-length (1025 bytes)", `${"a".repeat(1021)}.tsx`],
  ];

  for (const [name, p] of hostile) {
    it(`refuses ${name} on decode and encode`, () => {
      expect(reason(rawShard(utf8(p), 1), p)).toBe("bad-paths");
      expect(() => encodeRefShard(empty([p]))).toThrow(RangeError);
    });
  }

  it("refuses a lone surrogate (ED A0 80 is not UTF-8) on decode and encode", () => {
    expect(reason(rawShard(Uint8Array.of(0xed, 0xa0, 0x80), 1), "\uFFFD")).toBe("bad-paths");
    expect(() => encodeRefShard(empty(["\ud800.ts"]))).toThrow(RangeError);
  });

  it("refuses an empty path table (one declared path, zero bytes)", () => {
    expect(reason(rawShard(new Uint8Array(0), 1), "")).toBe("bad-paths");
  });
});

describe("row order is UTF-16 code-unit order", () => {
  // U+10000 is the surrogate pair D800 DC00 in UTF-16 (sorts BEFORE U+FF61) but F0 90 80 80 in UTF-8 (sorts AFTER EF BD A1).
  const astral = "\u{10000}.ts";
  const fullwidth = "\uFF61.ts";
  const make = (first: number, second: number): RefShard => ({
    paths: ["d.ts", astral, fullwidth],
    syms: Uint32Array.from([1, 0, 2]),
    symFlags: Uint8Array.from([0]),
    rows: Uint32Array.from([first, 1, 0, 1, second, 1, 0, 1]),
  });

  it("the two orderings really disagree", () => {
    expect(astral < fullwidth).toBe(true);
    const a = utf8(astral);
    const b = utf8(fullwidth);
    expect((a[0] as number) > (b[0] as number)).toBe(true);
  });

  it("encode and decode accept UTF-16 order and refuse UTF-8 byte order", () => {
    const ok = encodeRefShard(make(1, 2));
    expect(decodeRefShard(ok, "d.ts")).toEqual({ ok: true, shard: make(1, 2) });
    expect(() => encodeRefShard(make(2, 1))).toThrow(RangeError);
    // the same bytes as `ok` with the two row path indexes swapped are refused by decode
    const swapped = ok.slice();
    const v = new DataView(swapped.buffer);
    const rows = swapped.length - 32;
    v.setUint32(rows, 2, true);
    v.setUint32(rows + 16, 1, true);
    expect(reason(swapped, "d.ts")).toBe("bad-order");
  });
});

describe("size cap", () => {
  // 22 header + 13 path table ("a.ts\nbbbbb.ts") + 13 symbol + 16 per row: 524,285 rows is exactly 8 MiB.
  const ROWS_AT_CAP = 524_285;

  function atCap(rowCount: number): Uint8Array {
    const table = utf8("a.ts\nbbbbb.ts");
    const b = new Uint8Array(22 + table.length + 13 + 16 * rowCount);
    const v = new DataView(b.buffer);
    b.set([0x43, 0x42, 0x58, 0x52, 1, 0], 0);
    v.setUint32(6, 2, true);
    v.setUint32(10, table.length, true);
    v.setUint32(14, 1, true);
    v.setUint32(18, rowCount, true);
    b.set(table, 22);
    let at = 22 + table.length;
    v.setUint32(at, 1, true); // symbol at 1:0
    v.setUint32(at + 8, rowCount, true);
    at += 13;
    for (let j = 0; j < rowCount; j++, at += 16) {
      v.setUint32(at, 1, true);
      v.setUint32(at + 4, j + 1, true);
      v.setUint32(at + 8, 0, true);
      v.setUint32(at + 12, 1, true);
    }
    return b;
  }

  it("accepts exactly 8 MiB and refuses 8 MiB + 16 bytes (one more row)", () => {
    const exact = atCap(ROWS_AT_CAP);
    expect(exact.length).toBe(MAX_REF_SHARD_BYTES);
    const r = decodeRefShard(exact, "a.ts");
    expect(r.ok).toBe(true);
    if (r.ok) expect(encodeRefShard(r.shard).length).toBe(MAX_REF_SHARD_BYTES);
    expect(reason(atCap(ROWS_AT_CAP + 1))).toBe("too-large");
  });

  it("encode refuses a shard over the cap before building it", () => {
    const rows = new Uint32Array(4 * (ROWS_AT_CAP + 1));
    const s: RefShard = {
      paths: ["a.ts", "bbbbb.ts"],
      syms: Uint32Array.from([1, 0, ROWS_AT_CAP + 1]),
      symFlags: Uint8Array.from([0]),
      rows,
    };
    expect(() => encodeRefShard(s)).toThrow("shard too large");
  });
});
