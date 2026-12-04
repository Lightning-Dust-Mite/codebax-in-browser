import { describe, expect, it, vi } from "vitest";
import { indexedReply, sampleShard } from "../../tests/shard-fixtures";
import { encodeShard } from "../defShard";
import { createShardClient, type LookupRequest } from "./lookup";
import { type HintRoot, readPageHint } from "./pageHint";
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
    show(sha: string, path: string) {
      text = JSON.stringify({ payload: { path, refInfo: { currentOid: sha, name: "main" } } });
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
  const client = createShardClient((href) => requestShard(port, href, readPageHint(p.root, href)));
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

  it("clicks on the same route do not re-read the page or send again", async () => {
    const p = page();
    p.show(SHA1, "a.py");
    const { client, sent } = wire(p, () => indexedReply(encodeShard(sampleShard()), "a.py", undefined, SHA1));
    for (let i = 0; i < 5; i++) await client.lookup(req(A));
    p.show(SHA2, "a.py"); // the DOM changed under the same route: the held answer is not silently swapped
    await client.lookup(req(A));
    expect(sent).toHaveLength(1);
  });

  it("embedded data that has not caught up with the new URL sends no observed and is never answered", async () => {
    const p = page();
    p.show(SHA1, "a.py"); // still the previous page's data
    const { client, sent } = wire(p, () => ({ ok: false, reason: "identity-unverifiable" }));
    expect(await client.lookup(req(B))).toEqual({ ok: false, reason: "unavailable" });
    expect(sent).toEqual([{ kind: "shard", href: B }]);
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
    const client = createShardClient(source);
    const early = client.lookup(req(A)); // epoch 1: request 1 pending
    client.drop(); // soft navigation away and back
    const late = client.lookup(req(A)); // epoch 2: request 2 pending
    const shard = sampleShard();
    resolvers[1]?.({ status: "unindexed" }); // epoch 2 answers first
    resolvers[0]?.({ status: "indexed", shard }); // epoch 1 answers last, with a definition
    expect(await late).toEqual({ ok: true, status: "unindexed" });
    expect(await early).toEqual({ ok: false, reason: "unavailable" });
    expect(source).toHaveBeenCalledTimes(2);
  });
});
