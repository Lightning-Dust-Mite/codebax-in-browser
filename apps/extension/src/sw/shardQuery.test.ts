import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, encodeShard, VERSION } from "../defShard";
import { decodeShardData, MAX_SHARD_BYTES, parseShardReply } from "../messages";
import type { ApiResult, GithubApi, Head } from "../refResolver";
import type { SnapshotKey } from "../snapshot";
import { DEFAULT_DB_NAME, openShardStore, type ShardStore } from "../store/shardStore";
import { handleShardQuery, type ShardQueryDeps } from "./shardQuery";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ID = "ext-id";
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: {} });
const msg = (href = PAGE) => ({ kind: "shard", href });

function keyOf(over: Partial<SnapshotKey> = {}): SnapshotKey {
  return {
    host: "github.com",
    repoId: 42,
    sha: SHA_A,
    configFingerprint: "fp-1",
    analyzer: { ...TS_ANALYZER },
    schemaVersion: VERSION,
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

type Fake = { heads?: Head[]; commit?: boolean; repoId?: ApiResult<number>; throws?: boolean };
function api(f: Fake = {}): GithubApi & { calls: number } {
  const self = {
    calls: 0,
    hit<T>(v: T): T {
      self.calls++;
      if (f.throws === true) throw new Error("boom");
      return v;
    },
    repoId: async () => self.hit(f.repoId ?? { ok: true as const, value: 42 }),
    isCommit: async () => self.hit({ ok: true as const, value: f.commit === true }),
    matchingHeads: async (_o: string, _r: string, prefix: string) =>
      self.hit({
        ok: true as const,
        value: { heads: (f.heads ?? []).filter((h) => h.name.startsWith(prefix)), complete: true },
      }),
    matchingTags: async () => self.hit({ ok: true as const, value: { heads: [], complete: true } }),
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
    expect(parsed.path).toBe("src/x.ts");
    expect(parsed.size).toBe(mine.byteLength);
    expect(Array.from(decodeShardData(parsed) ?? [])).toEqual(Array.from(mine));
  });

  it("serves a commit-SHA URL and an indexed JavaScript file under the same analyzer", async () => {
    await seed(keyOf(), { "lib/a.js": shardFor("lib/a.js") });
    const reply = await handleShardQuery(
      deps({ commit: true, heads: [] }),
      msg(`https://github.com/o/r/blob/${SHA_A}/lib/a.js`),
      sender(`https://github.com/o/r/blob/${SHA_A}/lib/a.js`),
    );
    expect(reply).toMatchObject({ ok: true, status: "indexed", path: "lib/a.js" });
  });

  it("opens and closes the store once per request and keeps nothing between requests", async () => {
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    const d = deps();
    await handleShardQuery(d, msg(), sender());
    const perRequest = d.api.calls;
    expect(perRequest).toBeGreaterThan(0);
    expect([opened.length, closes]).toEqual([1, 1]);
    await handleShardQuery(d, msg(), sender());
    expect(d.api.calls).toBe(2 * perRequest);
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
    await seed(keyOf({ schemaVersion: VERSION + 1, configFingerprint: "fp-3" }), other);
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
      { kind: "shard", href: "https://evil.example/o/r/blob/main/a.ts" },
      { kind: "shard", href: "https://github.com/o/r/tree/main" },
      { kind: "defShard", href: PAGE },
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

  it("never calls load, download or analyze, and its module cannot import them", async () => {
    await seed(keyOf(), { "src/x.ts": shardFor("src/x.ts") });
    const load = vi.fn();
    const analyze = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const d = { ...deps(), load, analyze } as ShardQueryDeps;
      await handleShardQuery(d, msg(), sender());
      const z = "https://github.com/o/r/blob/main/src/z.ts";
      await handleShardQuery(d, msg(z), sender(z));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(load).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const source = readFileSync(new URL("./shardQuery.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] as string);
    const forbidden = /snapshotLoader|fetcher|swAnalysis|analyzer\/(client|swWiring)|offscreen|indexer/;
    expect(imports.filter((i) => forbidden.test(i))).toEqual([]);
  });
});
