// Kill-at-every-phase tests for the shard store put (CIB-42, acceptance 1). A "kill" is a worker that stops at a phase boundary and
// never runs another line (a service worker terminated, an offscreen document closed, a browser killed): the hook never resolves, the
// test abandons that store and opens a second handle on the same fake IndexedDB, as the next worker start would. Inside a transaction a
// kill is a rollback, simulated by throwing. The fault points come from PUT_PHASES, and a source scan fails the suite if the list and
// the `phase(...)` calls in shardStore.ts drift apart, so a new phase cannot be added without a test.
// Not covered here (NOT_RUN): real Chromium service-worker termination, offscreen close and browser kill, and real quota behaviour.

import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keyString, type SnapshotKey } from "../snapshot";
import {
  DEFAULT_DB_NAME,
  openShardStore,
  PUT_PHASES,
  type PutPhase,
  type ShardStore,
  STALE_WRITE_MS,
} from "./shardStore";

const keyOf = (n: number): SnapshotKey => ({
  host: "github.com",
  repoId: 100,
  sha: n.toString(16).padStart(40, "0"),
  configFingerprint: "cfg-1",
  analyzer: { id: "ts", version: "1.0.0" },
  schemaVersion: 1,
});
const snap = (fill: number): ReadonlyMap<string, Uint8Array> =>
  new Map([
    ["a.ts", new Uint8Array(3).fill(fill)],
    ["b.ts", new Uint8Array(3).fill(fill + 1)],
    ["c.ts", new Uint8Array(3).fill(fill + 2)],
  ]);

const exercisedKill: PutPhase[] = [];
const exercisedQuota: PutPhase[] = [];

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];
const now = (): number => clock++;

async function openStore(budgetBytes: number, onPutPhase?: (p: PutPhase) => void | Promise<void>): Promise<ShardStore> {
  const s = await openShardStore({ factory, now, budgetBytes, ...(onPutPhase === undefined ? {} : { onPutPhase }) });
  open.push(s);
  return s;
}

async function rawAll(storeName: "manifests" | "shards"): Promise<{ id: string; state?: string }[]> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(DEFAULT_DB_NAME);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const rows = await new Promise<{ id: string; state?: string }[]>((res, rej) => {
    const r = db.transaction(storeName).objectStore(storeName).getAll();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  db.close();
  return rows;
}

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1_000;
  open = [];
});
afterEach(() => {
  for (const s of open) s.close();
});

class KillError extends Error {}
const IN_TRANSACTION: ReadonlySet<PutPhase> = new Set(["tx1-writing", "tx2-publishing"]);

/** Reached when the abandoned put hits `phase`: either hangs forever (killed between transactions) or throws (rolled back inside one). */
function faultAt(phase: PutPhase): { hook: (p: PutPhase) => Promise<void>; reached: Promise<void> } {
  let signal!: () => void;
  const reached = new Promise<void>((r) => {
    signal = r;
  });
  const hook = async (p: PutPhase): Promise<void> => {
    if (p !== phase) return;
    signal();
    if (IN_TRANSACTION.has(p)) throw new KillError("killed inside a transaction");
    await new Promise<never>(() => undefined); // the worker is gone: nothing after this point ever runs
  };
  return { hook, reached };
}

/** Every visible snapshot must be fully readable, byte for byte, and no shard or writing record may be unaccounted for. */
async function expectNoCorruption(
  store: ShardStore,
  expected: ReadonlyMap<string, readonly ReadonlyMap<string, Uint8Array>[]>,
): Promise<void> {
  for (const entry of await store.list({ includePartial: true })) {
    const candidates = expected.get(entry.id);
    expect(candidates, `unexpected visible snapshot ${entry.id}`).toBeDefined();
    const read = new Map<string, number[]>();
    for (const name of ["a.ts", "b.ts", "c.ts"]) {
      const got = await store.getShard(entry.key, name, { acceptPartial: true });
      if (got.ok) read.set(name, Array.from(got.bytes));
    }
    // The visible snapshot is exactly one of the whole snapshots that could be there: never a mix, never a subset.
    const whole = (candidates ?? []).some(
      (c) =>
        c.size === entry.shardCount &&
        c.size === read.size &&
        [...c].every(([n, b]) => JSON.stringify(read.get(n)) === JSON.stringify(Array.from(b))),
    );
    expect(whole, `snapshot ${entry.id} is not whole`).toBe(true);
  }
}

async function expectSwept(): Promise<void> {
  const manifests = await rawAll("manifests");
  const shards = await rawAll("shards");
  expect(manifests.filter((m) => m.state === "writing")).toEqual([]);
  const ids = new Set(manifests.map((m) => m.id));
  expect(shards.filter((s) => !ids.has(s.id))).toEqual([]);
}

function candidatesOf(
  existing: ReadonlyMap<string, ReadonlyMap<string, Uint8Array>>,
  targetId: string,
  targetShards: ReadonlyMap<string, Uint8Array>,
): Map<string, ReadonlyMap<string, Uint8Array>[]> {
  const m = new Map<string, ReadonlyMap<string, Uint8Array>[]>();
  for (const [id, shards] of existing) m.set(id, [shards]);
  m.set(targetId, [...(m.get(targetId) ?? []), targetShards]);
  return m;
}

type Scenario = {
  name: string;
  budget: number;
  /** Seeds the store before the interrupted put; returns the snapshots that exist (id to shards). */
  seed: (s: ShardStore) => Promise<Map<string, ReadonlyMap<string, Uint8Array>>>;
  /** The interrupted put. */
  put: (s: ShardStore) => Promise<unknown>;
  target: SnapshotKey;
  targetShards: ReadonlyMap<string, Uint8Array>;
  targetCompleteness: "complete" | "partial";
};

const scenarios: Scenario[] = [
  {
    name: "fresh key that evicts a neighbour (budget 12)",
    budget: 12,
    seed: async (s) => {
      await s.putSnapshot(keyOf(1), snap(10));
      return new Map([[keyString(keyOf(1)), snap(10)]]);
    },
    put: (s) => s.putSnapshot(keyOf(2), snap(20)),
    target: keyOf(2),
    targetShards: snap(20),
    targetCompleteness: "complete",
  },
  {
    name: "complete put replacing an untagged partial entry",
    budget: 100,
    seed: async (s) => {
      await s.putSnapshot(keyOf(3), snap(30), { completeness: "partial" });
      return new Map([[keyString(keyOf(3)), snap(30)]]);
    },
    put: (s) => s.putSnapshot(keyOf(3), snap(40)),
    target: keyOf(3),
    targetShards: snap(40),
    targetCompleteness: "complete",
  },
  {
    name: "partial put beside an unrelated complete entry",
    budget: 100,
    seed: async (s) => {
      await s.putSnapshot(keyOf(4), snap(50));
      return new Map([[keyString(keyOf(4)), snap(50)]]);
    },
    put: (s) => s.putSnapshot(keyOf(5), snap(60), { completeness: "partial" }),
    target: keyOf(5),
    targetShards: snap(60),
    targetCompleteness: "partial",
  },
];

describe("the phase list matches the code", () => {
  it("PUT_PHASES equals the phases reported by shardStore.ts, in order", () => {
    const src = readFileSync(new URL("./shardStore.ts", import.meta.url), "utf8");
    const called = [...src.matchAll(/await phase\("([a-z0-9-]+)"\)/g)].map((m) => m[1]);
    expect(called).toEqual([...PUT_PHASES]);
  });
});

describe.each(scenarios)("kill at every phase: $name", (sc) => {
  it.each([...PUT_PHASES])(
    "a worker killed at %s leaves no corrupt or partial-as-complete snapshot, and the next run recovers",
    async (phase) => {
      const first = await openStore(sc.budget);
      const existing = await sc.seed(first);
      first.close();

      const fault = faultAt(phase);
      const dying = await openStore(sc.budget, fault.hook);
      const outcome = sc.put(dying).catch(() => undefined);
      await fault.reached;
      exercisedKill.push(phase);
      if (IN_TRANSACTION.has(phase)) await outcome; // rolled back: the put returns an error, nothing was committed
      // From here the dying store is abandoned: no code of it runs again.

      const targetId = keyString(sc.target);
      const expected = candidatesOf(existing, targetId, sc.targetShards);

      // The next worker start, immediately: the interrupted put must be invisible or whole.
      const next = await openStore(sc.budget);
      await expectNoCorruption(next, expected);
      const visible = (await next.list({ includePartial: true })).find((e) => e.id === targetId);
      if (phase === "published") {
        expect(visible?.completeness).toBe(sc.targetCompleteness); // killed after the commit: fully there, with the right label
      } else if (visible !== undefined) {
        // Not yet published: the only target that may be visible is the entry that was already there (the one being replaced).
        const old = existing.get(targetId);
        expect(old).toBeDefined();
        expect(visible.completeness).toBe("partial");
        expect(visible.shardCount).toBe(old?.size);
      }
      // Served as complete only once the put published a complete entry; a partial entry is never served as complete.
      const asComplete = await next.getShard(sc.target, "a.ts");
      expect(asComplete.ok).toBe(phase === "published" && sc.targetCompleteness === "complete");

      // After the stale-write window every residue is swept.
      clock += STALE_WRITE_MS + 1;
      const swept = await openStore(sc.budget);
      await expectNoCorruption(swept, expected);
      await expectSwept();

      // Recovery: the same put now succeeds from the interrupted state and the snapshot is whole.
      const done = await sc.put(swept);
      expect(done).toMatchObject({ ok: true });
      const after = await swept.list({ includePartial: true });
      expect(after.find((e) => e.id === targetId)?.completeness).toBe(sc.targetCompleteness);
      for (const [name, bytes] of sc.targetShards) {
        const got = await swept.getShard(sc.target, name, { acceptPartial: true });
        expect(got.ok && Array.from(got.bytes)).toEqual(Array.from(bytes));
      }
      await expectSwept();
    },
  );
});

describe.each(scenarios)("quota exceeded at every in-transaction phase: $name", (sc) => {
  it.each([...IN_TRANSACTION])("QuotaExceededError at %s fails typed and leaves no corrupt snapshot", async (phase) => {
    const first = await openStore(sc.budget);
    const existing = await sc.seed(first);
    first.close();
    const store = await openStore(sc.budget, (p) => {
      if (p === phase) throw new DOMException("quota", "QuotaExceededError");
    });
    exercisedQuota.push(phase);
    const result = await sc.put(store);
    expect(result).toEqual({ ok: false, reason: "quota" });
    const expected = candidatesOf(existing, keyString(sc.target), sc.targetShards);
    await expectNoCorruption(store, expected);
    const visible = (await store.list({ includePartial: true })).find((e) => e.id === keyString(sc.target));
    if (visible !== undefined) expect(existing.has(visible.id)).toBe(true); // only an entry that was there before may remain
    clock += STALE_WRITE_MS + 1;
    await openStore(sc.budget);
    await expectSwept();
  });
});

describe("coverage of the phase list", () => {
  it("every phase is exercised below", () => {
    expect(new Set(exercisedKill)).toEqual(new Set(PUT_PHASES));
    expect(new Set(exercisedQuota)).toEqual(new Set(IN_TRANSACTION));
  });
});

describe("recovery without relying on the sweep", () => {
  const names = (rows: { id: string; name?: string }[], id: string): string[] =>
    rows
      .filter((r) => r.id === id)
      .map((r) => r.name ?? "")
      .sort();

  it("eviction really happened and the byte budget holds after a kill at every later phase", async () => {
    for (const phase of PUT_PHASES.slice(PUT_PHASES.indexOf("evicted"))) {
      factory = new IDBFactory();
      const first = await openStore(12);
      await first.putSnapshot(keyOf(1), snap(10));
      first.close();
      const fault = faultAt(phase);
      const dying = await openStore(12, fault.hook);
      const outcome = dying.putSnapshot(keyOf(2), snap(20)).catch(() => undefined);
      await fault.reached;
      if (IN_TRANSACTION.has(phase)) await outcome;
      const next = await openStore(12);
      expect(
        (await next.list({ includePartial: true })).some((e) => e.id === keyString(keyOf(1))),
        phase,
      ).toBe(false);
      expect(await next.totalBytes(), phase).toBeLessThanOrEqual(12);
      expect(await next.putSnapshot(keyOf(2), snap(20)), phase).toMatchObject({ ok: true });
      expect(await next.totalBytes(), phase).toBeLessThanOrEqual(12);
    }
  });

  it("residue of an interrupted put is replaced by the next put of the same key, with no sweep in between", async () => {
    const fault = faultAt("tx1-committed");
    const dying = await openStore(100, fault.hook);
    void dying.putSnapshot(keyOf(1), snap(10)).catch(() => undefined);
    await fault.reached;
    const id = keyString(keyOf(1));
    expect(names(await rawAll("shards"), id)).toEqual(["a.ts", "b.ts", "c.ts"]); // the residue is there
    const next = await openStore(100); // fresh: inside the stale window, so nothing is swept
    const fewer = new Map([...snap(40)].slice(0, 2));
    expect(await next.putSnapshot(keyOf(1), fewer)).toMatchObject({ ok: true });
    expect(names(await rawAll("shards"), id)).toEqual(["a.ts", "b.ts"]); // no leftover shard of the dead put
    expect((await next.getShard(keyOf(1), "c.ts")).ok).toBe(false);
    expect((await next.getShard(keyOf(1), "a.ts")).ok).toBe(true);
    await expectSwept();
  });

  it("a put whose writing record was swept mid-write does not publish a snapshot without shards", async () => {
    let release!: () => void;
    let reachedSignal!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const reached = new Promise<void>((r) => {
      reachedSignal = r;
    });
    const slow = await openStore(100, async (p) => {
      if (p !== "tx1-committed") return;
      reachedSignal();
      await gate; // a worker that stalls between the two transactions and then wakes up
    });
    const outcome = slow.putSnapshot(keyOf(1), snap(10));
    await reached;
    clock += STALE_WRITE_MS + 1;
    await openStore(100); // another handle sweeps the stale writing record and its shards
    expect(await rawAll("manifests")).toEqual([]);
    release();
    expect(await outcome).toEqual({ ok: false, reason: "error" });
    expect(await rawAll("manifests")).toEqual([]);
    expect(await rawAll("shards")).toEqual([]);
    expect(await (await openStore(100)).list({ includePartial: true })).toEqual([]);
  });

  it("a non-quota failure inside the publish transaction removes its own residue at once", async () => {
    const store = await openStore(100, (p) => {
      if (p === "tx2-publishing") throw new Error("boom");
    });
    expect(await store.putSnapshot(keyOf(1), snap(10))).toEqual({ ok: false, reason: "error" });
    expect((await rawAll("manifests")).filter((m) => m.state === "writing")).toEqual([]); // no clock advance, no sweep
    expect(await rawAll("shards")).toEqual([]);
  });
});
