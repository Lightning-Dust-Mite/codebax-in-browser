import { describe, expect, it } from "vitest";
import { type DefShard, FLAG_ABSTAIN } from "./defShard";
import {
  decodeHoverShard,
  encodeHoverShard,
  type HoverShard,
  hoverAt,
  MAX_HOVER_SHARD_BYTES,
  MAX_HOVER_STRING_BYTES,
} from "./hoverShard";

const te = new TextEncoder();

/** Build a shard from entries [line, start, text] (must be sorted) with deduplicated strings. */
function build(path: string, rows: [number, number, string][]): HoverShard {
  const texts: string[] = [];
  const entries: number[] = [];
  for (const [line, start, text] of rows) {
    let k = texts.indexOf(text);
    if (k < 0) k = texts.push(text) - 1;
    entries.push(line, start, k);
  }
  const parts = texts.map((t) => te.encode(t));
  const offsets = [0];
  for (const p of parts) offsets.push((offsets[offsets.length - 1] as number) + p.length);
  const strings = new Uint8Array(offsets[offsets.length - 1] as number);
  parts.forEach((p, i) => {
    strings.set(p, offsets[i] as number);
  });
  return { path, entries: Uint32Array.from(entries), offsets: Uint32Array.from(offsets), strings };
}

type Raw = { path?: Uint8Array; entries?: number[]; offsets?: number[]; strings?: Uint8Array; strCount?: number };

/** Hand-assemble a CBXH byte image so refusal tests can write invalid content the encoder would reject. */
function raw(r: Raw = {}): Uint8Array {
  const path = r.path ?? te.encode("a.ts");
  const entries = r.entries ?? [2, 4, 0];
  const offsets = r.offsets ?? [0, 2];
  const strings = r.strings ?? te.encode("hi");
  const strCount = r.strCount ?? offsets.length - 1;
  const out = new Uint8Array(8 + path.length + 12 + entries.length * 4 + offsets.length * 4 + strings.length);
  const v = new DataView(out.buffer);
  out.set([0x43, 0x42, 0x58, 0x48, 1, 0], 0);
  v.setUint16(6, path.length, true);
  out.set(path, 8);
  let at = 8 + path.length;
  v.setUint32(at, entries.length / 3, true);
  v.setUint32(at + 4, strCount, true);
  v.setUint32(at + 8, strings.length, true);
  at += 12;
  for (const x of entries) {
    v.setUint32(at, x, true);
    at += 4;
  }
  for (const x of offsets) {
    v.setUint32(at, x, true);
    at += 4;
  }
  out.set(strings, at);
  return out;
}

function reason(bytes: Uint8Array, path = "a.ts"): string {
  const r = decodeHoverShard(bytes, path);
  return r.ok ? "ok" : r.reason;
}

function def(): DefShard {
  return {
    paths: ["a.ts"],
    // line 2 [4,7), line 2 [9,12) abstain, line 5 [0,3)
    occ: Uint32Array.from([2, 4, 7, 2, 9, 12, 5, 0, 3]),
    targets: new Uint32Array(9),
    flags: Uint8Array.from([0, FLAG_ABSTAIN, 0]),
  };
}

describe("round trip", () => {
  it("decodes what it encodes, including multibyte text and deduplicated strings", () => {
    const s = build("src/ü.ts", [
      [2, 4, "const x: number"],
      [2, 9, "日本語 🙂"],
      [5, 0, "const x: number"],
    ]);
    expect(s.offsets.length).toBe(3); // deduped
    const out = decodeHoverShard(encodeHoverShard(s), "src/ü.ts");
    if (!out.ok) throw new Error(out.reason);
    expect(out.shard.path).toBe("src/ü.ts");
    expect([...out.shard.entries]).toEqual([...s.entries]);
    expect([...out.shard.offsets]).toEqual([...s.offsets]);
    expect([...out.shard.strings]).toEqual([...s.strings]);
  });

  it("round-trips an empty shard", () => {
    const s = build("a.ts", []);
    const out = decodeHoverShard(encodeHoverShard(s), "a.ts");
    expect(out.ok).toBe(true);
  });

  it("round-trips seeded random shards and never throws on mutated bytes", () => {
    let seed = 0x9e3779b9;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x1234567) | 0;
      return (seed >>> 0) % n;
    };
    const alphabet = ["a", "b", "é", "日", "🙂", " ", "<", ">", "&"];
    for (let iter = 0; iter < 60; iter++) {
      const rows: [number, number, string][] = [];
      let line = 1;
      let start = 0;
      for (let i = 0, n = rnd(12); i < n; i++) {
        if (rnd(3) === 0) {
          line += 1 + rnd(4);
          start = rnd(5);
        } else start += 1 + rnd(6);
        let t = "";
        for (let c = 0, m = 1 + rnd(8); c < m; c++) t += alphabet[rnd(alphabet.length)];
        rows.push([line, start, t]);
      }
      const s = build("f.ts", rows);
      const bytes = encodeHoverShard(s);
      const out = decodeHoverShard(bytes, "f.ts");
      if (!out.ok) throw new Error(out.reason);
      expect([...out.shard.entries]).toEqual([...s.entries]);
      expect([...out.shard.strings]).toEqual([...s.strings]);
      for (let m = 0; m < 20; m++) {
        const bad = bytes.slice();
        bad[rnd(bad.length)] = rnd(256);
        expect(() => decodeHoverShard(bad, "f.ts")).not.toThrow();
      }
    }
  });
});

describe("golden vector", () => {
  it("matches the hand-computed byte image", () => {
    const s = build("a.ts", [
      [2, 4, "hi"],
      [5, 0, "x"],
    ]);
    const expected = Uint8Array.from([
      0x43,
      0x42,
      0x58,
      0x48,
      0x01,
      0x00,
      0x04,
      0x00, // "CBXH", v1, 0, pathBytes=4
      0x61,
      0x2e,
      0x74,
      0x73, // "a.ts"
      0x02,
      0x00,
      0x00,
      0x00,
      0x02,
      0x00,
      0x00,
      0x00,
      0x03,
      0x00,
      0x00,
      0x00, // entryCount=2 strCount=2 strBytes=3
      0x02,
      0x00,
      0x00,
      0x00,
      0x04,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00, // (2,4,0)
      0x05,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x01,
      0x00,
      0x00,
      0x00, // (5,0,1)
      0x00,
      0x00,
      0x00,
      0x00,
      0x02,
      0x00,
      0x00,
      0x00,
      0x03,
      0x00,
      0x00,
      0x00, // offsets 0,2,3
      0x68,
      0x69,
      0x78, // "hix"
    ]);
    expect([...encodeHoverShard(s)]).toEqual([...expected]);
    expect(decodeHoverShard(expected, "a.ts").ok).toBe(true);
  });
});

describe("refusals", () => {
  it("accepts the baseline raw image", () => {
    expect(reason(raw())).toBe("ok");
  });
  it("refuses wrong file", () => expect(reason(raw(), "b.ts")).toBe("wrong-file"));
  it("refuses bad magic", () => {
    const b = raw();
    b[3] = 0x53;
    expect(reason(b)).toBe("bad-magic");
  });
  it("refuses bad version and non-zero reserved byte", () => {
    const a = raw();
    a[4] = 2;
    expect(reason(a)).toBe("bad-version");
    const b = raw();
    b[5] = 1;
    expect(reason(b)).toBe("bad-version");
  });
  it("refuses an empty or non-UTF-8 path", () => {
    expect(reason(raw({ path: new Uint8Array(0) }))).toBe("bad-paths");
    expect(reason(raw({ path: Uint8Array.from([0xff, 0xfe]) }), "ÿ")).toBe("bad-paths");
  });
  it("refuses duplicate and descending entry keys and line 0", () => {
    expect(reason(raw({ entries: [2, 4, 0, 2, 4, 0] }))).toBe("bad-order");
    expect(reason(raw({ entries: [3, 0, 0, 2, 9, 0] }))).toBe("bad-order");
    expect(reason(raw({ entries: [2, 9, 0, 2, 4, 0] }))).toBe("bad-order");
    expect(reason(raw({ entries: [0, 0, 0] }))).toBe("bad-order");
  });
  it("refuses an out-of-range string index", () => {
    expect(reason(raw({ entries: [2, 4, 1] }))).toBe("bad-target");
  });
  it("refuses non-monotone, misanchored and out-of-range offsets", () => {
    const strings = te.encode("abc");
    expect(reason(raw({ entries: [], offsets: [0, 2, 1, 3], strings }))).toBe("bad-range");
    expect(reason(raw({ entries: [], offsets: [1, 3], strings }))).toBe("bad-range");
    expect(reason(raw({ entries: [], offsets: [0, 9], strings }))).toBe("bad-range");
    expect(reason(raw({ entries: [], offsets: [0, 2], strings }))).toBe("bad-range"); // last != strBytes
  });
  it("refuses a non-UTF-8 string", () => {
    expect(reason(raw({ strings: Uint8Array.from([0xc3, 0x28]) }))).toBe("bad-range");
  });
  it("refuses a duplicated string", () => {
    expect(reason(raw({ entries: [], offsets: [0, 1, 2], strings: te.encode("aa") }))).toBe("bad-range");
  });
  it("refuses a string over 512 bytes, accepts exactly 512", () => {
    const big = (n: number): Uint8Array => raw({ offsets: [0, n], strings: new Uint8Array(n).fill(0x61) });
    expect(reason(big(MAX_HOVER_STRING_BYTES))).toBe("ok");
    expect(reason(big(MAX_HOVER_STRING_BYTES + 1))).toBe("bad-range");
    expect(() => encodeHoverShard(build("a.ts", [[1, 0, "a".repeat(MAX_HOVER_STRING_BYTES + 1)]]))).toThrow(RangeError);
  });
  it("refuses a shard over 512 KiB", () => {
    expect(reason(new Uint8Array(MAX_HOVER_SHARD_BYTES + 1))).toBe("too-large");
  });
  it("refuses absurd counts without allocating", () => {
    const b = raw();
    new DataView(b.buffer).setUint32(8 + 4 + 4, 0xffffffff, true);
    expect(reason(b)).toBe("too-large");
  });
  it("refuses trailing bytes", () => {
    const b = raw();
    const longer = new Uint8Array(b.length + 1);
    longer.set(b);
    expect(reason(longer)).toBe("trailing-bytes");
  });
  it("encoder throws on invariant breaches", () => {
    const ok = build("a.ts", [[2, 4, "hi"]]);
    expect(() => encodeHoverShard({ ...ok, path: "" })).toThrow(RangeError);
    expect(() => encodeHoverShard({ ...ok, entries: Uint32Array.from([2, 4, 5]) })).toThrow(RangeError);
    expect(() => encodeHoverShard({ ...ok, entries: Uint32Array.from([2, 4, 0, 2, 4, 0]) })).toThrow(RangeError);
    expect(() => encodeHoverShard({ ...ok, strings: Uint8Array.from([0xff, 0xff]) })).toThrow(RangeError);
  });
});

describe("negative controls", () => {
  const good = encodeHoverShard(
    build("a.ts", [
      [2, 4, "hi"],
      [5, 0, "x"],
    ]),
  );

  it("refuses every proper prefix without throwing", () => {
    for (let n = 0; n < good.length; n++) {
      const r = decodeHoverShard(good.subarray(0, n), "a.ts");
      expect(r.ok, `length ${n}`).toBe(false);
    }
  });

  it("refuses flipping any byte of the header, path and counts", () => {
    const headEnd = 8 + 4 + 12;
    for (let i = 0; i < headEnd; i++) {
      const bad = good.slice();
      bad[i] = (bad[i] as number) ^ 0xff;
      const r = decodeHoverShard(bad, "a.ts");
      expect(r.ok, `byte ${i}`).toBe(false);
    }
  });
});

describe("hoverAt", () => {
  const h = build("a.ts", [
    [2, 4, "const x: number"],
    [5, 0, "function f(): void"],
  ]);

  it("hits anywhere inside the occurrence span, keyed by its start", () => {
    expect(hoverAt(h, def(), 2, 4)).toBe("const x: number");
    expect(hoverAt(h, def(), 2, 6)).toBe("const x: number");
    expect(hoverAt(h, def(), 5, 2)).toBe("function f(): void");
  });

  it("misses outside any occurrence and for occurrences without an entry", () => {
    expect(hoverAt(h, def(), 2, 3)).toBeNull();
    expect(hoverAt(h, def(), 2, 7)).toBeNull(); // end is exclusive
    expect(hoverAt(h, def(), 3, 0)).toBeNull();
    expect(hoverAt(h, def(), 2, 10)).toBeNull(); // occurrence exists, no hover entry
  });

  it("returns null for an empty shard", () => {
    expect(hoverAt(build("a.ts", []), def(), 2, 4)).toBeNull();
  });
});

describe("T9: hostile hover text is inert data", () => {
  it("round-trips markup byte-for-byte as a plain string", () => {
    const evil = "<img onerror=alert(1)>";
    const s = build("a.ts", [[2, 4, evil]]);
    const out = decodeHoverShard(encodeHoverShard(s), "a.ts");
    if (!out.ok) throw new Error(out.reason);
    const text = hoverAt(out.shard, def(), 2, 5);
    expect(text).toBe(evil);
    expect(typeof text).toBe("string");
    expect(text?.length).toBe(evil.length); // no escaping, stripping or interpretation by the codec
  });
});
