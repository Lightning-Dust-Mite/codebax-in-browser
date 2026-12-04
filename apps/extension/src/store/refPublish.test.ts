import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coverageOf, refShardOf, verdictWithRefs } from "../../tests/support/refFixtures";
import { cacheClientVerdict } from "../analyzer/analysisCache";
import { decodeRefShard } from "../refShard";
import { keyString, SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { buildSnapshotShards, decodeCoverage, REF_COVERAGE_NAME } from "./refBundle";
import { DEFAULT_DB_NAME, openShardStore, type ShardStore, STALE_WRITE_MS } from "./shardStore";

// CBXS, CBXR and the coverage record of one snapshot are written by one putSnapshot call (ADR-0012 publish v2). These tests run the
// real store on fake-indexeddb and check what is physically there after success, partial failure and eviction.

const keyOf = (n: number, over: Partial<SnapshotKey> = {}): SnapshotKey => ({
  host: "github.com",
  repoId: 100,
  sha: n.toString(16).padStart(40, "0"),
  configFingerprint: "cfg-1",
  analyzer: { id: "codebax-py", version: "1" },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  ...over,
});

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];
const now = () => clock++;

async function openStore(budgetBytes = 100_000): Promise<ShardStore> {
  const s = await openShardStore({ factory, now, budgetBytes });
  open.push(s);
  return s;
}

function rawDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = factory.open(DEFAULT_DB_NAME);
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
}

async function rawAll<T>(storeName: "manifests" | "shards"): Promise<T[]> {
  const db = await rawDb();
  const rows = await new Promise<T[]>((res, rej) => {
    const r = db.transaction(storeName).objectStore(storeName).getAll();
    r.onsuccess = () => {
      res(r.result as T[]);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
  db.close();
  return rows;
}

async function rawWrite(storeName: "manifests" | "shards", value: unknown): Promise<void> {
  const db = await rawDb();
  await new Promise<void>((res, rej) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => {
      res();
    };
    tx.onerror = () => {
      rej(tx.error);
    };
  });
  db.close();
}

type RawShard = { id: string; name: string; bytes: Uint8Array };
const rawShardNames = async (): Promise<string[]> => (await rawAll<RawShard>("shards")).map((r) => r.name).sort();
const sizeOf = (m: ReadonlyMap<string, Uint8Array>): number => [...m.values()].reduce((n, b) => n + b.byteLength, 0);

/** Make every put of a shard record whose name starts with `/r/` throw (a failure that hits only the reference data). */
function failRefPuts(error: string): void {
  const original = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    k?: IDBValidKey,
  ) {
    if (this.name === "shards" && String((value as { name?: unknown }).name).startsWith("/r/"))
      throw new DOMException("injected", error);
    return original.call(this, value, k);
  });
}

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1_000;
  open = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
});

describe("publish: one snapshot, all kinds", () => {
  it("stores CBXS, CBXR and the coverage record under the snapshot key and counts every byte", async () => {
    // Mutation: publishing `defs` only (dropping refs from the put) leaves shardCount 2 and no /r/ record: red.
    const store = await openStore();
    const v = verdictWithRefs();
    expect(await cacheClientVerdict(store, keyOf(1), v)).toEqual({ ok: true, deduped: false, evicted: 0 });
    const expected = buildSnapshotShards(v).shards;
    const [entry] = await store.list();
    expect(entry?.shardCount).toBe(4);
    expect(entry?.bytes).toBe(sizeOf(expected));
    expect(await store.totalBytes()).toBe(sizeOf(expected));
    const got = await store.getShard(keyOf(1), "/r/a.ts");
    expect(got.ok && decodeRefShard(got.bytes, "a.ts").ok).toBe(true);
    const cov = await store.getShard(keyOf(1), REF_COVERAGE_NAME);
    expect(cov.ok && decodeCoverage(cov.bytes)).toEqual(coverageOf());
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
  });

  it("a verdict without refs stores no /r/ and no coverage record", async () => {
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs({ refs: undefined, refCoverage: undefined }));
    expect(await rawShardNames()).toEqual(["a.ts", "b.ts"]);
  });

  it("an inconsistent refs set is dropped and go-to-definition data is still stored", async () => {
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs({ refCoverage: coverageOf({ symbols: 9 }) }));
    expect(await rawShardNames()).toEqual(["a.ts", "b.ts"]);
  });
});

describe("atomicity: CBXS and CBXR commit or vanish together", () => {
  it("a failure writing only the CBXR leaves the CBXS of that snapshot invisible too", async () => {
    // Mutation: putting CBXR in a transaction of its own AFTER the CBXS (or CBXS first and ignoring a CBXR failure) leaves a.ts readable.
    const store = await openStore();
    failRefPuts("DataError");
    expect(await cacheClientVerdict(store, keyOf(1), verdictWithRefs())).toEqual({ ok: false, reason: "error" });
    vi.restoreAllMocks();
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await store.list()).toEqual([]);
    expect(await rawAll("manifests")).toHaveLength(0);
    expect(await rawAll("shards")).toHaveLength(0);
  });

  it("a failed completion marker hides CBXS, CBXR and coverage alike and leaves nothing behind", async () => {
    // Mutation: writing the marker before the shards, or per kind, makes one kind readable.
    const store = await openStore();
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if ((value as { state?: string }).state === "complete") throw new DOMException("boom", "UnknownError");
      return original.call(this, value, k);
    });
    expect(await cacheClientVerdict(store, keyOf(1), verdictWithRefs())).toEqual({ ok: false, reason: "error" });
    vi.restoreAllMocks();
    for (const name of ["a.ts", "/r/a.ts", REF_COVERAGE_NAME])
      expect(await store.getShard(keyOf(1), name)).toEqual({ ok: false, reason: "missing" });
    expect(await rawAll("shards")).toHaveLength(0);
  });

  it("an interrupted put (shards written, no completion marker) is invisible for every kind, then swept", async () => {
    const store = await openStore();
    const built = buildSnapshotShards(verdictWithRefs()).shards;
    const id = keyString(keyOf(1));
    for (const [name, bytes] of built) await rawWrite("shards", { id, name, bytes });
    await rawWrite("manifests", {
      id,
      key: keyOf(1),
      repoId: 100,
      state: "writing",
      bytes: sizeOf(built),
      shardCount: built.size,
      createdAt: clock,
      lastUsed: clock,
    });
    for (const name of built.keys())
      expect(await store.getShard(keyOf(1), name)).toEqual({ ok: false, reason: "missing" });
    expect(await store.list()).toEqual([]);
    clock += STALE_WRITE_MS + 1;
    await openStore();
    expect(await rawAll("shards")).toHaveLength(0);
    expect(await rawAll("manifests")).toHaveLength(0);
  });

  it("a fresh put of the same key wipes residue of an abandoned write, including an old /r/ record", async () => {
    // Mutation: removing the `deleteSnapshotIn` at the start of the put transaction leaves `/r/stale.ts` in the new snapshot.
    const store = await openStore();
    const id = keyString(keyOf(1));
    await rawWrite("shards", { id, name: "/r/stale.ts", bytes: refShardOf("stale.ts", ["b.ts"]) });
    await rawWrite("manifests", {
      id,
      key: keyOf(1),
      repoId: 100,
      state: "writing",
      bytes: 1,
      shardCount: 1,
      createdAt: clock,
      lastUsed: clock,
    });
    expect((await cacheClientVerdict(store, keyOf(1), verdictWithRefs())).ok).toBe(true);
    expect(await rawShardNames()).toEqual(["/c/refs", "/r/a.ts", "a.ts", "b.ts"]);
  });
});

describe("failure paths", () => {
  it("a put that throws mid-transaction leaves no unhandled rejection from the pending requests", async () => {
    // Mutation: removing `observed()` in shardStore.putOnce leaves the earlier CBXS put requests rejecting with no handler.
    const seen: unknown[] = [];
    const listener = (reason: unknown): void => {
      seen.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
      const store = await openStore();
      failRefPuts("DataError");
      await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      process.off("unhandledRejection", listener);
    }
    expect(seen).toEqual([]);
  });

  it("a malformed key is not retried without refs", async () => {
    const store = await openStore();
    const spy = vi.spyOn(store, "putSnapshot");
    expect(await cacheClientVerdict(store, keyOf(1, { sha: "short" }), verdictWithRefs())).toEqual({
      ok: false,
      reason: "bad-key",
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("an unnamed shard is not retried without refs", async () => {
    const store = await openStore();
    const spy = vi.spyOn(store, "putSnapshot");
    const v = verdictWithRefs();
    const unnamed = verdictWithRefs({ shards: [{ path: "", bytes: Uint8Array.of(1) }, ...v.shards] });
    expect(await cacheClientVerdict(store, keyOf(1), unnamed)).toEqual({ ok: false, reason: "bad-shard" });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("refs never decide whether go-to-definition is cached", () => {
  const budgetBetween = (v: ReturnType<typeof verdictWithRefs>): number => {
    const built = buildSnapshotShards(v);
    return sizeOf(built.withheld) + Math.floor((sizeOf(built.shards) - sizeOf(built.withheld)) / 2);
  };
  const bigRefs = (): ReturnType<typeof verdictWithRefs> => {
    const users = Array.from({ length: 40 }, (_, i) => `u${String(i).padStart(2, "0")}.ts`);
    return verdictWithRefs({
      refs: [{ path: "a.ts", bytes: refShardOf("a.ts", users) }],
    });
  };

  it("a snapshot that fits only without its CBXR is published with CBXS and an over-budget coverage record", async () => {
    // Mutation: returning the first put's failure (no withheld retry) leaves `ok: false` and no CBXS.
    const v = bigRefs();
    const store = await openStore(budgetBetween(v));
    expect((await cacheClientVerdict(store, keyOf(1), v)).ok).toBe(true);
    expect(await rawShardNames()).toEqual(["/c/refs", "a.ts", "b.ts"]);
    const cov = await store.getShard(keyOf(1), REF_COVERAGE_NAME);
    expect(cov.ok && decodeCoverage(cov.bytes)).toMatchObject({ omitted: "over-budget", symbols: 0 });
  });

  it("a quota failure on the CBXR write falls back to CBXS plus the omitted record", async () => {
    const store = await openStore();
    failRefPuts("QuotaExceededError");
    expect((await cacheClientVerdict(store, keyOf(1), verdictWithRefs())).ok).toBe(true);
    vi.restoreAllMocks();
    expect(await rawShardNames()).toEqual(["/c/refs", "a.ts", "b.ts"]);
  });

  it("another failure reason is not retried without refs", async () => {
    const store = await openStore();
    failRefPuts("DataError");
    expect(await cacheClientVerdict(store, keyOf(1), verdictWithRefs())).toEqual({ ok: false, reason: "error" });
  });
});

describe("exact snapshot identity", () => {
  it("serves a CBXR only to the key it was written under: sha, repo, fingerprint, analyzer and schema each refuse", async () => {
    // Mutation: a getShard that looks up by shard name alone (or compares fewer key fields) answers one of these.
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), verdictWithRefs());
    const others: SnapshotKey[] = [
      keyOf(2),
      keyOf(1, { repoId: 101 }),
      keyOf(1, { configFingerprint: "cfg-2" }),
      keyOf(1, { analyzer: { id: "codebax-py", version: "2" } }),
      keyOf(1, { schemaVersion: SNAPSHOT_SCHEMA_VERSION - 1 }),
    ];
    for (const other of others) {
      expect((await store.getShard(other, "/r/a.ts")).ok).toBe(false);
      expect((await store.getShard(other, REF_COVERAGE_NAME)).ok).toBe(false);
    }
    expect((await store.getShard(keyOf(1), "/r/a.ts")).ok).toBe(true);
  });

  it("two commits of one repository keep separate CBXR bytes for the same path", async () => {
    const store = await openStore();
    const one = verdictWithRefs();
    const two = verdictWithRefs({
      refs: [{ path: "a.ts", bytes: refShardOf("a.ts", ["b.ts", "c.ts"]) }],
      refCoverage: coverageOf(),
    });
    await cacheClientVerdict(store, keyOf(1), one);
    await cacheClientVerdict(store, keyOf(2), two);
    const a = await store.getShard(keyOf(1), "/r/a.ts");
    const b = await store.getShard(keyOf(2), "/r/a.ts");
    expect(a.ok && b.ok && a.bytes.byteLength !== b.bytes.byteLength).toBe(true);
    expect(a.ok && a.bytes).toEqual(one.refs?.[0]?.bytes);
    expect(b.ok && b.bytes).toEqual(two.refs?.[0]?.bytes);
  });
});

describe("delete, eviction and accounting include CBXR", () => {
  it("evicting a snapshot removes its CBXS, CBXR and coverage rows, and only those", async () => {
    // Mutation: an eviction that deletes by CBXS name only leaves `/r/` rows behind (raw count too high).
    const v = verdictWithRefs();
    const size = sizeOf(buildSnapshotShards(v).shards);
    const store = await openStore(size * 2 + 1);
    for (const n of [1, 2, 3]) expect((await cacheClientVerdict(store, keyOf(n), v)).ok).toBe(true);
    expect((await store.list()).map((e) => e.key.sha).sort()).toEqual([keyOf(2).sha, keyOf(3).sha]);
    expect(await rawAll("shards")).toHaveLength(8);
    expect(await store.totalBytes()).toBe(size * 2);
  });

  it("evictTo removes whole snapshots, CBXR and coverage rows included", async () => {
    const v = verdictWithRefs();
    const size = sizeOf(buildSnapshotShards(v).shards);
    const store = await openStore();
    await cacheClientVerdict(store, keyOf(1), v);
    await cacheClientVerdict(store, keyOf(2), v);
    expect(await store.evictTo(size)).toEqual([expect.any(String)]);
    expect(await rawAll("shards")).toHaveLength(4);
    expect(await store.totalBytes()).toBe(size);
  });

  it("deleteSnapshot, deleteRepository and deleteAll leave no CBXR or coverage row", async () => {
    const store = await openStore();
    const v = verdictWithRefs();
    await cacheClientVerdict(store, keyOf(1), v);
    await cacheClientVerdict(store, keyOf(2), v);
    await cacheClientVerdict(store, keyOf(3, { repoId: 7 }), v);
    await store.deleteSnapshot(keyOf(1));
    expect(await rawAll("shards")).toHaveLength(8);
    expect(await store.deleteRepository(100)).toBe(1);
    expect(await rawAll("shards")).toHaveLength(4);
    await store.deleteAll();
    expect(await rawAll("shards")).toHaveLength(0);
  });
});

describe("no source text at rest", () => {
  it("every stored string is a path, a /r/ path, the coverage name, a counter name or an omission word; no hover kind exists", async () => {
    // Mutation: persisting any new kind (a /h/ hover shard, a line-text field in the coverage record, a symbol-name table in CBXR)
    // adds a string outside this allow-list and turns the test red.
    const store = await openStore();
    const v = verdictWithRefs();
    await cacheClientVerdict(store, keyOf(1), v);
    const paths = new Set(v.shards.map((s) => s.path));
    const counters = new Set(Object.keys(coverageOf()));
    const rows = await rawAll<RawShard>("shards");
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      if (row.name.startsWith("/r/")) {
        const declaring = row.name.slice(3);
        expect(paths.has(declaring)).toBe(true);
        const decoded = decodeRefShard(row.bytes, declaring);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) for (const p of decoded.shard.paths) expect(paths.has(p)).toBe(true);
      } else if (row.name === REF_COVERAGE_NAME) {
        const text = JSON.parse(new TextDecoder().decode(row.bytes)) as Record<string, unknown>;
        for (const [k, val] of Object.entries(text)) {
          expect(counters.has(k) || k === "omitted").toBe(true);
          expect(typeof val === "number" || val === "derivation-failed" || val === "over-budget").toBe(true);
        }
      } else {
        expect(paths.has(row.name)).toBe(true);
      }
    }
    expect(rows.some((r) => r.name.startsWith("/h/"))).toBe(false);
  });
});
