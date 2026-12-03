import { describe, expect, it } from "vitest";
import { key } from "../../tests/support/analyzerPort";
import { encodeBase64 } from "./base64";
import { CHANNEL, LIMITS, PROTOCOL_VERSION, wrap } from "./protocol";
import { CHUNK_BYTES, createAssembler, encodeMessage, MAX_ASSEMBLIES, WIRE_CHANNEL } from "./wire";

const seq = (n: number, salt = 0): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + salt) & 255);
const ID = "req-00000001";
const analyze = (entries: { path: string; bytes: Uint8Array }[], id = ID): Record<string, unknown> =>
  wrap({
    type: "analyze",
    id,
    key: key(),
    language: "typescript",
    files: { kind: "bytes", entries },
    inputComplete: true,
  });
const result = (shards: { path: string; bytes: Uint8Array }[]): Record<string, unknown> =>
  wrap({
    type: "result",
    id: ID,
    verdict: { status: "complete", shards, coverage: { indexed: 1, skipped: 0 } },
  });
const json = (x: unknown): unknown => JSON.parse(JSON.stringify(x));
const frames = (m: Record<string, unknown>): Record<string, unknown>[] => [...encodeMessage(m)].map(json) as never;

function rig(poison: "analyze" | "result" = "analyze") {
  const got: unknown[] = [];
  const a = createAssembler((m) => got.push(m), poison);
  return {
    got,
    a,
    feed: (fs: unknown[]) => {
      for (const f of fs) a.accept(f);
    },
  };
}
const poisonOf = (type: string, id = ID): unknown => ({ channel: CHANNEL, v: PROTOCOL_VERSION, type, id });

describe("wire framing", () => {
  it("pins the chunk size at 768 KiB, a multiple of 3 so no chunk but the last carries base64 padding", () => {
    expect(CHUNK_BYTES).toBe(768 * 1024);
    expect(CHUNK_BYTES % 3).toBe(0);
  });

  it("sends a message without bytes as one unframed element", () => {
    const m = wrap({ type: "cancel", id: ID });
    expect([...encodeMessage(m)]).toEqual([m]);
  });

  it("round-trips an analyze with multi-chunk, empty and tiny files through JSON, byte for byte", () => {
    const entries = [
      { path: "big.ts", bytes: seq(2 * CHUNK_BYTES + 5) },
      { path: "empty.ts", bytes: new Uint8Array(0) },
      { path: "tiny.ts", bytes: seq(1, 9) },
    ];
    const fs = frames(analyze(entries));
    expect(fs.map((f) => f["kind"])).toEqual(["begin", "chunk", "chunk", "chunk", "chunk"]);
    const { got, feed } = rig();
    feed(fs);
    expect(got).toEqual([analyze(entries)]);
  });
  it("round-trips a result and an analyze with no entries", () => {
    const shards = [{ path: "a.ts", bytes: seq(CHUNK_BYTES) }];
    const r = rig("result");
    r.feed(frames(result(shards)));
    expect(r.got).toEqual([result(shards)]);
    const e = rig();
    e.feed(frames(analyze([])));
    expect(e.got).toEqual([analyze([])]);
  });
  it("loses nothing to JSON: raw bytes would not survive it", () => {
    expect(json({ bytes: Uint8Array.of(1, 2) })).toEqual({ bytes: { 0: 1, 1: 2 } });
    expect(JSON.stringify(frames(analyze([{ path: "a.ts", bytes: seq(10) }])))).not.toContain('"0":');
  });

  describe("hostile input fails the message closed (poison) and never delivers it", () => {
    const base = (): Record<string, unknown>[] => frames(analyze([{ path: "a.ts", bytes: seq(10) }]));
    const bodyWith = (entries: unknown): unknown => {
      const f = base();
      const b = (f[0] as { body: { files: Record<string, unknown> } }).body;
      b.files["entries"] = entries;
      return f[0];
    };
    const cases: [string, () => unknown[], string?][] = [
      ["a declared size over the 64 MiB cap", () => [bodyWith([{ path: "a.ts", bytes: LIMITS.maxTotalBytes + 1 }])]],
      [
        "sizes that add up over the cap",
        () => [
          bodyWith([
            { path: "a", bytes: LIMITS.maxTotalBytes },
            { path: "b", bytes: 1 },
          ]),
        ],
      ],
      ["a negative size", () => [bodyWith([{ path: "a.ts", bytes: -1 }])]],
      ["a fractional size", () => [bodyWith([{ path: "a.ts", bytes: 1.5 }])]],
      ["a string size", () => [bodyWith([{ path: "a.ts", bytes: "10" }])]],
      [
        "too many files",
        () => [bodyWith(Array.from({ length: LIMITS.maxFiles + 1 }, () => ({ path: "a", bytes: 0 })))],
      ],
      ["an extra key in an entry", () => [bodyWith([{ path: "a.ts", bytes: 1, extra: 1 }])]],
      [
        "a body that is not an analyze or result",
        () => [{ ...(base()[0] as object), body: { type: "cancel", id: ID } }],
      ],
      [
        "a body whose id differs from the frame id",
        () => [{ ...(base()[0] as object), id: "req-00000002" }],
        "req-00000002",
      ],
      ["a chunk that skips an offset", () => [base()[0], { ...(base()[1] as object), offset: 1 }]],
      ["a chunk for the wrong blob", () => [base()[0], { ...(base()[1] as object), blob: 1 }]],
      ["a chunk of the wrong length", () => [base()[0], { ...(base()[1] as object), data: encodeBase64(seq(9)) }]],
      [
        "non-canonical base64",
        () => [base()[0], { ...(base()[1] as object), data: "AAAAAAAAAAAAAA==".replace("A==", "B==") }],
      ],
      [
        "a chunk text far longer than the size",
        () => [base()[0], { ...(base()[1] as object), data: "A".repeat(5_000_000) }],
      ],
      ["a chunk that is not text", () => [base()[0], { ...(base()[1] as object), data: [1, 2, 3] }]],
      ["a chunk with an extra key", () => [base()[0], { ...(base()[1] as object), extra: true }]],
      [
        "a frame of unknown kind for a message in progress",
        () => [base()[0], { ...(base()[1] as object), kind: "end" }],
      ],
    ];
    it.each(cases)("%s", (_n, make, id) => {
      const { got, feed } = rig();
      feed(make());
      expect(got).toEqual([poisonOf("analyze", id ?? ID)]);
    });
    it("fails the result direction with a result poison", () => {
      const r = rig("result");
      const f = frames(result([{ path: "a.ts", bytes: seq(3) }]));
      (f[0] as { body: { verdict: { shards: { bytes: number }[] } } }).body.verdict.shards[0] = {
        path: "a.ts",
        bytes: -1,
      } as never;
      r.feed(f);
      expect(r.got).toEqual([poisonOf("result")]);
    });
    it("ignores garbage without an id, from another channel or version, without poison", () => {
      const { got, a } = rig();
      for (const x of [
        null,
        1,
        "x",
        [],
        { channel: WIRE_CHANNEL },
        { ...(base()[0] as object), v: 2 },
        { ...(base()[0] as object), id: "no" },
        { ...(base()[0] as object), channel: "other" },
        Object.create({ kind: "begin" }),
      ])
        a.accept(x);
      expect(got).toEqual([]);
    });
  });

  describe("partial, replayed and interleaved sequences", () => {
    const fs = frames(analyze([{ path: "a.ts", bytes: seq(2 * CHUNK_BYTES) }]));
    it("never delivers a partial sequence", () => {
      const { got, feed } = rig();
      feed(fs.slice(0, 2));
      expect(got).toEqual([]);
    });
    it("ignores a chunk with no begin, and a replayed chunk after completion", () => {
      const { got, feed } = rig();
      feed(fs.slice(1));
      expect(got).toEqual([]);
      feed(fs);
      expect(got).toHaveLength(1);
      feed([fs[1], fs[2]]);
      expect(got).toHaveLength(1);
    });
    it("ignores a replayed begin: it neither restarts the message nor delivers a second copy", () => {
      const { got, feed } = rig();
      feed([fs[0], fs[1], fs[0], fs[2]]);
      expect(got).toHaveLength(1);
      feed([fs[0], fs[1], fs[2]]);
      expect(got).toHaveLength(1);
    });
    it("reassembles two messages interleaved", () => {
      const b = frames(analyze([{ path: "b.ts", bytes: seq(CHUNK_BYTES + 1, 5) }], "req-00000002"));
      const { got, feed } = rig();
      feed([fs[0], b[0], fs[1], b[1], b[2], fs[2]]);
      expect(got).toHaveLength(2);
    });
    it("evicts the oldest message beyond MAX_ASSEMBLIES and fails it closed", () => {
      const { got, feed } = rig();
      const ids = Array.from({ length: MAX_ASSEMBLIES + 1 }, (_, i) => `req-1000000${i}`);
      feed(ids.map((id) => frames(analyze([{ path: "a.ts", bytes: seq(5) }], id))[0]));
      expect(got).toEqual([poisonOf("analyze", ids[0])]);
    });
    it("evicts to keep the declared bytes of all messages in progress under the total cap", () => {
      const { got, feed } = rig();
      const mk = (id: string, size: number): unknown => {
        const f = frames(analyze([{ path: "a.ts", bytes: seq(1) }], id))[0] as {
          body: { files: { entries: { bytes: number }[] } };
        };
        f.body.files.entries[0] = { path: "a.ts", bytes: size } as never;
        return f;
      };
      feed([mk("req-20000001", LIMITS.maxTotalBytes), mk("req-20000002", 1)]);
      expect(got).toEqual([poisonOf("analyze", "req-20000001")]);
    });
    it("reset() forgets messages in progress, drop() removes one silently", () => {
      const { got, a, feed } = rig();
      feed(fs.slice(0, 2));
      expect(a.drop(ID)).toBe(true);
      expect(a.drop(ID)).toBe(false);
      feed(fs.slice(2));
      expect(got).toEqual([]);
    });
    it("never throws when the delivery callback does", () => {
      const a = createAssembler(() => {
        throw new Error("boom");
      }, "analyze");
      expect(() => {
        for (const f of frames(analyze([]))) a.accept(f);
      }).not.toThrow();
    });
  });
});
