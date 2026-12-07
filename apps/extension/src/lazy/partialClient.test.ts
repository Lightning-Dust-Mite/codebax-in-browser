import { describe, expect, it, vi } from "vitest";
import { type DefShard, encodeShard, FLAG_ABSTAIN, FLAG_EXTERNAL } from "../defShard";
import { toBase64 } from "../sw/shardQuery";
import { createShardClient } from "./lookup";
import { requestShard, type ShardResult } from "./transport";

// A `partial` reply (a Tier A hit from a tagged partial index): the client applies the same identity and decode checks as `indexed`, then
// carries `partial` through lookup and chunk. An abstain, a miss or an external from a partial shard is `incomplete`, never absence.
const SHA = "a".repeat(40);
const PATH = "src/a.ts";
const HREF = `https://github.com/o/r/blob/${SHA}/${PATH}`;
const HINT = { sha: SHA, path: PATH };

function shard(flag = 0, own = PATH): Uint8Array {
  const s: DefShard = {
    paths: [own, "src/b.ts"],
    occ: Uint32Array.from([3, 4, 7]),
    targets: Uint32Array.from(flag === 0 ? [1, 7, 2] : [0, 0, 0]),
    flags: Uint8Array.from([flag]),
  };
  return encodeShard(s);
}
const reply = (bytes: Uint8Array, over: Record<string, unknown> = {}) => ({
  ok: true,
  status: "partial",
  sha: SHA,
  path: PATH,
  size: bytes.byteLength,
  data: toBase64(bytes),
  ...over,
});
const port = (r: unknown) => ({ sendMessage: async () => r });

describe("requestShard with a `partial` reply", () => {
  it("returns the decoded shard and the frozen replied identity", async () => {
    const r = await requestShard(port(reply(shard())), HREF, HINT);
    expect(r).toMatchObject({ status: "partial", identity: { sha: SHA, path: PATH } });
    if (r.status !== "partial") throw new Error("expected partial");
    expect(Object.isFrozen(r.identity)).toBe(true);
    expect(r.shard.paths).toEqual([PATH, "src/b.ts"]);
  });

  it.each([
    ["another commit", (b: Uint8Array) => reply(b, { sha: "f".repeat(40) })],
    ["another path", (b: Uint8Array) => reply(b, { path: "src/b.ts" })],
    ["a path that only ends the same", (b: Uint8Array) => reply(b, { path: `x/${PATH}` })],
    ["a wrong size", (b: Uint8Array) => reply(b, { size: b.byteLength + 1 })],
    ["data that is not base64", (b: Uint8Array) => reply(b, { data: "!!!!" })],
    ["an extra key", (b: Uint8Array) => reply(b, { serving: 1 })],
  ])("%s is unavailable", async (_n, make) => {
    expect(await requestShard(port(make(shard())), HREF, HINT)).toEqual({ status: "unavailable" });
  });

  it("a shard of another file, or bytes that do not decode, are unavailable", async () => {
    expect(await requestShard(port(reply(shard(0, "src/else.ts"))), HREF, HINT)).toEqual({ status: "unavailable" });
    const junk = new Uint8Array([1, 2, 3]);
    expect(await requestShard(port(reply(junk)), HREF, HINT)).toEqual({ status: "unavailable" });
  });
});

describe("the shard client over a partial shard", () => {
  const held = async (bytes: Uint8Array) => {
    const r = await requestShard(port(reply(bytes)), HREF, HINT);
    const source = vi.fn(async (): Promise<ShardResult> => r);
    return createShardClient(source, () => HINT);
  };
  const ask = (c: Awaited<ReturnType<typeof held>>, col: number) =>
    c.lookup({ href: HREF, line: 3, start: col, end: col + 3 });

  it("a definition is `{target, identity, partial: true}`", async () => {
    expect(await ask(await held(shard()), 4)).toEqual({
      ok: true,
      target: { path: "src/b.ts", line: 7, start: 2 },
      identity: { sha: SHA, path: PATH },
      partial: true,
    });
  });

  it.each([
    ["no occurrence under the token", 40, 0],
    ["an abstaining occurrence", 4, FLAG_ABSTAIN],
    ["an external occurrence", 4, FLAG_EXTERNAL],
  ])("%s is `incomplete` with the identity, never a definitive absence", async (_n, col, flag) => {
    expect(await ask(await held(shard(flag)), col)).toEqual({
      ok: true,
      status: "incomplete",
      identity: { sha: SHA, path: PATH },
    });
  });
});
