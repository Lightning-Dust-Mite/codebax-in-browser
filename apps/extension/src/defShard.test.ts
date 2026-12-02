import { describe, expect, it } from "vitest";
import {
  type DefShard,
  decodeShard,
  encodeShard,
  FLAG_ABSTAIN,
  FLAG_EXTERNAL,
  lookup,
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
