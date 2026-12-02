import { describe, expect, it } from "vitest";
import {
  type DefShard,
  decodeShard,
  encodeShard,
  FLAG_ABSTAIN,
  FLAG_EXTERNAL,
  lookup,
  MAX_COLUMN,
  MAX_LINE,
  MAX_PATH_BYTES,
} from "./defShard";

function shard(): DefShard {
  return {
    paths: ["src/a.ts", "src/b.ts"],
    // 3 occurrences: line 2 [4,7) -> b.ts:10:0; line 2 [9,12) external; line 5 [0,3) abstain
    occ: Uint32Array.from([2, 4, 7, 2, 9, 12, 5, 0, 3]),
    targets: Uint32Array.from([1, 10, 0, 0, 0, 0, 0, 0, 0]),
    flags: Uint8Array.from([0, FLAG_EXTERNAL, FLAG_ABSTAIN]),
  };
}

describe("round trip and lookup", () => {
  it("decodes what it encodes", () => {
    const bytes = encodeShard(shard());
    const out = decodeShard(bytes);
    if (!out.ok) throw new Error(out.reason);
    expect(out.shard.paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect([...out.shard.occ]).toEqual([...shard().occ]);
    expect([...out.shard.targets]).toEqual([...shard().targets]);
    expect([...out.shard.flags]).toEqual([...shard().flags]);
  });

  it("answers by covering UTF-16 span: inside, boundaries and gaps", () => {
    const s = shard();
    expect(lookup(s, 2, 4)).toEqual({ kind: "definition", path: "src/b.ts", line: 10, start: 0 });
    expect(lookup(s, 2, 6)).toEqual({ kind: "definition", path: "src/b.ts", line: 10, start: 0 });
    expect(lookup(s, 2, 7)).toBeNull(); // end is exclusive
    expect(lookup(s, 2, 3)).toBeNull();
    expect(lookup(s, 2, 9)).toEqual({ kind: "external" });
    expect(lookup(s, 5, 2)).toEqual({ kind: "abstain" });
    expect(lookup(s, 1, 0)).toBeNull();
    expect(lookup(s, 9, 0)).toBeNull();
    expect(
      lookup({ ...s, occ: new Uint32Array(0), targets: new Uint32Array(0), flags: new Uint8Array(0) }, 1, 0),
    ).toBeNull();
  });

  it("handles an empty shard and a large one with binary search", () => {
    const n = 5000;
    const occ = new Uint32Array(3 * n);
    const targets = new Uint32Array(3 * n);
    for (let i = 0; i < n; i++) {
      occ.set([i + 1, 0, 3], 3 * i);
      targets.set([0, i + 1, 1], 3 * i);
    }
    const big: DefShard = { paths: ["f.py"], occ, targets, flags: new Uint8Array(n) };
    const out = decodeShard(encodeShard(big));
    if (!out.ok) throw new Error(out.reason);
    expect(lookup(out.shard, 4321, 2)).toEqual({ kind: "definition", path: "f.py", line: 4321, start: 1 });
    const empty = decodeShard(
      encodeShard({ paths: ["f.py"], occ: new Uint32Array(0), targets: new Uint32Array(0), flags: new Uint8Array(0) }),
    );
    expect(empty.ok).toBe(true);
  });
});

describe("a corrupt or hostile record is refused, never trusted", () => {
  const good = encodeShard(shard());
  const mutate = (f: (b: Uint8Array) => void): Uint8Array => {
    const c = good.slice();
    f(c);
    return c;
  };
  const reason = (b: Uint8Array) => {
    const r = decodeShard(b);
    return r.ok ? "ok" : r.reason;
  };

  it("rejects bad magic, version, truncation and trailing bytes", () => {
    expect(reason(mutate((b) => (b[0] = 0)))).toBe("bad-magic");
    expect(reason(mutate((b) => (b[4] = 2)))).toBe("bad-version");
    expect(reason(mutate((b) => (b[5] = 1)))).toBe("bad-version");
    expect(reason(good.subarray(0, 10))).toBe("truncated");
    expect(reason(good.subarray(0, good.length - 1))).toBe("truncated");
    expect(reason(new Uint8Array([...good, 0]))).toBe("trailing-bytes");
    expect(reason(new Uint8Array(0))).toBe("truncated");
  });

  it("rejects counts that claim more than the limits or the bytes", () => {
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(8, 0xffffffff, true)))).toBe("too-large");
    expect(reason(mutate((b) => new DataView(b.buffer).setUint16(6, 0, true)))).toBe("too-large");
    expect(reason(mutate((b) => new DataView(b.buffer).setUint16(6, 50, true)))).toBe("bad-paths");
  });

  it("rejects unknown flags, disordered or empty spans, and out-of-range or inconsistent targets", () => {
    const base = 14 + new TextEncoder().encode("src/a.ts\nsrc/b.ts").length;
    expect(reason(mutate((b) => (b[base + 24] = 0x80)))).toBe("bad-flags");
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(base + 8, 4, true)))).toBe("bad-order"); // end == start
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(base + 25, 1, true)))).toBe("bad-order"); // line goes backwards
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(base + 12, 9, true)))).toBe("bad-target"); // path index
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(base + 16, 0, true)))).toBe("bad-target"); // line 0
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(base + 25 + 12, 1, true)))).toBe("bad-target"); // external with a target
  });

  it("rejects overlapping spans and invalid or traversal paths", () => {
    const base = 14 + new TextEncoder().encode("src/a.ts\nsrc/b.ts").length;
    expect(reason(mutate((b) => new DataView(b.buffer).setUint32(base + 25 + 4, 5, true)))).toBe("bad-order"); // starts before previous end
    for (const paths of [["../x"], ["/abs"], ["a\nb"], [""], ["a", "a"]]) {
      expect(() =>
        encodeShard({ paths, occ: new Uint32Array(0), targets: new Uint32Array(0), flags: new Uint8Array(0) }),
      ).toThrow(RangeError);
    }
    expect(() =>
      encodeShard({
        paths: ["x".repeat(MAX_PATH_BYTES + 1)],
        occ: new Uint32Array(0),
        targets: new Uint32Array(0),
        flags: new Uint8Array(0),
      }),
    ).toThrow(RangeError);
  });

  it("refuses to write a shard the reader would refuse", () => {
    const s = shard();
    expect(() => encodeShard({ ...s, flags: new Uint8Array(2) })).toThrow(RangeError);
    expect(() => encodeShard({ ...s, occ: Uint32Array.from([3, 4, 7, 2, 9, 12, 5, 0, 3]) })).toThrow(RangeError);
    expect(() => encodeShard({ ...s, targets: Uint32Array.from([7, 10, 0, 0, 0, 0, 0, 0, 0]) })).toThrow(RangeError);
  });
});

describe("path fidelity and further refusals", () => {
  const empty = (paths: string[]): DefShard => ({
    paths,
    occ: new Uint32Array(0),
    targets: new Uint32Array(0),
    flags: new Uint8Array(0),
  });
  const reason = (b: Uint8Array, expected?: string) => {
    const r = decodeShard(b, expected);
    return r.ok ? "ok" : r.reason;
  };

  it("refuses paths that would not survive a round trip or that are not clean relative paths", () => {
    const bad = ["\uFEFFa.ts", "\uD800.ts", "e\u0301.ts", "./a", "a//b", "a/", "a\\b", ".", "C:\\x", "a\u0000b"];
    for (const p of bad) expect(() => encodeShard(empty([p])), JSON.stringify(p)).toThrow(RangeError);
    expect(() => encodeShard(empty(["é.ts"]))).not.toThrow(); // NFC form is fine
  });

  it("checks the file the shard describes when the caller knows it", () => {
    const bytes = encodeShard(shard());
    expect(reason(bytes, "src/a.ts")).toBe("ok");
    expect(reason(bytes, "src/b.ts")).toBe("wrong-file");
  });

  it("rejects both abstain and external set, out-of-range lines and columns, and an abstain with a target", () => {
    const base = 14 + new TextEncoder().encode("src/a.ts\nsrc/b.ts").length;
    const good = encodeShard(shard());
    const m = (f: (v: DataView, b: Uint8Array) => void) => {
      const c = good.slice();
      f(new DataView(c.buffer), c);
      return reason(c);
    };
    expect(m((_v, b) => (b[base + 24] = FLAG_ABSTAIN | FLAG_EXTERNAL))).toBe("bad-flags");
    expect(m((v) => v.setUint32(base, MAX_LINE + 1, true))).toBe("bad-range");
    expect(m((v) => v.setUint32(base + 8, MAX_COLUMN + 1, true))).toBe("bad-range");
    expect(m((v) => v.setUint32(base + 16, MAX_LINE + 1, true))).toBe("bad-range");
    expect(m((v) => v.setUint32(base + 25 * 2 + 16, 1, true))).toBe("bad-target"); // abstain with a target line
  });

  it("rejects invalid UTF-8, a trailing newline, duplicate paths, and counts over the limits", () => {
    const good = encodeShard(shard());
    const withTable = (table: number[], pathCount: number) => {
      const head = good.slice(0, 14);
      const dv = new DataView(head.buffer);
      dv.setUint16(6, pathCount, true);
      dv.setUint32(8, 0, true);
      dv.setUint16(12, table.length, true);
      return Uint8Array.from([...head, ...table]);
    };
    const bytes = (s: string) => [...new TextEncoder().encode(s)];
    expect(reason(withTable([0xff, 0xfe], 1))).toBe("bad-paths");
    expect(reason(withTable(bytes("a.ts\n"), 2))).toBe("bad-paths");
    expect(reason(withTable(bytes("a.ts\na.ts"), 2))).toBe("bad-paths");
    expect(reason(withTable(bytes("a.ts"), 1))).toBe("ok");
    const big = good.slice(0, 14);
    new DataView(big.buffer).setUint32(8, 2_000_001, true);
    expect(reason(big)).toBe("too-large");
  });

  it("decodes from a view with a non-zero byte offset and accepts adjacent spans", () => {
    const s: DefShard = {
      paths: ["a.ts"],
      occ: Uint32Array.from([1, 0, 3, 1, 3, 5]),
      targets: Uint32Array.from([0, 1, 0, 0, 2, 0]),
      flags: new Uint8Array(2),
    };
    const bytes = encodeShard(s);
    const padded = new Uint8Array(bytes.length + 7);
    padded.set(bytes, 7);
    const out = decodeShard(padded.subarray(7));
    if (!out.ok) throw new Error(out.reason);
    expect(lookup(out.shard, 1, 3)).toEqual({ kind: "definition", path: "a.ts", line: 2, start: 0 });
    expect(lookup(out.shard, 1, 2)).toEqual({ kind: "definition", path: "a.ts", line: 1, start: 0 });
  });

  it("survives random byte mutations: only ok or a refusal, never a throw", () => {
    const good = encodeShard(shard());
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 3000; i++) {
      const c = good.slice();
      for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) c[Math.floor(rnd() * c.length)] = Math.floor(rnd() * 256);
      const cut = rnd() < 0.2 ? c.subarray(0, Math.floor(rnd() * c.length)) : c;
      expect(() => decodeShard(cut)).not.toThrow();
    }
  });
});
