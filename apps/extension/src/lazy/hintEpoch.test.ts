import { describe, expect, it, vi } from "vitest";
import { indexedReply, sampleShard } from "../../tests/shard-fixtures";
import { encodeShard } from "../defShard";
import { createShardClient, type LookupRequest } from "./lookup";
import { type HintRoot, type PageHint, readPageHint } from "./pageHint";
import { type RuntimePort, requestShard, type ShardResult } from "./transport";

const SHA1 = "1".repeat(40);
const SHA2 = "2".repeat(40);
const SHA3 = "3".repeat(40);
const A = "https://github.com/o/r/blob/main/a.py";
const B = "https://github.com/o/r/blob/main/b.py";
const req = (href: string): LookupRequest => ({ href, line: 2, start: 4, end: 5 });

/** A page whose embedded data is whatever the test last set; each read goes through the real reader. */
function page() {
  let text: string | null = null;
  const root: HintRoot = { querySelectorAll: () => (text === null ? [] : [{ textContent: text }]) };
  return {
    root,
    show(sha: string, path: string, name = "main") {
      text = JSON.stringify({ payload: { codeViewLayoutRoute: { path, refInfo: { currentOid: sha, name } } } });
    },
  };
}

function wire(p: ReturnType<typeof page>, reply: (sent: unknown) => unknown) {
  const sent: unknown[] = [];
  const port: RuntimePort = {
    sendMessage: vi.fn((m: unknown) => {
      sent.push(m);
      return Promise.resolve(reply(m));
    }),
  };
  const client = createShardClient(
    (href, hint) => requestShard(port, href, hint),
    (href) => readPageHint(p.root, href),
  );
  return { client, sent };
}

describe("hint per route epoch", () => {
  it("soft navigation re-reads the hint for every new request; an earlier hint is never reused", async () => {
    const p = page();
    const { client, sent } = wire(p, () => ({ ok: false, reason: "stale" }));
    p.show(SHA1, "a.py");
    await client.lookup(req(A));
    client.drop(); // soft navigation to b.py: the page now shows another commit
    p.show(SHA2, "b.py");
    await client.lookup(req(B));
    client.drop(); // back to a.py after a push: the same URL, a newer commit
    p.show(SHA3, "a.py");
    await client.lookup(req(A));
    expect(sent).toEqual([
      { kind: "shard", href: A, observed: SHA1 },
      { kind: "shard", href: B, observed: SHA2 },
      { kind: "shard", href: A, observed: SHA3 },
    ]);
  });

  it("clicks on an unchanged route and hint send nothing more and are answered from memory", async () => {
    const p = page();
    p.show(SHA1, "a.py");
    const { client, sent } = wire(p, () => indexedReply(encodeShard(sampleShard()), "a.py", undefined, SHA1));
    for (let i = 0; i < 5; i++)
      expect(await client.lookup(req(A))).toMatchObject({ ok: true, target: { path: "b.py" } });
    expect(sent).toHaveLength(1);
  });

  it("same URL, page now shows another commit: the old shard is not used, the page is asked again with the new observed", async () => {
    const p = page();
    p.show(SHA1, "a.py");
    const { client, sent } = wire(p, (m) => {
      const observed = (m as { observed?: string }).observed;
      return observed === SHA1
        ? indexedReply(encodeShard(sampleShard()), "a.py", undefined, SHA1)
        : { ok: false, reason: "stale" };
    });
    expect(await client.lookup(req(A))).toMatchObject({ ok: true, target: { path: "b.py" } }); // commit 1 answered
    p.show(SHA2, "a.py"); // the branch advanced; a same-URL React navigation re-rendered the file at commit 2
    expect(await client.lookup(req(A))).toEqual({ ok: false, reason: "stale" }); // never commit 1's shard for commit 2
    expect(sent).toEqual([
      { kind: "shard", href: A, observed: SHA1 },
      { kind: "shard", href: A, observed: SHA2 },
    ]);
  });

  it("same URL, the hint disappears or turns inconsistent: the old answer is dropped and nothing is answered", async () => {
    const p = page();
    p.show(SHA1, "a.py");
    const { client, sent } = wire(p, (m) =>
      (m as { observed?: string }).observed === SHA1
        ? indexedReply(encodeShard(sampleShard()), "a.py", undefined, SHA1)
        : { ok: false, reason: "identity-unverifiable" },
    );
    expect(await client.lookup(req(A))).toMatchObject({ ok: true });
    p.show(SHA2, "other.py"); // inconsistent with the URL: no hint
    expect(await client.lookup(req(A))).toEqual({ ok: false, reason: "unavailable" });
    expect(sent).toHaveLength(1); // the second lookup had no hint: nothing was sent
  });

  it("same URL and same sha, only the displayed path changes (branch re-split): the held shard is dropped and the page is asked again", async () => {
    const nested = "https://github.com/o/r/blob/feature/x/src/a.py";
    const p = page();
    p.show(SHA1, "x/src/a.py", "feature"); // branch `feature`, file `x/src/a.py`
    const source = vi
      .fn<(href: string, hint?: PageHint | null) => Promise<ShardResult>>()
      .mockResolvedValueOnce({ status: "indexed", shard: sampleShard(), identity: { sha: SHA1, path: "x/src/a.py" } })
      .mockResolvedValueOnce({ status: "unindexed" });
    const client = createShardClient(source, (href) => readPageHint(p.root, href));
    expect(await client.lookup(req(nested))).toMatchObject({ ok: true, target: { path: "b.py" } });
    p.show(SHA1, "src/a.py", "feature/x"); // the branch was renamed: same URL, same commit, another path split
    expect(await client.lookup(req(nested))).toEqual({ ok: true, status: "unindexed" });
    expect(source).toHaveBeenCalledTimes(2);
    expect(source.mock.calls.map((c) => c[1])).toEqual([
      { sha: SHA1, path: "x/src/a.py" },
      { sha: SHA1, path: "src/a.py" },
    ]);
  });

  it("an in-flight reply for the old (route, hint) is discarded when the hint changes under the same route", async () => {
    const p = page();
    p.show(SHA1, "a.py");
    const resolvers: Array<(r: ShardResult) => void> = [];
    const client = createShardClient(
      () => new Promise<ShardResult>((res) => resolvers.push(res)),
      (href) => readPageHint(p.root, href),
    );
    const early = client.lookup(req(A));
    p.show(SHA2, "a.py");
    const late = client.lookup(req(A));
    resolvers[1]?.({ status: "unindexed" });
    resolvers[0]?.({ status: "indexed", shard: sampleShard(), identity: { sha: SHA1, path: "x/src/a.py" } });
    expect(await late).toEqual({ ok: true, status: "unindexed" });
    expect(await early).toEqual({ ok: false, reason: "unavailable" });
  });

  it("embedded data that has not caught up with the new URL sends nothing and is never answered", async () => {
    const p = page();
    p.show(SHA1, "a.py"); // still the previous page's data
    const { client, sent } = wire(p, () => ({ ok: false, reason: "identity-unverifiable" }));
    expect(await client.lookup(req(B))).toEqual({ ok: false, reason: "unavailable" });
    expect(sent).toEqual([]); // no hint: nothing is sent at all
  });

  it("a stale refusal reaches the caller as stale, not unavailable", async () => {
    const p = page();
    p.show(SHA1, "a.py");
    const { client } = wire(p, () => ({ ok: false, reason: "stale" }));
    expect(await client.lookup(req(A))).toEqual({ ok: false, reason: "stale" });
  });

  it("out of order: a slow reply of an earlier epoch of the SAME route never answers a click of the later epoch", async () => {
    const resolvers: Array<(r: ShardResult) => void> = [];
    const source = vi.fn(() => new Promise<ShardResult>((res) => resolvers.push(res)));
    const client = createShardClient(source, () => null);
    const early = client.lookup(req(A)); // epoch 1: request 1 pending
    client.drop(); // soft navigation away and back
    const late = client.lookup(req(A)); // epoch 2: request 2 pending
    const shard = sampleShard();
    resolvers[1]?.({ status: "unindexed" }); // epoch 2 answers first
    resolvers[0]?.({ status: "indexed", shard, identity: { sha: SHA1, path: "a.py" } }); // epoch 1 answers last, with a definition
    expect(await late).toEqual({ ok: true, status: "unindexed" });
    expect(await early).toEqual({ ok: false, reason: "unavailable" });
    expect(source).toHaveBeenCalledTimes(2);
  });
});
