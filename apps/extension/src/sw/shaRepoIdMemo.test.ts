import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, encodeShard } from "../defShard";
import type { ApiResult, GithubApi, Head } from "../refResolver";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { openShardStore } from "../store/shardStore";
import { createCallBudget } from "./callBudget";
import { createRefMemo, REF_MEMO_WINDOW_MS } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery, type ShardQueryDeps } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";

// CIB-143: the repository id of a SHA route may be remembered for one window; nothing else about a SHA route may be. Every refusal outcome must
// equal the outcome without the memo (wrong-commit navigation is release-blocking).

const SHA_A = "a".repeat(40);
const ID = "ext-id";
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000 };
const sender = (url: string) => ({ id: ID, url, frameId: 0, tab: { id: 1 } });
const shaUrl = (path: string, sha = SHA_A, repo = "o/r") => `https://github.com/${repo}/blob/${sha}/${path}`;
const ask = (href: string, observed = SHA_A) => ({ kind: "shard", href, observed });

type World = {
  id: ApiResult<number>;
  heads: Head[];
  tags: Head[];
  headsComplete: boolean;
  commit: boolean;
  /** Per-repository id answers (key `owner/repo`, lowercase); a repository not listed gets `id`. */
  ids?: Record<string, number>;
  headsFail?: ApiResult<never> | undefined;
};
let factory: IDBFactory;
let world: World;

function fakeApi(): GithubApi & { calls: string[]; pins: number[]; pinned: string[] } {
  const self = {
    calls: [] as string[],
    pins: [] as number[],
    pinned: [] as string[],
    repoId: async (o: string, r: string) => {
      self.calls.push("repoId");
      const own = world.ids?.[`${o}/${r}`.toLowerCase()];
      return own === undefined ? world.id : { ok: true as const, value: own };
    },
    isCommit: async () => {
      self.calls.push("isCommit");
      return { ok: true as const, value: world.commit };
    },
    matchingHeads: async (_o: string, _r: string, prefix: string) => {
      self.calls.push("heads");
      if (world.headsFail !== undefined) return world.headsFail;
      return {
        ok: true as const,
        value: { heads: world.heads.filter((h) => h.name.startsWith(prefix)), complete: world.headsComplete },
      };
    },
    matchingTags: async (_o: string, _r: string, prefix: string) => {
      self.calls.push("tags");
      return {
        ok: true as const,
        value: { heads: world.tags.filter((h) => h.name.startsWith(prefix)), complete: true },
      };
    },
    pin: (o: string, r: string, id: number) => {
      self.pins.push(id);
      self.pinned.push(`${o}/${r}`);
    },
  };
  return self;
}

function mk(now: () => number): ShardQueryDeps & { api: ReturnType<typeof fakeApi> } {
  const api = fakeApi();
  return {
    api,
    createApi: () => api,
    openStore: () => openShardStore({ factory }),
    runtimeId: ID,
    bound: createRouteBound({ now }),
    refMemo: createRefMemo({ now }),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
  };
}

function keyOf(repoId: number): SnapshotKey {
  return {
    host: "github.com",
    repoId,
    sha: SHA_A,
    configFingerprint: "fp-1",
    analyzer: { ...TS_ANALYZER },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}
function shardFor(path: string): Uint8Array {
  const shard: DefShard = {
    paths: [path],
    occ: new Uint32Array([1, 0, 1]),
    targets: new Uint32Array([0, 1, 0]),
    flags: new Uint8Array(1),
  };
  return encodeShard(shard);
}
async function seed(repoId: number, paths: string[]): Promise<void> {
  const s = await openShardStore({ factory });
  await s.putSnapshot(keyOf(repoId), new Map(paths.map((p) => [p, shardFor(p)])));
  s.close();
}

beforeEach(() => {
  factory = new IDBFactory();
  world = { id: { ok: true, value: 42 }, heads: [], tags: [], headsComplete: true, commit: true };
});

describe("SHA-route repository-id memo", () => {
  it("skips only the id read for a second SHA route of the same repository: 3 calls, pinned to the remembered id", async () => {
    await seed(42, ["a/x.ts", "b/x.ts"]);
    const t = 1_000_000;
    const d = mk(() => t);
    expect(await handleShardQuery(d, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")))).toMatchObject({
      status: "indexed",
    });
    expect(d.api.calls).toEqual(["repoId", "heads", "tags", "isCommit"]);
    d.api.calls.length = 0;
    expect(await handleShardQuery(d, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")))).toMatchObject({
      status: "indexed",
    });
    expect(d.api.calls).toEqual(["heads", "tags", "isCommit"]); // heads, tags and the commit check are still read fresh
    expect(d.api.pins).toEqual([42]);
  });

  it("expires exactly at the window, aged from the read start", async () => {
    await seed(42, ["a/x.ts", "b/x.ts", "c/x.ts"]);
    let t = 1_000_000;
    const d = mk(() => t);
    await handleShardQuery(d, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")));
    d.api.calls.length = 0;
    t += REF_MEMO_WINDOW_MS - 1;
    await handleShardQuery(d, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
    expect(d.api.calls).toEqual(["heads", "tags", "isCommit"]);
    d.api.calls.length = 0;
    t += 1;
    await handleShardQuery(d, ask(shaUrl("c/x.ts")), sender(shaUrl("c/x.ts")));
    expect(d.api.calls).toEqual(["repoId", "heads", "tags", "isCommit"]);
  });

  it("rename or transfer inside the window: the old id is used until the window ends, then the new id (accepted residual, same class as the branch facts)", async () => {
    await seed(42, ["a/x.ts"]);
    await seed(99, ["b/x.ts", "c/x.ts"]); // same commit indexed under the id the name resolves to after the transfer
    let t = 1_000_000;
    const d = mk(() => t);
    await handleShardQuery(d, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")));
    world.id = { ok: true, value: 99 }; // the name now belongs to another repository id
    t += 10_000;
    // Inside the window the old id keys the store lookup: the answer comes only from a snapshot of THAT id, never a mix.
    expect(await handleShardQuery(d, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")))).toEqual({
      ok: true,
      status: "unindexed",
    });
    expect(d.api.pins.at(-1)).toBe(42);
    t += REF_MEMO_WINDOW_MS;
    expect(await handleShardQuery(d, ask(shaUrl("c/x.ts")), sender(shaUrl("c/x.ts")))).toMatchObject({
      status: "indexed",
    });
  });

  it("keys the memo by owner/repo lowercased: O/R and o/r share one entry", async () => {
    const t = 1_000_000;
    const d = mk(() => t);
    const first = shaUrl("a/x.ts", SHA_A, "O/R");
    await handleShardQuery(d, ask(first), sender(first));
    d.api.calls.length = 0;
    const second = shaUrl("b/x.ts", SHA_A, "o/r");
    await handleShardQuery(d, ask(second), sender(second));
    expect(d.api.calls).toEqual(["heads", "tags", "isCommit"]); // 3 calls, not 4
  });

  it("never lends one repository's id to another repository of the same owner", async () => {
    await seed(42, ["a/x.ts"]);
    await seed(77, ["b/x.ts"]);
    world.ids = { "o/r": 42, "o/r2": 77 };
    const t = 1_000_000;
    const d = mk(() => t);
    const mine = shaUrl("a/x.ts", SHA_A, "o/r");
    expect(await handleShardQuery(d, ask(mine), sender(mine))).toMatchObject({ status: "indexed" });
    d.api.calls.length = 0;
    const other = shaUrl("b/x.ts", SHA_A, "o/r2");
    const reply = await handleShardQuery(d, ask(other), sender(other));
    expect(d.api.calls).toEqual(["repoId", "heads", "tags", "isCommit"]); // its own id read, the full uncached path
    expect(d.api.pinned).not.toContain("o/r2"); // never pinned to a remembered id
    expect(reply).toMatchObject({ status: "indexed" }); // answered from o/r2's own id 77, not o/r's 42
    // and the reverse owner: same repo name under another owner
    world.ids = { "o/r": 42, "p/r": 78 };
    d.api.calls.length = 0;
    const third = shaUrl("c/x.ts", SHA_A, "p/r");
    await handleShardQuery(d, ask(third), sender(third));
    expect(d.api.calls[0]).toBe("repoId");
  });

  it("a budget refusal and a rate-limit answer give the same reply with a memo hit as without", async () => {
    await seed(42, ["a/x.ts", "b/x.ts"]);
    const t = 1_000_000;
    const warm = mk(() => t);
    await handleShardQuery(warm, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")));
    // rate-limited heads answer
    world.headsFail = { ok: false, reason: "rate-limited" };
    const hit = await handleShardQuery(warm, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
    const miss = await handleShardQuery(
      mk(() => t),
      ask(shaUrl("b/x.ts")),
      sender(shaUrl("b/x.ts")),
    );
    expect(hit).toEqual(miss);
    expect(hit).toEqual({ ok: false, reason: "rate-limited" });
    // no budget at all: refused with no call, memo or not
    world.headsFail = undefined;
    const zero = { maxCallsPerTab: 0, maxCallsPerWindow: 0, maxCallsPerHour: 0 };
    const warm2 = { ...mk(() => t), budget: createCallBudget(zero) };
    warm2.refMemo.beginRepoId({ owner: "o", repo: "r", refAndPath: "", sha: SHA_A }).save(42); // a memo hit is available
    const refusedHit = await handleShardQuery(warm2, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
    const cold2 = { ...mk(() => t), budget: createCallBudget(zero) };
    const refusedMiss = await handleShardQuery(cold2, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
    expect(refusedHit).toEqual(refusedMiss);
    expect(refusedHit).toEqual({ ok: false, reason: "too-many-requests" });
  });

  it("never remembers a failed id read", async () => {
    const t = 1_000_000;
    const d = mk(() => t);
    world.id = { ok: false, reason: "not-found" };
    await handleShardQuery(d, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")));
    world.id = { ok: true, value: 42 };
    d.api.calls.length = 0;
    await handleShardQuery(d, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
    expect(d.api.calls[0]).toBe("repoId");
  });

  it("does not touch branch routes: a branch request after a SHA request still reads id and tags", async () => {
    const t = 1_000_000;
    const d = mk(() => t);
    world.heads = [{ name: "main", sha: SHA_A }];
    await handleShardQuery(d, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")));
    d.api.calls.length = 0;
    const href = "https://github.com/o/r/blob/main/a/x.ts";
    await handleShardQuery(d, ask(href), sender(href));
    expect(d.api.calls).toEqual(["repoId", "heads", "tags"]);
  });

  // (Paths differ in their FIRST segment: routeBound keys a SHA route by it, so same-directory files would be answered by the route memo.)
  // Same outcome with and without the memo for every way a SHA route can be refused or mis-claimed.
  const scenarios: [string, (w: World) => void, string][] = [
    ["a branch named like the SHA", (w) => (w.heads = [{ name: SHA_A, sha: "b".repeat(40) }]), "branch-named"],
    ["a tag named like the SHA (ambiguous)", (w) => (w.tags = [{ name: SHA_A, sha: SHA_A }]), "tag-named"],
    [
      "a tag under a SHA-named directory (the in-window tag gap)",
      (w) => (w.tags = [{ name: `${SHA_A}/b`, sha: SHA_A }]),
      "tag-dir",
    ],
    ["a commit that does not exist", (w) => (w.commit = false), "no-commit"],
    ["an incomplete branch list", (w) => (w.headsComplete = false), "incomplete"],
  ];
  for (const [name, mutate] of scenarios) {
    it(`refuses ${name} exactly as without the memo`, async () => {
      await seed(42, ["a/x.ts", "b/x.ts"]);
      const t = 1_000_000;
      const warm = mk(() => t);
      await handleShardQuery(warm, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts"))); // remembers the id
      mutate(world);
      const withMemo = await handleShardQuery(warm, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
      const cold = mk(() => t);
      const without = await handleShardQuery(cold, ask(shaUrl("b/x.ts")), sender(shaUrl("b/x.ts")));
      expect(withMemo).toEqual(without);
      expect(withMemo).not.toMatchObject({ status: "indexed" });
    });
  }

  it("a hint that differs from the URL's SHA is stale with no call at all, memo or not", async () => {
    const t = 1_000_000;
    const d = mk(() => t);
    await handleShardQuery(d, ask(shaUrl("a/x.ts")), sender(shaUrl("a/x.ts")));
    d.api.calls.length = 0;
    expect(await handleShardQuery(d, ask(shaUrl("b/x.ts"), "c".repeat(40)), sender(shaUrl("b/x.ts")))).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(d.api.calls).toEqual([]);
  });
});
