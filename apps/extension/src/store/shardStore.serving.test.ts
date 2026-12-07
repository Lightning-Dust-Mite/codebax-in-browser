import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keyString, type SnapshotKey } from "../snapshot";
import { DEFAULT_DB_NAME, openShardStore, type ShardStore } from "./shardStore";
import { openShardStore as openS1Store } from "./shardStore.s1.fixture";

// ADR-0016 section 6.1 / ADR-0007 addendum: an eligible partial index carries the policy tag `serving: 1` on its manifest. Rank:
// complete 2 > partial with the current tag 1 > partial untagged (or tagged by an older policy) 0. A put replaces an intact entry only
// when its rank is higher; an equal or lower rank is a no-op (dedupe). The tag is meaningful only on a partial record.

function keyOf(n: number): SnapshotKey {
  return {
    host: "github.com",
    repoId: 100,
    sha: n.toString(16).padStart(40, "0"),
    configFingerprint: "cfg-1",
    analyzer: { id: "ts", version: "1.0.0" },
    schemaVersion: 1,
  };
}
const bytes = (n: number, fill = 7): Uint8Array => new Uint8Array(n).fill(fill);
const one = (b: Uint8Array, name = "a.ts"): ReadonlyMap<string, Uint8Array> => new Map([[name, b]]);

type Rank = 0 | 1 | 2;
const OPTIONS = {
  0: { completeness: "partial" },
  1: { completeness: "partial", serving: 1 },
  2: undefined,
} as const;
const put = (s: ShardStore, n: number, rank: Rank, fill: number, size = 4) =>
  s.putSnapshot(keyOf(n), one(bytes(size, fill)), OPTIONS[rank] as never);

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];
const now = () => clock++;

async function openStore(budgetBytes = 10_000): Promise<ShardStore> {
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
async function rawManifest(id: string): Promise<Record<string, unknown> | undefined> {
  const db = await rawDb();
  const v = await new Promise<unknown>((res, rej) => {
    const r = db.transaction("manifests").objectStore("manifests").get(id);
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
  db.close();
  return v as Record<string, unknown> | undefined;
}
async function rawPut(storeName: "manifests" | "shards", value: unknown): Promise<void> {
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
/** A published record of the given rank with one shard, written directly (another handle, or an older build). */
const record = (n: number, rank: Rank, extra: Record<string, unknown> = {}) => ({
  id: keyString(keyOf(n)),
  key: keyOf(n),
  repoId: 100,
  state: rank === 2 ? "complete" : "partial",
  completeness: rank === 2 ? "complete" : "partial",
  ...(rank === 1 ? { serving: 1 } : {}),
  bytes: 4,
  shardCount: 1,
  createdAt: 1,
  lastUsed: 1,
  ...extra,
});
async function rawPublish(n: number, rank: Rank, fill: number, extra: Record<string, unknown> = {}): Promise<void> {
  await rawPut("shards", { id: keyString(keyOf(n)), name: "a.ts", bytes: bytes(4, fill) });
  await rawPut("manifests", record(n, rank, extra));
}

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1_000;
  open = [];
});
afterEach(() => {
  for (const s of open) s.close();
});

describe("the serving tag is written only for an eligible partial put", () => {
  it("a tagged partial put stores serving 1 on the partial manifest, and list and the opted-in read report it", async () => {
    const s = await openStore();
    expect(await put(s, 1, 1, 5)).toEqual({ ok: true, deduped: false, evicted: 0 });
    const m = await rawManifest(keyString(keyOf(1)));
    expect(m).toMatchObject({ state: "partial", completeness: "partial", serving: 1 });
    expect((await s.list({ includePartial: true }))[0]).toMatchObject({ completeness: "partial", serving: 1 });
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({
      ok: true,
      bytes: bytes(4, 5),
      partial: true,
      serving: 1,
    });
  });

  it("an untagged partial put writes no tag at all", async () => {
    const s = await openStore();
    await put(s, 1, 0, 5);
    expect(await rawManifest(keyString(keyOf(1)))).not.toHaveProperty("serving");
    expect((await s.list({ includePartial: true }))[0]).not.toHaveProperty("serving");
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({
      ok: true,
      bytes: bytes(4, 5),
      partial: true,
    });
  });

  it("a complete put never carries the tag, even when the caller passes one", async () => {
    const s = await openStore();
    await s.putSnapshot(keyOf(1), one(bytes(4)), { serving: 1 } as never);
    expect(await rawManifest(keyString(keyOf(1)))).toMatchObject({ state: "complete", completeness: "complete" });
    expect(await rawManifest(keyString(keyOf(1)))).not.toHaveProperty("serving");
    expect(await s.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4) });
  });

  it("the writing record never carries the tag: it is added only at publication", async () => {
    // A crashed put leaves a writing record; the tag must not be valid there.
    await openStore();
    await rawPut("manifests", record(1, 1, { state: "writing" }));
    await rawPut("shards", { id: keyString(keyOf(1)), name: "a.ts", bytes: bytes(4) });
    const s = await openStore();
    expect(await s.list({ includePartial: true })).toEqual([]);
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
  });
});

describe("isManifest: the tag is valid only on a partial record, and only as the number 1", () => {
  it("accepts a partial record tagged 1 (control)", async () => {
    const s = await openStore();
    await rawPublish(1, 1, 5);
    expect((await s.list({ includePartial: true })).map((e) => e.serving)).toEqual([1]);
  });

  it.each([
    ["on a complete record", { state: "complete", completeness: "complete", serving: 1 }],
    ["on a complete record with no completeness", { state: "complete", completeness: undefined, serving: 1 }],
    ["as 0", { serving: 0 }],
    ["as 2", { serving: 2 }],
    ["as the string 1", { serving: "1" }],
    ["as true", { serving: true }],
    ["as null", { serving: null }],
    ["as an object", { serving: { v: 1 } }],
  ])("drops a record with the tag %s: never listed, never read", async (_n, extra) => {
    const s = await openStore();
    await rawPublish(1, 1, 5, extra);
    expect(await s.list({ includePartial: true })).toEqual([]);
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
    expect(await s.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await s.totalBytes()).toBe(0);
  });

  it("a dropped (malformed) tagged record is replaced by a clean put of the same key", async () => {
    const s = await openStore();
    await rawPublish(1, 1, 5, { state: "complete", completeness: "complete" });
    expect((await put(s, 1, 1, 9)).ok).toBe(true);
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({
      bytes: bytes(4, 9),
      serving: 1,
    });
  });
});

describe("rank matrix: an intact entry satisfies a put only if its rank is at least the put's rank", () => {
  const ranks: Rank[] = [0, 1, 2];
  for (const existing of ranks) {
    for (const incoming of ranks) {
      const replaces = incoming > existing;
      it(`existing rank ${existing}, put rank ${incoming}: ${replaces ? "replaces" : "no-op (deduped)"}`, async () => {
        const s = await openStore();
        await put(s, 1, existing, 1);
        const r = await put(s, 1, incoming, 2);
        expect(r).toEqual({ ok: true, deduped: !replaces, evicted: 0 });
        const winner: Rank = replaces ? incoming : existing;
        const [entry] = await s.list({ includePartial: true });
        expect(entry).toMatchObject({ completeness: winner === 2 ? "complete" : "partial" });
        expect(entry?.serving).toBe(winner === 1 ? 1 : undefined);
        expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({
          bytes: bytes(4, replaces ? 2 : 1),
        });
        expect(await s.totalBytes()).toBe(4);
      });
    }
  }

  it("a same-rank tagged partial put is a no-op that refreshes lastUsed and leaves the creation time", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1);
    const before = (await s.list({ includePartial: true }))[0];
    await put(s, 1, 1, 2);
    const after = (await s.list({ includePartial: true }))[0];
    expect(after?.createdAt).toBe(before?.createdAt);
    expect(after?.lastUsed).toBeGreaterThan(before?.lastUsed ?? Number.POSITIVE_INFINITY);
  });

  it("replacing a rank 0 entry by a tagged put leaves exactly the new shards (no residue)", async () => {
    const s = await openStore();
    await s.putSnapshot(
      keyOf(1),
      new Map([
        ["a.ts", bytes(4, 1)],
        ["old.ts", bytes(4, 1)],
      ]),
      OPTIONS[0],
    );
    await s.putSnapshot(keyOf(1), one(bytes(4, 2)), OPTIONS[1]);
    expect(await s.getShard(keyOf(1), "old.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({ bytes: bytes(4, 2) });
  });

  it("an entry whose shards are gone is absent: a lower-rank put rewrites it", async () => {
    const s = await openStore();
    await rawPut("manifests", record(1, 2)); // a complete record with no shard rows
    expect((await put(s, 1, 0, 3)).ok).toBe(true);
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({ bytes: bytes(4, 3) });
  });
});

describe("rank is re-checked inside transaction 1", () => {
  /** A second handle (the options page) publishes `racer` after the queue-level check and before transaction 1 of the put under test. */
  async function raced(racer: Rank, incoming: Rank) {
    let armed = false;
    let db: IDBDatabase | undefined;
    const racing = (): number => {
      if (armed) {
        armed = false;
        const id = keyString(keyOf(1));
        const tx = (db as IDBDatabase).transaction(["manifests", "shards"], "readwrite");
        tx.objectStore("shards").put({ id, name: "a.ts", bytes: bytes(4, 9) });
        tx.objectStore("manifests").put(record(1, racer));
      }
      return clock++;
    };
    const store = await openShardStore({ factory, now: racing, budgetBytes: 10_000 });
    open.push(store);
    db = await rawDb();
    armed = true;
    const r = await put(store, 1, incoming, 2);
    db.close();
    return { store, r };
  }

  const cases: [Rank, Rank, boolean][] = [
    [2, 0, false],
    [2, 1, false],
    [2, 2, false], // a complete put no longer deletes an intact complete entry another handle just published
    [1, 0, false],
    [1, 1, false],
    [1, 2, true],
    [0, 0, false],
    [0, 1, true],
    [0, 2, true],
  ];
  it.each(cases)("racing rank %i, put rank %i: %s", async (racer, incoming, replaces) => {
    const { store, r } = await raced(racer, incoming);
    expect(r.ok).toBe(true);
    const [entry] = await store.list({ includePartial: true });
    const winner: Rank = replaces ? incoming : racer;
    expect(entry).toMatchObject({ completeness: winner === 2 ? "complete" : "partial" });
    expect(entry?.serving).toBe(winner === 1 ? 1 : undefined);
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({
      bytes: bytes(4, replaces ? 2 : 9),
    });
  });
});

describe("tagged partial entries share the one budget and every lifecycle path", () => {
  it("totalBytes counts a tagged entry", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1, 100);
    expect(await s.totalBytes()).toBe(100);
  });

  it("a put evicts the least recently used snapshot even when it is tagged", async () => {
    const s = await openStore(250);
    await put(s, 1, 1, 1, 100);
    await put(s, 2, 2, 1, 100);
    expect((await put(s, 3, 2, 1, 100)).ok).toBe(true);
    expect((await s.list({ includePartial: true })).map((e) => e.id)).not.toContain(keyString(keyOf(1)));
  });

  it("a tagged put evicts older complete snapshots to fit", async () => {
    const s = await openStore(250);
    await put(s, 1, 2, 1, 100);
    await put(s, 2, 2, 1, 100);
    expect(await put(s, 3, 1, 1, 100)).toMatchObject({ ok: true, evicted: 1 });
    expect((await s.list({ includePartial: true })).map((e) => e.serving)).toContain(1);
  });

  it("evictTo evicts a tagged entry", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1, 100);
    expect(await s.evictTo(0)).toEqual([keyString(keyOf(1))]);
    expect(await s.list({ includePartial: true })).toEqual([]);
  });

  it("markInUse pins a tagged entry against eviction", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1, 100);
    const release = s.markInUse(keyOf(1));
    expect(await s.evictTo(0)).toEqual([]);
    release();
  });

  it("deleteSnapshot, deleteRepository and deleteAll remove tagged entries and their shards", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1);
    await put(s, 2, 1, 1);
    await put(s, 3, 1, 1);
    await s.deleteSnapshot(keyOf(1));
    expect((await s.list({ includePartial: true })).length).toBe(2);
    expect(await s.deleteRepository(100)).toBe(2);
    await put(s, 4, 1, 1);
    await s.deleteAll();
    expect(await s.list({ includePartial: true })).toEqual([]);
    expect(await s.totalBytes()).toBe(0);
  });

  it("a tagged entry is invisible by default, like any partial entry", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1);
    expect(await s.list()).toEqual([]);
    expect(await s.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
  });
});

describe("complete indexes are isolated from the tag", () => {
  it("a complete entry's manifest and bytes are unchanged by any partial put, tagged or not", async () => {
    const s = await openStore();
    await put(s, 1, 2, 1);
    const before = await rawManifest(keyString(keyOf(1)));
    await put(s, 1, 1, 2);
    await put(s, 1, 0, 3);
    expect(await rawManifest(keyString(keyOf(1)))).toEqual({ ...before, lastUsed: expect.any(Number) });
    expect(await s.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 1) });
  });

  it("a plain complete put (no options) writes a manifest with no serving field and no partial marker on reads", async () => {
    const s = await openStore();
    await s.putSnapshot(keyOf(1), one(bytes(4)));
    expect(await rawManifest(keyString(keyOf(1)))).not.toHaveProperty("serving");
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({ ok: true, bytes: bytes(4) });
    expect((await s.list())[0]).not.toHaveProperty("serving");
  });
});

describe("an S1-era reader (partial entries, no serving tag) never serves a tagged entry", () => {
  it("the S1 validator tolerates the extra field, but its default read and list still exclude every partial record", async () => {
    const store = await openStore();
    await put(store, 1, 1, 5); // tagged
    await put(store, 2, 0, 5); // untagged
    await put(store, 3, 2, 5); // complete control
    store.close();
    const s1 = await openS1Store({ factory, now });
    try {
      expect(await s1.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
      expect(await s1.getShard(keyOf(2), "a.ts")).toEqual({ ok: false, reason: "missing" });
      expect((await s1.list()).map((e) => e.id)).toEqual([keyString(keyOf(3))]);
      expect(await s1.getShard(keyOf(3), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 5) });
      // The tagged entry is still accounted for (A4) by the S1 build, so it can evict it under pressure.
      expect((await s1.list({ includePartial: true })).map((e) => e.completeness).sort()).toEqual([
        "complete",
        "partial",
        "partial",
      ]);
    } finally {
      s1.close();
    }
  });

  it("an S1-era untagged partial entry is rank 0: a tagged put from the current build replaces it", async () => {
    const s1 = await openS1Store({ factory, now });
    expect((await s1.putSnapshot(keyOf(1), one(bytes(4, 1)), { completeness: "partial" })).ok).toBe(true);
    s1.close();
    const s = await openStore();
    expect(await s.list({ includePartial: true })).toMatchObject([{ completeness: "partial" }]);
    expect((await s.list({ includePartial: true }))[0]).not.toHaveProperty("serving");
    expect(await put(s, 1, 1, 2)).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect(await s.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({
      bytes: bytes(4, 2),
      serving: 1,
    });
  });

  it("the S1 build, asked to put the same key as partial over a tagged entry, deduplicates and leaves the tag intact", async () => {
    const s = await openStore();
    await put(s, 1, 1, 1);
    s.close();
    const s1 = await openS1Store({ factory, now });
    try {
      expect(await s1.putSnapshot(keyOf(1), one(bytes(4, 2)), { completeness: "partial" })).toMatchObject({
        ok: true,
        deduped: true,
      });
    } finally {
      s1.close();
    }
    expect(await rawManifest(keyString(keyOf(1)))).toMatchObject({ state: "partial", serving: 1 });
  });
});
