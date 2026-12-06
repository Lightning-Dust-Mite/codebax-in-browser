// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { loadFixture, textNodeWith } from "../../tests/github-fixtures";
import { indexedReply, REPLY_SHA, sampleShard } from "../../tests/shard-fixtures";
import { encodeShard } from "../defShard";
import { createChunk } from "./chunk";
import type { CaretResolver } from "./domHit";
import { createShardClient } from "./lookup";
import { type RuntimePort, requestShard } from "./transport";

const HREF = "https://github.com/o/r/blob/main/a.py#L3";

function setup(reply: () => unknown) {
  const d = loadFixture("blob-python.html");
  const node = textNodeWith(d.querySelector("#LC2") as Element, "total");
  const resolver: CaretResolver = { caretAt: () => ({ node, offset: 1 }) };
  const port: RuntimePort & { sendMessage: ReturnType<typeof vi.fn> } = {
    sendMessage: vi.fn(() => Promise.resolve(reply())),
  };
  const client = createShardClient(
    (href, hint) => requestShard(port, href, hint),
    () => ({ sha: REPLY_SHA, path: "a.py" }),
  );
  return { chunk: createChunk({ root: d, resolver, client, getHref: () => HREF }), port, client };
}

describe("chunk with the in-memory shard client", () => {
  it("answers a click from the shard; the second click sends no message", async () => {
    const { chunk, port, client } = setup(() => indexedReply(encodeShard(sampleShard())));
    client.prime(HREF); // the intent
    const first = await chunk.lookupAt(1, 1);
    const second = await chunk.lookupAt(1, 1);
    const target = { path: "b.py", line: 7, start: 4 };
    const identity = { sha: REPLY_SHA, path: "a.py" };
    expect(first).toEqual({ kind: "answer", token: { line: 2, start: 4, end: 9, text: "total" }, target, identity });
    expect(second).toEqual(first);
    expect(port.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("an answer carries the identity of the shard it came from, and a non-answer outcome only when a shard gave it", async () => {
    const { chunk } = setup(() => indexedReply(encodeShard(sampleShard())));
    const out = await chunk.lookupAt(1, 1);
    expect(out).toMatchObject({ kind: "answer", identity: { sha: REPLY_SHA, path: "a.py" } });
    const un = await setup(() => ({ ok: true, status: "unindexed" })).chunk.lookupAt(1, 1);
    expect(un).toEqual({ kind: "unindexed" });
  });

  it("reports external, abstain, unindexed and no-symbol as their own outcomes", async () => {
    const at = (line: number, start: number, end: number, kind: "abstain" | "external") => {
      const flags = kind === "abstain" ? 1 : 2;
      return encodeShard({
        paths: ["a.py"],
        occ: Uint32Array.of(line, start, end),
        targets: new Uint32Array(3),
        flags: Uint8Array.of(flags),
      });
    };
    expect(await setup(() => indexedReply(at(2, 4, 9, "abstain"))).chunk.lookupAt(1, 1)).toMatchObject({
      kind: "abstain",
    });
    expect(await setup(() => indexedReply(at(2, 4, 9, "external"))).chunk.lookupAt(1, 1)).toMatchObject({
      kind: "external",
    });
    expect(await setup(() => ({ ok: true, status: "unindexed" })).chunk.lookupAt(1, 1)).toEqual({ kind: "unindexed" });
    expect(await setup(() => indexedReply(at(9, 0, 3, "abstain"))).chunk.lookupAt(1, 1)).toMatchObject({
      kind: "no-symbol",
    });
  });

  it("a hostile or failed reply is unavailable, never an answer", async () => {
    const replies = [
      () => ({ ok: true, status: "unindexed", extra: 1 }),
      () => "x",
      () => ({ ok: false, reason: "forbidden" }),
    ];
    for (const reply of replies) expect(await setup(reply).chunk.lookupAt(1, 1)).toEqual({ kind: "unavailable" });
  });
});
