import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, encodeShard } from "../defShard";
import { decodeShardData, MAX_SHARD_BYTES, parseShardReply, type ShardReply } from "../messages";
import type { ApiResult, GithubApi, Head } from "../refResolver";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { DEFAULT_DB_NAME, openShardStore, type ShardStore } from "../store/shardStore";
import { createCacheStats } from "./cacheStats";
import { createCallBudget } from "./callBudget";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery, type ShardQueryDeps } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ID = "ext-id";
/** Budgets far above anything a test spends unless it asks for a tight one. */
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000 };
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: {} });
/** A request carrying the hint; by default the hint is commit A, which `main` points at in `MAIN`. */
const msg = (href = PAGE, observed = SHA_A) => ({ kind: "shard", href, observed });
const noHint = (href = PAGE) => ({ kind: "shard", href });

function keyOf(over: Partial<SnapshotKey> = {}): SnapshotKey {
  return {
    host: "github.com",
    repoId: 42,
    sha: SHA_A,
    configFingerprint: "fp-1",
    analyzer: { ...TS_ANALYZER },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    ...over,
  };
}

/** A valid shard for `path` with `n` occurrences (25 bytes each). */
function shardFor(path: string, n = 1): Uint8Array {
  const occ = new Uint32Array(3 * n);
  const targets = new Uint32Array(3 * n);
  for (let i = 0; i < n; i++) {
    occ.set([i + 1, 0, 1], 3 * i);
    targets.set([0, 1, 0], 3 * i);
  }
  const shard: DefShard = { paths: [path], occ, targets, flags: new Uint8Array(n) };
  return encodeShard(shard);
}

type Page = { heads: Head[]; complete: boolean };
type Fake = {
  heads?: Head[];
  commit?: boolean;
  repoId?: ApiResult<number>;
  throws?: boolean;
  headsResult?: ApiResult<Page> | undefined;
};
function api(f: Fake = {}): GithubApi & { calls: number; pins: number[] } {
  const self = {
    calls: 0,
    pins: [] as number[],
    hit<T>(v: T): T {
      self.calls++;
      if (f.throws === true) throw new Error("boom");
      return v;
    },
    repoId: async () => self.hit(f.repoId ?? { ok: true as const, value: 42 }),
    isCommit: async () => self.hit({ ok: true as const, value: f.commit === true }),
    matchingHeads: async (_o: string, _r: string, prefix: string) =>
      self.hit(
        f.headsResult ?? {
          ok: true as const,
          value: { heads: (f.heads ?? []).filter((h) => h.name.startsWith(prefix)), complete: true },
        },
      ),
    matchingTags: async () => self.hit({ ok: true as const, value: { heads: [], complete: true } }),
    pin: (_o: string, _r: string, id: number) => {
      self.pins.push(id);
    },
  };
  return self;
}

const MAIN: Fake = { heads: [{ name: "main", sha: SHA_A }] };

let factory: IDBFactory;
let opened: ShardStore[];
let closes: number;

async function seed(key: SnapshotKey, shards: Record<string, Uint8Array>): Promise<void> {
  const s = await openShardStore({ factory });
  expect((await s.putSnapshot(key, new Map(Object.entries(shards)))).ok).toBe(true);
  s.close();
}

function deps(f: Fake = MAIN, over: Partial<ShardQueryDeps> = {}): ShardQueryDeps & { api: ReturnType<typeof api> } {
  const a = api(f);
  return {
    api: a,
    createApi: () => a,
    openStore: async () => {
      const s = await openShardStore({ factory });
      opened.push(s);
      const close = s.close.bind(s);
      s.close = () => {
        closes++;
        close();
      };
      return s;
    },
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    ...over,
  };
}

beforeEach(() => {
  factory = new IDBFactory();
  opened = [];
  closes = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("handleShardQuery: answers", () => {
  it("returns exactly the shard bytes for the page's file from the resolved commit's complete snapshot", async () => {
    const mine = shardFor("src/x.ts", 3);
    await seed(keyOf(), { "src/x.ts": mine, "src/y.ts": shardFor("src/y.ts", 2) });
    const reply = await handleShardQuery(deps(), msg(), sender());
    const parsed = parseShardReply(reply);
    if (parsed === null || !parsed.ok || parsed.status !== "indexed") throw new Error(JSON.stringify(reply));
    expect(parsed.sha).toBe(SHA_A); // the commit the worker answered for is echoed
    expect(parsed.path).toBe("src/x.ts");
    expect(parsed.size).toBe(mine.byteLength);
    expect(Array.from(decodeShardData(parsed) ?? [])).toEqual(Array.from(mine));
  });

  it("serves a commit-SHA URL and an indexed JavaScript file under the same analyzer", async () => {
    await seed(keyOf(), { "lib/a.js": shardFor("lib/a.js") });
    const d = deps({ commit: true, heads: [] });
    const href = `https://github.com/o/r/blob/${SHA_A}/lib/a.js`;
    const reply = await handleShardQuery(d, msg(href, SHA_A), sender(href));
    expect(reply).toMatchObject({ ok: true, status: "indexed", sha: SHA_A, path: "lib/a.js" });
    expect(d.api.calls).toBe(4); // repoId, heads, tags, isCommit
  });

  it("opens and closes the store once per request and keeps nothing between requests", async () => {
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    let t = 0;
    const d = deps(MAIN, { bound: createRouteBound({ now: () => t }), refMemo: createRefMemo({ now: () => t }) });
    await handleShardQuery(d, msg(), sender());
    expect(d.api.calls).toBe(3); // cold: repoId, heads, tags
    expect([opened.length, closes]).toEqual([1, 1]);
    t += 61_000; // past the facts memo, so the second request reads everything again
    await handleShardQuery(d, msg(), sender());
    expect(d.api.calls).toBe(6);
    expect([opened.length, closes]).toEqual([2, 2]);
  });
});

describe("handleShardQuery: unindexed (negative controls)", () => {
  it("is unindexed with an empty store", async () => {
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });

  it("does not answer from another commit", async () => {
    await seed(keyOf({ sha: SHA_B }), { "src/x.ts": shardFor("src/x.ts") });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });

  it("does not answer from another repository id", async () => {
    await seed(keyOf({ repoId: 43 }), { "src/x.ts": shardFor("src/x.ts") });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });

  it("does not answer from another analyzer key or schema version", async () => {
    await seed(keyOf({ analyzer: { id: "codebax-ts", version: "0.0.1" } }), { "src/x.ts": shardFor("src/x.ts") });
    const other = { "src/x.ts": shardFor("src/x.ts") };
    await seed(keyOf({ analyzer: { ...PY_ANALYZER }, configFingerprint: "fp-2" }), other);
    await seed(keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1, configFingerprint: "fp-3" }), other);
    await seed(keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION - 1, configFingerprint: "fp-4" }), other); // pre-refs snapshot
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });

  it("does not answer from a snapshot that lacks this file, nor use another file's shard", async () => {
    await seed(keyOf(), { "src/y.ts": shardFor("src/y.ts") });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });

  it("does not answer from a snapshot whose manifest is not complete", async () => {
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = factory.open(DEFAULT_DB_NAME);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction("manifests", "readwrite");
      const all = tx.objectStore("manifests").getAll();
      all.onsuccess = () => {
        for (const m of all.result as { state: string }[]) tx.objectStore("manifests").put({ ...m, state: "writing" });
      };
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });

  it("refuses to guess between two complete snapshots of one commit with different fingerprints", async () => {
    await seed(keyOf({ configFingerprint: "fp-1" }), { "src/x.ts": shardFor("src/x.ts") });
    await seed(keyOf({ configFingerprint: "fp-2" }), { "src/x.ts": shardFor("src/x.ts", 2) });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
  });
});

describe("handleShardQuery: refusals", () => {
  it("refuses a wrong sender before touching the API or the store", async () => {
    const d = deps();
    const open = vi.spyOn(d, "openStore");
    const bad = [
      { ...sender(), id: "other" },
      { ...sender(), frameId: 2 },
      { ...sender(), tab: undefined },
      sender("https://github.com/o/r/blob/main/src/other.ts"),
      sender("https://evil.example/o/r/blob/main/src/x.ts"),
    ];
    for (const s of bad) expect(await handleShardQuery(d, msg(), s)).toEqual({ ok: false, reason: "forbidden" });
    const noId = await handleShardQuery({ ...d, runtimeId: "" }, msg(), sender());
    expect(noId).toEqual({ ok: false, reason: "forbidden" });
    expect(d.api.calls).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it("refuses a malformed request as bad-href before touching the API or the store", async () => {
    const d = deps();
    const open = vi.spyOn(d, "openStore");
    for (const m of [
      null,
      "x",
      { kind: "shard" },
      { kind: "shard", href: 3 },
      { kind: "shard", href: PAGE, sha: SHA_B },
      { kind: "shard", href: PAGE, observed: SHA_A, sha: SHA_B },
      { kind: "shard", href: PAGE, observed: SHA_A.toUpperCase() },
      { kind: "shard", href: PAGE, observed: SHA_A.slice(1) },
      { kind: "shard", href: PAGE, observed: "" },
      { kind: "shard", href: PAGE, observed: 5 },
      { kind: "shard", href: PAGE, observed: null },
      { kind: "shard", href: "https://evil.example/o/r/blob/main/a.ts" },
      { kind: "shard", href: "https://github.com/o/r/tree/main" },
      { kind: "defShard", href: PAGE },
      { kind: "defShard", href: PAGE, observed: SHA_A },
    ]) {
      expect(await handleShardQuery(d, m, sender())).toEqual({ ok: false, reason: "bad-href" });
    }
    expect(d.api.calls).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it("refuses a Python file while the switch is off, and a non-source file, without opening the store", async () => {
    const d = deps();
    const open = vi.spyOn(d, "openStore");
    const py = "https://github.com/o/r/blob/main/a.py";
    expect(await handleShardQuery(d, msg(py), sender(py))).toEqual({ ok: false, reason: "unsupported-language" });
    const md = "https://github.com/o/r/blob/main/README.md";
    expect(await handleShardQuery(d, msg(md), sender(md))).toEqual({ ok: false, reason: "unsupported-language" });
    expect(open).not.toHaveBeenCalled();
  });

  it("serves Python from the Python analyzer key only when the switch is on", async () => {
    await seed(keyOf({ analyzer: { ...PY_ANALYZER } }), { "a.py": shardFor("a.py") });
    const py = "https://github.com/o/r/blob/main/a.py";
    const on = await handleShardQuery(deps(MAIN, { pythonEnabled: true }), msg(py), sender(py));
    expect(on).toMatchObject({ ok: true, status: "indexed", path: "a.py" });
  });

  it("refuses a shard above the size cap as too-large and never sends it", async () => {
    const big = shardFor("src/x.ts", Math.ceil(MAX_SHARD_BYTES / 25) + 10);
    expect(big.byteLength).toBeGreaterThan(MAX_SHARD_BYTES);
    await seed(keyOf(), { "src/x.ts": big });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: false, reason: "too-large" });
  });

  it("refuses a corrupt stored shard, and one stored under another file's name, as unavailable", async () => {
    await seed(keyOf(), { "src/x.ts": new Uint8Array([1, 2, 3]) });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: false, reason: "unavailable" });
    factory = new IDBFactory();
    await seed(keyOf(), { "src/x.ts": shardFor("src/y.ts") });
    expect(await handleShardQuery(deps(), msg(), sender())).toEqual({ ok: false, reason: "unavailable" });
  });

  it("maps rate limiting and other API failures to typed reasons without a URL", async () => {
    const limited = await handleShardQuery(deps({ repoId: { ok: false, reason: "rate-limited" } }), msg(), sender());
    expect(limited).toEqual({ ok: false, reason: "rate-limited" });
    for (const f of [
      { repoId: { ok: false, reason: "not-found" } },
      { repoId: { ok: false, reason: "error" } },
      { throws: true },
      { heads: [] },
    ] as Fake[]) {
      expect(await handleShardQuery(deps(f), msg(), sender())).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("never rejects and never leaks a URL or path when the store cannot be opened", async () => {
    const reply = await handleShardQuery(
      deps(MAIN, {
        openStore: async () => {
          throw new Error("https://github.com/o/r secret");
        },
      }),
      msg(),
      sender(),
    );
    expect(reply).toEqual({ ok: false, reason: "unavailable" });
  });

  it("does no network or analysis work beyond the commit resolution, and its module cannot import any", async () => {
    // The deps type has no load or analyze, so the type system is the primary guarantee. This test checks what is observable:
    // the API is called exactly the resolution-path count (repoId, heads, tags; plus isCommit for a SHA URL) whether or not a
    // snapshot exists, nothing else touches the network, and the module's imports exclude the loader, analyzer and offscreen code.
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const hit = deps();
      expect(await handleShardQuery(hit, msg(), sender())).toMatchObject({ status: "indexed" });
      expect(hit.api.calls).toBe(3);
      const miss = deps();
      const z = "https://github.com/o/r/blob/main/src/z.ts";
      expect(await handleShardQuery(miss, msg(z), sender(z))).toEqual({ ok: true, status: "unindexed" });
      expect(miss.api.calls).toBe(3);
      const bySha = deps({ commit: true, heads: [] });
      const s = `https://github.com/o/r/blob/${SHA_B}/src/x.ts`;
      expect(await handleShardQuery(bySha, msg(s, SHA_B), sender(s))).toEqual({ ok: true, status: "unindexed" });
      expect(bySha.api.calls).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    const source = readFileSync(new URL("./shardQuery.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] as string);
    const forbidden = /snapshotLoader|fetcher|swAnalysis|analyzer\/(client|swWiring)|offscreen|indexer/;
    expect(imports.filter((i) => forbidden.test(i))).toEqual([]);
  });
});

describe("handleShardQuery: href forms", () => {
  beforeEach(async () => {
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
  });
  const indexedAt = (href: string, sentFrom = href) => handleShardQuery(deps(), msg(href), sender(sentFrom));

  it("hits for a renamed repository: the key uses the API repository id, not the href names", async () => {
    const renamed = "https://github.com/newowner/newname/blob/main/src/x.ts";
    expect(await indexedAt(renamed)).toMatchObject({ ok: true, status: "indexed", path: "src/x.ts" });
  });

  it("misses for a case-variant path: paths are compared exactly", async () => {
    const upper = "https://github.com/o/r/blob/main/src/X.ts";
    expect(await indexedAt(upper)).toEqual({ ok: true, status: "unindexed" });
  });

  it("decodes a percent-encoded path once, so it names the same file", async () => {
    const encoded = await indexedAt("https://github.com/o/r/blob/main/src/%78.ts");
    expect(encoded).toMatchObject({ status: "indexed", path: "src/x.ts" });
  });

  it("rejects an encoded separator as bad-href", async () => {
    expect(await indexedAt("https://github.com/o/r/blob/main/src%2Fx.ts")).toEqual({ ok: false, reason: "bad-href" });
  });

  it("ignores a fragment, accepts a query the sender page shares, refuses one it does not", async () => {
    expect(await indexedAt(`${PAGE}#L10`, PAGE)).toMatchObject({ status: "indexed", path: "src/x.ts" });
    expect(await indexedAt(`${PAGE}?plain=1`)).toMatchObject({ status: "indexed", path: "src/x.ts" });
    expect(await indexedAt(`${PAGE}?plain=1`, PAGE)).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("handleShardQuery: per-route request bound", () => {
  const clock = () => {
    let t = 5_000_000;
    return {
      now: () => t,
      advance: (ms: number) => {
        t += ms;
      },
    };
  };
  const shaHref = `https://github.com/o/r/blob/${SHA_B}/src/x.ts`;

  it("repeated requests for one branch route read the tip every time: 3 calls cold, then exactly 1 each", async () => {
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    const c = clock();
    const d = deps(MAIN, { bound: createRouteBound({ now: c.now }), refMemo: createRefMemo({ now: c.now }) });
    await handleShardQuery(d, msg(), sender());
    expect(d.api.calls).toBe(3);
    for (let i = 1; i <= 5; i++) {
      expect(await handleShardQuery(d, msg(), sender())).toMatchObject({ ok: true, status: "indexed" });
      expect(d.api.calls).toBe(3 + i);
    }
  });

  it("an unindexed SHA route repeated within the window costs one resolution (4 calls)", async () => {
    const c = clock();
    const d = deps({ commit: true, heads: [] }, { bound: createRouteBound({ now: c.now }) });
    for (let i = 0; i < 5; i++)
      expect(await handleShardQuery(d, msg(shaHref, SHA_B), sender(shaHref))).toEqual({
        ok: true,
        status: "unindexed",
      });
    expect(d.api.calls).toBe(4);
  });

  it("an unindexed branch route is not remembered: 3 calls cold, 1 per repeat", async () => {
    const c = clock();
    const d = deps(MAIN, { bound: createRouteBound({ now: c.now }), refMemo: createRefMemo({ now: c.now }) });
    for (let i = 0; i < 3; i++)
      expect(await handleShardQuery(d, msg(), sender())).toEqual({ ok: true, status: "unindexed" });
    expect(d.api.calls).toBe(5);
  });

  it("different files of one branch share the remembered id and tags: the second file costs 1 call", async () => {
    const c = clock();
    const d = deps(MAIN, { bound: createRouteBound({ now: c.now }), refMemo: createRefMemo({ now: c.now }) });
    await handleShardQuery(d, msg(), sender());
    expect(d.api.calls).toBe(3);
    expect(d.api.pins).toEqual([]); // cold: the id came from the API, nothing to pin
    const other = "https://github.com/o/r/blob/main/src/y.ts";
    await handleShardQuery(d, msg(other), sender(other));
    expect(d.api.calls).toBe(4);
    expect(d.api.pins).toEqual([42]); // warm: the remembered id was pinned, so the tip read went to /repositories/42
  });

  it("concurrent identical SHA requests share one resolution", async () => {
    const d = deps({ commit: true, heads: [] }, { bound: createRouteBound({ now: clock().now }) });
    const replies = await Promise.all(
      [1, 2, 3, 4].map(() => handleShardQuery(d, msg(shaHref, SHA_B), sender(shaHref))),
    );
    expect(replies.every((r) => r.ok)).toBe(true);
    expect(d.api.calls).toBe(4);
  });

  it("resolves a SHA route again after the window has passed", async () => {
    const c = clock();
    const d = deps({ commit: true, heads: [] }, { bound: createRouteBound({ now: c.now, windowMs: 1000 }) });
    await handleShardQuery(d, msg(shaHref, SHA_B), sender(shaHref));
    expect(d.api.calls).toBe(4);
    c.advance(1001);
    await handleShardQuery(d, msg(shaHref, SHA_B), sender(shaHref));
    expect(d.api.calls).toBe(7); // the route is resolved again; the repository id (its own 60 s memo, CIB-143) is still remembered
  });

  it("answers too-many-requests past the per-tab call budget, spending no API call, and an exact fit is allowed", async () => {
    const c = clock();
    const d = deps(MAIN, { budget: createCallBudget({ ...GENEROUS, now: c.now, maxCallsPerTab: 3 }) });
    expect(await handleShardQuery(d, msg(), sender())).toEqual({ ok: true, status: "unindexed" }); // cold: exactly 3 calls fit
    expect(d.api.calls).toBe(3);
    const other = "https://github.com/o/r/blob/main/src/y.ts";
    const reply = await handleShardQuery(d, msg(other), sender(other)); // warm: one more call would be the 4th
    expect(reply).toEqual({ ok: false, reason: "too-many-requests" });
    expect(parseShardReply(reply)).toEqual(reply);
    expect(d.api.calls).toBe(3);
    c.advance(60_000); // the window has passed: the tab may spend again
    expect(await handleShardQuery(d, msg(other), sender(other))).toEqual({ ok: true, status: "unindexed" });
    expect(d.api.calls).toBe(4); // the facts memo is still warm: one call
  });

  it("after the API answers rate-limited, other routes fail fast with rate-limited and spend nothing", async () => {
    const c = clock();
    const d = deps(
      { ...MAIN, repoId: { ok: false, reason: "rate-limited" } },
      { bound: createRouteBound({ now: c.now }) },
    );
    expect(await handleShardQuery(d, msg(), sender())).toEqual({ ok: false, reason: "rate-limited" });
    expect(d.api.calls).toBe(1);
    const other = "https://github.com/o/r/blob/dev/src/y.ts";
    expect(await handleShardQuery(d, msg(other), sender(other))).toEqual({ ok: false, reason: "rate-limited" });
    expect(d.api.calls).toBe(1);
  });

  it("a refused sender or malformed request neither spends budget nor populates the memo", async () => {
    const d = deps(MAIN, { budget: createCallBudget({ ...GENEROUS, maxCallsPerTab: 3 }) });
    for (let i = 0; i < 5; i++) {
      expect(await handleShardQuery(d, msg(), { ...sender(), id: "evil" })).toEqual({ ok: false, reason: "forbidden" });
      expect(await handleShardQuery(d, msg(), { ...sender(), frameId: 1 })).toEqual({ ok: false, reason: "forbidden" });
      expect(await handleShardQuery(d, { kind: "shard" }, sender())).toEqual({ ok: false, reason: "bad-href" });
      expect(await handleShardQuery(d, noHint(), sender())).toEqual({ ok: false, reason: "identity-unverifiable" });
    }
    expect(d.api.calls).toBe(0);
    expect(await handleShardQuery(d, msg(), sender())).toEqual({ ok: true, status: "unindexed" });
    expect(d.api.calls).toBe(3);
  });
});

describe("handleShardQuery: the observed SHA must equal the fresh tip", () => {
  const SHA_C = "c".repeat(40);
  const SHA_D = "d".repeat(40);
  const FILE = "src/x.ts";
  const bytes = (n: number, path = FILE) => Array.from(shardFor(path, n));
  const tab = (url: string, id: number) => ({ ...sender(url), tab: { id } });

  function bytesOf(reply: ShardReply): number[] {
    const parsed = parseShardReply(reply);
    if (parsed === null || !parsed.ok || parsed.status !== "indexed") throw new Error(JSON.stringify(reply));
    return Array.from(decodeShardData(parsed) ?? []);
  }

  /** One worker lifetime: a fake clock shared by the bound and the facts memo, a mutable branch list, a call-counting API. */
  function rig(heads: Head[] = [{ name: "main", sha: SHA_A }]) {
    let t = 7_000_000;
    const f: Fake = { heads };
    const d = deps(f, {
      bound: createRouteBound({ now: () => t }),
      refMemo: createRefMemo({ now: () => t }),
      budget: createCallBudget({ ...GENEROUS, now: () => t }),
    });
    return {
      f,
      d,
      advance: (ms: number) => {
        t += ms;
      },
      ask: (observed: string, href = PAGE, from = sender(href)) => handleShardQuery(d, msg(href, observed), from),
    };
  }

  beforeEach(async () => {
    await seed(keyOf({ sha: SHA_A }), { [FILE]: shardFor(FILE, 1) });
    await seed(keyOf({ sha: SHA_B }), { [FILE]: shardFor(FILE, 2) });
  });

  it("refuses a request without the hint as identity-unverifiable for every route type, before any API call or store open", async () => {
    const d = deps({ heads: [{ name: "main", sha: SHA_A }], commit: true });
    const open = vi.spyOn(d, "openStore");
    const sha = `https://github.com/o/r/blob/${SHA_B}/src/x.ts`;
    for (const href of [PAGE, sha, "https://github.com/o/r/blob/main/a.py"]) {
      expect(await handleShardQuery(d, noHint(href), sender(href))).toEqual({
        ok: false,
        reason: "identity-unverifiable",
      });
    }
    expect(d.api.calls).toBe(0);
    expect(open).not.toHaveBeenCalled();
    // the sender check still comes first
    expect(await handleShardQuery(d, noHint(), { ...sender(), id: "evil" })).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(d.api.calls).toBe(0);
  });

  it("a SHA URL answers only when the hint is the URL's own SHA; any other hint is stale with no API call", async () => {
    const href = `https://github.com/o/r/blob/${SHA_B}/src/x.ts`;
    const d = deps({ commit: true, heads: [] });
    // the store holds a shard for the hinted commit A and for the URL's commit B: neither may be served for a mismatching hint
    for (const hint of [SHA_A, SHA_C, SHA_B.replace(/b/g, "c")])
      expect(await handleShardQuery(d, msg(href, hint), sender(href))).toEqual({ ok: false, reason: "stale" });
    expect(d.api.calls).toBe(0);
    expect(bytesOf(await handleShardQuery(d, msg(href, SHA_B), sender(href)))).toEqual(bytes(2)); // control
    expect(d.api.calls).toBe(4);
  });

  it("a branch update inside the former 10 s memo: the new hint gets the new commit with one more call, the old hint is stale", async () => {
    const r = rig();
    expect(bytesOf(await r.ask(SHA_A))).toEqual(bytes(1));
    expect(r.d.api.calls).toBe(3);
    r.f.heads = [{ name: "main", sha: SHA_B }]; // a push
    r.advance(1);
    expect(bytesOf(await r.ask(SHA_B))).toEqual(bytes(2));
    expect(r.d.api.calls).toBe(4);
    expect(await r.ask(SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(r.d.api.calls).toBe(5);
  });

  it("a force push to an unrelated commit: the old hint is stale and the old commit's shard is never served", async () => {
    const r = rig();
    expect(bytesOf(await r.ask(SHA_A))).toEqual(bytes(1));
    r.f.heads = [{ name: "main", sha: SHA_C }]; // history rewritten; C is not indexed
    r.advance(1);
    expect(await r.ask(SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(await r.ask(SHA_C)).toEqual({ ok: true, status: "unindexed" });
    expect(r.d.api.calls).toBe(5);
  });

  it("a page loaded an hour ago shows A while the tip is B: stale, and B is never served for it", async () => {
    const r = rig([{ name: "main", sha: SHA_B }]);
    r.advance(3_600_000);
    expect(await r.ask(SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(r.d.api.calls).toBe(3);
  });

  it("a forged hint matching a stale cache is refused: A resolved, a push to B, then the hint A again", async () => {
    const r = rig();
    expect(bytesOf(await r.ask(SHA_A))).toEqual(bytes(1));
    r.f.heads = [{ name: "main", sha: SHA_B }];
    r.advance(1);
    expect(await r.ask(SHA_A)).toEqual({ ok: false, reason: "stale" });
    expect(r.d.api.calls).toBe(4); // a fresh tip read, not a memo
    // a random but well-formed hint, and the indexed commit of ANOTHER repository, are refused too
    await seed(keyOf({ repoId: 99, sha: SHA_D }), { [FILE]: shardFor(FILE, 5) });
    for (const forged of ["1234567890abcdef1234567890abcdef12345678", SHA_D])
      expect(await r.ask(forged)).toEqual({ ok: false, reason: "stale" });
    expect(r.d.api.calls).toBe(6);
  });

  it("SPA navigation in one tab: each route's reply is bound to its own hint and tip, and back again", async () => {
    await seed(keyOf({ sha: SHA_C }), { [FILE]: shardFor(FILE, 3) });
    const r = rig([
      { name: "main", sha: SHA_A },
      { name: "dev", sha: SHA_C },
    ]);
    const dev = "https://github.com/o/r/blob/dev/src/x.ts";
    expect(bytesOf(await r.ask(SHA_A, PAGE, tab(PAGE, 5)))).toEqual(bytes(1));
    expect(bytesOf(await r.ask(SHA_C, dev, tab(dev, 5)))).toEqual(bytes(3));
    expect(await r.ask(SHA_C, PAGE, tab(PAGE, 5))).toEqual({ ok: false, reason: "stale" }); // dev's hint on main's page
    expect(bytesOf(await r.ask(SHA_A, PAGE, tab(PAGE, 5)))).toEqual(bytes(1));
    expect(r.d.api.calls).toBe(3 + 3 + 1 + 1);
  });

  it("concurrent cold tabs share ONE tip read (it began after all of them arrived); a tab arriving after a push gets the new commit", async () => {
    const r = rig();
    const replies = await Promise.all([1, 2, 3].map((id) => r.ask(SHA_A, PAGE, tab(PAGE, id))));
    for (const reply of replies) expect(bytesOf(reply)).toEqual(bytes(1));
    expect(r.d.api.calls).toBe(3); // CIB-24: ONE repository id, ONE tag list and ONE tip read, all issued after the three tabs arrived
    r.f.heads = [{ name: "main", sha: SHA_B }];
    r.advance(1);
    expect(await r.ask(SHA_A, PAGE, tab(PAGE, 1))).toEqual({ ok: false, reason: "stale" });
    expect(bytesOf(await r.ask(SHA_B, PAGE, tab(PAGE, 4)))).toEqual(bytes(2));
    expect(r.d.api.calls).toBe(5); // each later tab is warm (remembered id and tags) and reads only a fresh tip
  });

  it("out of order: a slow read for hint A and a later read for hint B each answer only for their own hint", async () => {
    const f: Fake = { heads: [{ name: "main", sha: SHA_A }] };
    const base = api(f);
    let release: () => void = () => undefined;
    const hold = new Promise<void>((res) => {
      release = res;
    });
    let signal: () => void = () => undefined;
    const started = new Promise<void>((res) => {
      signal = res;
    });
    let first = true;
    const slow: GithubApi = {
      ...base,
      matchingHeads: async (...a: Parameters<GithubApi["matchingHeads"]>) => {
        const read = await base.matchingHeads(...a); // the tip as of NOW
        if (first) {
          first = false;
          signal();
          await hold; // the network is slow after the tip was read
        }
        return read;
      },
    };
    const d = deps(f, { createApi: () => slow });
    const one = handleShardQuery(d, msg(PAGE, SHA_A), sender());
    await started;
    f.heads = [{ name: "main", sha: SHA_B }]; // a push while the first read is in flight
    const two = handleShardQuery(d, msg(PAGE, SHA_B), sender()); // arrived after the slow read was issued: it must not take that read
    release();
    expect(bytesOf(await one)).toEqual(bytes(1)); // answered for its own read of tip A and hint A, not for B
    expect(bytesOf(await two)).toEqual(bytes(2)); // answered from the follow-up read of tip B
    expect(base.calls).toBe(6);
  });

  /** An API whose branch-list reads are held: each captures the branch list when ISSUED and settles only when the test releases it. */
  function heldTips(f: Fake) {
    const base = api(f);
    const held: (() => void)[] = [];
    const wrapped: GithubApi = {
      ...base,
      matchingHeads: (...a: Parameters<GithubApi["matchingHeads"]>) => {
        const read = base.matchingHeads(...a); // the branch list is read HERE, at issue
        return new Promise<ApiResult<Page>>((res) => {
          held.push(() => res(read));
        });
      },
    };
    return { api: wrapped, reads: () => held.length, release: (i: number) => held[i]?.() };
  }
  const flush = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };

  it("a request that arrives after a tip read was issued never takes that read: old hint stale, new hint answered, 2 reads", async () => {
    const f: Fake = { heads: [{ name: "main", sha: SHA_A }] };
    const tips = heldTips(f);
    const d = deps(f, { createApi: () => tips.api });
    const one = handleShardQuery(d, msg(PAGE, SHA_A), sender());
    await flush();
    expect(tips.reads()).toBe(1); // issued at tip A
    f.heads = [{ name: "main", sha: SHA_B }]; // a push after that read was issued
    const old = handleShardQuery(d, msg(PAGE, SHA_A), sender()); // a page that predates the push
    const fresh = handleShardQuery(d, msg(PAGE, SHA_B), sender());
    await flush();
    expect(tips.reads()).toBe(1); // neither joined the read, and the follow-up waits for it
    tips.release(0);
    expect(bytesOf(await one)).toEqual(bytes(1)); // arrived before the push, read before it
    await flush();
    expect(tips.reads()).toBe(2);
    tips.release(1);
    expect(await old).toEqual({ ok: false, reason: "stale" }); // a join of the first read would have answered A
    expect(bytesOf(await fresh)).toEqual(bytes(2));
    expect(tips.reads()).toBe(2);
  });

  it("five tabs arriving after a tip read was issued cost one follow-up read and are all answered for the new tip", async () => {
    const f: Fake = { heads: [{ name: "main", sha: SHA_A }] };
    const tips = heldTips(f);
    const d = deps(f, { createApi: () => tips.api });
    const one = handleShardQuery(d, msg(PAGE, SHA_A), tab(PAGE, 1));
    await flush();
    f.heads = [{ name: "main", sha: SHA_B }];
    const many = [2, 3, 4, 5, 6].map((id) => handleShardQuery(d, msg(PAGE, SHA_B), tab(PAGE, id)));
    await flush();
    tips.release(0);
    expect(bytesOf(await one)).toEqual(bytes(1));
    await flush();
    tips.release(1);
    for (const reply of await Promise.all(many)) expect(bytesOf(reply)).toEqual(bytes(2));
    expect(tips.reads()).toBe(2);
  });

  it("an API refusal after a warm answer is a typed refusal, never an answer from the cached hint, and the cool-down spends nothing", async () => {
    const r = rig();
    expect(bytesOf(await r.ask(SHA_A))).toEqual(bytes(1));
    r.f.headsResult = { ok: false, reason: "rate-limited" };
    r.advance(1);
    expect(await r.ask(SHA_A)).toEqual({ ok: false, reason: "rate-limited" });
    expect(r.d.api.calls).toBe(4);
    expect(await r.ask(SHA_A)).toEqual({ ok: false, reason: "rate-limited" }); // cool-down: no call
    expect(r.d.api.calls).toBe(4);
    r.f.headsResult = undefined;
    r.advance(5 * 60_000 + 1);
    expect(bytesOf(await r.ask(SHA_A))).toEqual(bytes(1)); // facts memo expired: cold again
    expect(r.d.api.calls).toBe(7);
  });

  it("a longer branch created at another tip refuses the old hint; a deleted branch is never answered", async () => {
    await seed(keyOf({ sha: SHA_C }), { "x/src/x.ts": shardFor("x/src/x.ts", 3) });
    const href = "https://github.com/o/r/blob/feature/x/src/x.ts";
    const r = rig([{ name: "feature", sha: SHA_C }]);
    const reply = await r.ask(SHA_C, href);
    expect(reply).toMatchObject({ status: "indexed", sha: SHA_C, path: "x/src/x.ts" });
    r.f.heads = [
      { name: "feature", sha: SHA_C },
      { name: "feature/x", sha: SHA_B },
    ];
    r.advance(1);
    expect(await r.ask(SHA_C, href)).toEqual({ ok: false, reason: "stale" });
    expect(r.d.api.calls).toBe(4);
    r.f.heads = [];
    r.advance(1);
    expect(await r.ask(SHA_C, href)).toEqual({ ok: false, reason: "unavailable" });
    expect(r.d.api.calls).toBe(5);
  });

  it("a rename at the same tip changes the split the reply reports; only the path comparison on the page can catch it", async () => {
    await seed(keyOf({ sha: SHA_C }), { "x/src/x.ts": shardFor("x/src/x.ts", 3), [FILE]: shardFor(FILE, 4) });
    const href = "https://github.com/o/r/blob/feature/x/src/x.ts";
    const r = rig([{ name: "feature", sha: SHA_C }]);
    expect(await r.ask(SHA_C, href)).toMatchObject({ status: "indexed", sha: SHA_C, path: "x/src/x.ts" });
    r.f.heads = [
      { name: "feature", sha: SHA_C },
      { name: "feature/x", sha: SHA_C },
    ];
    r.advance(1);
    expect(await r.ask(SHA_C, href)).toMatchObject({ status: "indexed", sha: SHA_C, path: FILE });
    expect(r.d.api.calls).toBe(4);
  });
});

describe("handleShardQuery: cache diagnostics counters (CIB-230)", () => {
  const counts = (st: ReturnType<typeof createCacheStats>) => {
    const { hits, misses } = st.snapshot();
    return { hits, misses };
  };

  it("counts an indexed answer as a hit and an empty store as a miss", async () => {
    const stats = createCacheStats();
    await handleShardQuery(deps(MAIN, { stats }), msg(), sender());
    expect(counts(stats)).toEqual({ hits: 0, misses: 1 });
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    await handleShardQuery(deps(MAIN, { stats }), msg(), sender());
    expect(counts(stats)).toEqual({ hits: 1, misses: 1 });
  });

  it("a snapshot of another analyzer version or schema is a miss, never a hit (incompatible key)", async () => {
    const stats = createCacheStats();
    const other = { "src/x.ts": shardFor("src/x.ts") };
    await seed(keyOf({ analyzer: { id: "codebax-ts", version: "0.0.1" } }), other);
    await seed(keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1, configFingerprint: "fp-3" }), other);
    expect(await handleShardQuery(deps(MAIN, { stats }), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
    expect(counts(stats)).toEqual({ hits: 0, misses: 1 });
  });

  it("a configuration change that leaves two complete snapshots of the commit is ambiguous, so a miss", async () => {
    const stats = createCacheStats();
    await seed(keyOf({ configFingerprint: "fp-1" }), { "src/x.ts": shardFor("src/x.ts") });
    await seed(keyOf({ configFingerprint: "fp-2" }), { "src/x.ts": shardFor("src/x.ts") });
    expect(await handleShardQuery(deps(MAIN, { stats }), msg(), sender())).toEqual({ ok: true, status: "unindexed" });
    expect(counts(stats)).toEqual({ hits: 0, misses: 1 });
  });

  it("a snapshot that lacks this file is a miss", async () => {
    const stats = createCacheStats();
    await seed(keyOf(), { "src/y.ts": shardFor("src/y.ts") });
    await handleShardQuery(deps(MAIN, { stats }), msg(), sender());
    expect(counts(stats)).toEqual({ hits: 0, misses: 1 });
  });

  it("a refused request (no hint, forged sender, stale) consulted nothing and is not counted", async () => {
    const stats = createCacheStats();
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    await handleShardQuery(deps(MAIN, { stats }), noHint(), sender());
    await handleShardQuery(deps(MAIN, { stats }), msg(), { ...sender(), id: "other" });
    await handleShardQuery(deps(MAIN, { stats }), msg(PAGE, SHA_B), sender());
    expect(counts(stats)).toEqual({ hits: 0, misses: 0 });
  });
});
