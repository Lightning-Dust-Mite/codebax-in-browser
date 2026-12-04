// Binary framing of a result verdict that carries `refs` (CBXR) next to `shards`: both arrays travel as one blob sequence and are split
// again by the shard count, so refs bytes survive a JSON hop and a malformed begin body fails the request closed.
import { describe, expect, it } from "vitest";
import { CHANNEL, LIMITS, PROTOCOL_VERSION, parseOffscreenToSw, wrap } from "./protocol";
import { CHUNK_BYTES, createAssembler, encodeMessage, WIRE_CHANNEL } from "./wire";

const seq = (n: number, salt = 0): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + salt) & 255);
const ID = "req-00000001";
type Entry = { path: string; bytes: Uint8Array };
const result = (
  shards: Entry[],
  refs?: Entry[],
  status: "complete" | "partial" = "complete",
): Record<string, unknown> =>
  wrap({
    type: "result",
    id: ID,
    verdict:
      status === "complete"
        ? { status, shards, ...(refs === undefined ? {} : { refs }), coverage: { indexed: 1, skipped: 0 } }
        : {
            status,
            reasons: ["files-skipped"],
            shards,
            ...(refs === undefined ? {} : { refs }),
            coverage: { indexed: 1, skipped: 1 },
          },
  } as never);
const json = (x: unknown): unknown => JSON.parse(JSON.stringify(x));
const frames = (m: Record<string, unknown>): Record<string, unknown>[] => [...encodeMessage(m)].map(json) as never;
const deliver = (fs: unknown[]): unknown[] => {
  const got: unknown[] = [];
  const a = createAssembler((m) => got.push(m), "result");
  for (const f of fs) a.accept(f);
  return got;
};
const poison = { channel: CHANNEL, v: PROTOCOL_VERSION, type: "result", id: ID };

describe("wire framing of verdict refs", () => {
  const shards = [
    { path: "a.py", bytes: seq(CHUNK_BYTES + 4) },
    { path: "b.py", bytes: seq(5, 1) },
  ];
  const refs = [
    { path: "a.py", bytes: seq(2 * CHUNK_BYTES + 1, 2) },
    { path: "empty.py", bytes: new Uint8Array(0) },
  ];

  it("round-trips complete shards and refs byte for byte through JSON", () => {
    const m = result(shards, refs);
    const fs = frames(m);
    expect(fs[0]?.["kind"]).toBe("begin");
    expect(fs.filter((f) => f["kind"] === "chunk")).toHaveLength(2 + 1 + 3); // shards 2+1, refs 3 (the empty one has none)
    expect(deliver(fs)).toEqual([m]);
    const parsed = parseOffscreenToSw(deliver(fs)[0]);
    expect(parsed.ok).toBe(true);
  });

  it("keeps an empty refs array present, and an absent refs absent", () => {
    const withEmpty = result(shards, []);
    expect(deliver(frames(withEmpty))).toEqual([withEmpty]);
    const without = deliver(frames(result(shards)))[0] as { verdict: Record<string, unknown> };
    expect(Object.hasOwn(without.verdict, "refs")).toBe(false);
  });

  it("leaves the begin body of a verdict without refs exactly as it was", () => {
    const fs = frames(result(shards));
    expect((fs[0] as { body: { verdict: Record<string, unknown> } }).body.verdict).toEqual({
      status: "complete",
      shards: [
        { path: "a.py", bytes: CHUNK_BYTES + 4 },
        { path: "b.py", bytes: 5 },
      ],
      coverage: { indexed: 1, skipped: 0 },
    });
  });

  it("returns shards and refs, in that order, each in its own array", () => {
    const got = deliver(frames(result(shards, refs))) as { verdict: { shards: Entry[]; refs: Entry[] } }[];
    expect(got[0]?.verdict.shards.map((e) => e.path)).toEqual(["a.py", "b.py"]);
    expect(got[0]?.verdict.refs.map((e) => e.path)).toEqual(["a.py", "empty.py"]);
  });

  describe("fails closed", () => {
    const base = (): Record<string, unknown>[] =>
      frames(result([{ path: "a.py", bytes: seq(3) }], [{ path: "a.py", bytes: seq(3, 4) }]));
    const withVerdict = (patch: Record<string, unknown>): unknown[] => {
      const f = base();
      const body = (f[0] as { body: { verdict: Record<string, unknown> } }).body;
      body.verdict = { ...body.verdict, ...patch };
      return f;
    };
    it.each([
      ["refs that is not an array", () => withVerdict({ refs: "x" })],
      ["a negative ref size", () => withVerdict({ refs: [{ path: "a.py", bytes: -1 }] })],
      ["a ref entry with an extra key", () => withVerdict({ refs: [{ path: "a.py", bytes: 3, extra: 1 }] })],
      ["a ref chunk of the wrong length", () => [base()[0], base()[1], { ...(base()[2] as object), data: "AA==" }]],
      [
        "more refs than LIMITS.maxFiles",
        () => withVerdict({ refs: Array.from({ length: LIMITS.maxFiles + 1 }, () => ({ path: "a", bytes: 0 })) }),
      ],
    ])("%s", (_n, make) => {
      expect(deliver(make() as unknown[])).toEqual([poison]);
    });

    it("poisons a begin whose declared shards plus refs exceed the total budget, before any buffer exists", () => {
      const f = base();
      const body = (f[0] as { body: { verdict: Record<string, unknown> } }).body;
      body.verdict = {
        ...body.verdict,
        shards: [{ path: "a.py", bytes: LIMITS.maxTotalBytes - 5 }],
        refs: [{ path: "a.py", bytes: 6 }],
      };
      expect(deliver([f[0]])).toEqual([poison]);
    });

    it("never delivers a sequence missing its last (refs) chunk", () => {
      expect(deliver(base().slice(0, 2))).toEqual([]);
    });
  });

  it("uses the wire channel and protocol version on every frame", () => {
    for (const f of frames(result(shards, refs)))
      expect([f["channel"], f["v"]]).toEqual([WIRE_CHANNEL, PROTOCOL_VERSION]);
  });
});
