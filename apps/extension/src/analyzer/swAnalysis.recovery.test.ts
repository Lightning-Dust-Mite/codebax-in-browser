// Kill and cancel at every boundary of the service-worker analysis path, against the REAL shard store on fake-indexeddb (CIB-42,
// acceptance 1 and 4). shardStore.killPhases.test.ts kills the store's own put; swAnalysis.test.ts and swWiring.test.ts run this path
// against a mock store. Neither shows what the next worker start finds after a worker died somewhere between "analyzer running" and
// "snapshot published", so this suite does: it drives createAnalysis + cacheClientVerdict + openShardStore as one pipeline.
//
// A "kill" is a worker that stops at a boundary and never runs another line (service worker terminated, offscreen document closed,
// browser killed): the hook never resolves, the test abandons that run and starts a second createAnalysis with a fresh store handle on the
// same fake IndexedDB, as the next worker start would. Inside a transaction a kill is a rollback, simulated by throwing. The design is
// restart-cleanly (ADR-0007, CIB-42): no checkpoint is resumed; the rerun republishes, and must leave exactly one whole snapshot.
// Kills at tx1-writing and tx2-publishing are simulated by throwing, so the store's best-effort cleanup (deleteIds) runs where a real kill
// would not; the tx1-committed hang covers a leftover writing record.
// Not covered here (NOT_RUN): a real Chromium service-worker or offscreen termination, a browser kill and real quota behaviour.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refShardOf, verdictWithRefs } from "../../tests/support/refFixtures";
import type { SnapshotKey } from "../snapshot";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import { buildSnapshotShards, decodeCoverage, REF_COVERAGE_NAME } from "../store/refBundle";
import { DEFAULT_DB_NAME, openShardStore, PUT_PHASES, type PutPhase, type ShardStore } from "../store/shardStore";
import type { AnalyzerClient, ClientVerdict } from "./client";
import { type AnalysisJob, type AnalysisReply, createAnalysis } from "./swAnalysis";

const identity = makeSnapshotIdentity({ repoId: 9, sha: "c".repeat(40), owner: "o", repo: "r" }) as SnapshotIdentity;
const job = (over: Partial<AnalysisJob> = {}): AnalysisJob => ({
  identity,
  language: "typescript",
  files: new Map([["a.ts", Uint8Array.of(1)]]),
  coverage: { complete: true },
  ...over,
});

const complete = (): ClientVerdict => verdictWithRefs({ refs: undefined, refCoverage: undefined });
const partial: ClientVerdict = {
  status: "partial",
  reasons: ["index-partial"],
  shards: [
    { path: "a.ts", bytes: Uint8Array.of(1, 1, 1, 1) },
    { path: "b.ts", bytes: Uint8Array.of(2, 2, 2, 2) },
  ],
  coverage: { indexed: 2, skipped: 0 },
};
const NAMES = ["a.ts", "b.ts"];
const sizeOf = (m: ReadonlyMap<string, Uint8Array>): number => [...m.values()].reduce((n, b) => n + b.byteLength, 0);

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];
const now = (): number => clock++;

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1_000;
  open = [];
});
afterEach(() => {
  for (const s of open) s.close();
});

/** A fresh store handle, as a restarted worker would open. */
async function openHandle(
  budgetBytes = 100_000,
  onPutPhase?: (p: PutPhase) => void | Promise<void>,
): Promise<ShardStore> {
  const s = await openShardStore({ factory, now, budgetBytes, ...(onPutPhase === undefined ? {} : { onPutPhase }) });
  open.push(s);
  return s;
}

async function rawCount(storeName: "manifests" | "shards"): Promise<number> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(DEFAULT_DB_NAME);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  if (!db.objectStoreNames.contains(storeName)) {
    db.close();
    return 0; // the database was never created: nothing was ever written
  }
  const n = await new Promise<number>((res, rej) => {
    const r = db.transaction(storeName).objectStore(storeName).count();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  db.close();
  return n;
}

function keyOf(entry: { key: SnapshotKey } | undefined): SnapshotKey {
  if (entry === undefined) throw new Error("expected a published entry");
  return entry.key;
}

const never = (): Promise<never> => new Promise<never>(() => undefined);

type Wiring = {
  run: ReturnType<typeof createAnalysis>;
  analyzeCalls: () => number;
  cancels: () => number;
};
type Hooks = {
  /** Runs inside the client's analyze, before its verdict. */
  inAnalyze?: () => Promise<void>;
  /** Runs when the store is opened. */
  inOpen?: () => Promise<void>;
  /** Wraps each putSnapshot; `n` counts calls from 1. */
  aroundPut?: (n: number, doPut: () => ReturnType<ShardStore["putSnapshot"]>) => ReturnType<ShardStore["putSnapshot"]>;
  onPutPhase?: (p: PutPhase) => void | Promise<void>;
  budgetBytes?: number;
};

/** One worker's createAnalysis: scripted analyzer client and the real store, with test hooks at each seam. */
function worker(verdict: ClientVerdict, hooks: Hooks = {}, signal?: AbortSignal): Wiring {
  let analyzes = 0;
  let cancels = 0;
  const client: AnalyzerClient = {
    async analyze() {
      analyzes++;
      await hooks.inAnalyze?.();
      return verdict;
    },
    async cancel() {
      cancels++;
      return "acked";
    },
    dispose: () => undefined,
  };
  let puts = 0;
  const run = createAnalysis({
    client: () => client,
    ...(signal === undefined ? {} : { signal }),
    openStore: async () => {
      await hooks.inOpen?.();
      const store = await openHandle(hooks.budgetBytes, hooks.onPutPhase);
      return {
        close: () => store.close(),
        putSnapshot: (k, shards, options) => {
          const doPut = () => store.putSnapshot(k, shards, options);
          return hooks.aroundPut === undefined ? doPut() : hooks.aroundPut(++puts, doPut);
        },
      };
    },
  });
  return { run, analyzeCalls: () => analyzes, cancels: () => cancels };
}

/** Builds a hook set that hangs forever (a kill) at the named seam and reports when it gets there. */
type KillSeam =
  | "analyzing"
  | "store-opening"
  | "before-put"
  | "after-put-committed"
  | `put:${PutPhase}`
  | "between-puts";

function killAt(seam: KillSeam): { hooks: Hooks; reached: Promise<void> } {
  let signal!: () => void;
  const reached = new Promise<void>((r) => {
    signal = r;
  });
  const hang = async (): Promise<never> => {
    signal();
    return never();
  };
  const hooks: Hooks = {};
  if (seam === "analyzing") hooks.inAnalyze = hang;
  if (seam === "store-opening") hooks.inOpen = hang;
  if (seam === "before-put") hooks.aroundPut = async () => hang();
  if (seam === "after-put-committed")
    hooks.aroundPut = async (_n, doPut) => {
      await doPut();
      return hang();
    };
  if (seam === "between-puts")
    hooks.aroundPut = async (n, doPut) => {
      const r = await doPut();
      return n === 1 ? hang() : r;
    };
  if (seam.startsWith("put:")) {
    const phase = seam.slice(4) as PutPhase;
    hooks.onPutPhase = async (p) => {
      if (p !== phase) return;
      signal();
      if (p === "tx1-writing" || p === "tx2-publishing") throw new Error("killed inside a transaction");
      await never();
    };
  }
  return { hooks, reached };
}

/** Which kill points leave a published snapshot behind. Typed on PutPhase: a new put phase fails to compile until it is decided here. */
const PUT_PHASE_PUBLISHES: Record<PutPhase, boolean> = {
  planned: false,
  evicted: false,
  "tx1-writing": false,
  "tx1-committed": false,
  "tx2-publishing": false,
  published: true,
};

async function visibleNames(store: ShardStore, key: SnapshotKey, acceptPartial = false): Promise<string[]> {
  const out: string[] = [];
  for (const n of NAMES) if ((await store.getShard(key, n, { acceptPartial })).ok) out.push(n);
  return out;
}

const BYTES_A = Uint8Array.of(1, 1, 1, 1);
const BYTES_B = Uint8Array.of(2, 2, 2, 2);

async function expectWholeComplete(store: ShardStore): Promise<void> {
  const entries = await store.list({ includePartial: true });
  expect(entries).toHaveLength(1);
  const [entry] = entries;
  expect(entry?.completeness).toBe("complete");
  expect(entry?.shardCount).toBe(2);
  const key = keyOf(entry);
  expect(await visibleNames(store, key)).toEqual(NAMES);
  const a = await store.getShard(key, "a.ts");
  const b = await store.getShard(key, "b.ts");
  expect(a.ok && Array.from(a.bytes)).toEqual(Array.from(BYTES_A));
  expect(b.ok && Array.from(b.bytes)).toEqual(Array.from(BYTES_B));
  expect(await store.totalBytes()).toBe(
    sizeOf(
      new Map([
        ["a.ts", BYTES_A],
        ["b.ts", BYTES_B],
      ]),
    ),
  );
}

/** Everything a reader may ask for under the target key, with no sweep: absent, or whole. Returns whether it is published. */
async function probe(): Promise<{ published: boolean; reader: ShardStore }> {
  const reader = await openHandle();
  const entries = await reader.list({ includePartial: true });
  if (entries.length === 0) {
    return { published: false, reader };
  }
  expect(entries).toHaveLength(1);
  return { published: true, reader };
}

const kills: KillSeam[] = [
  "analyzing",
  "store-opening",
  "before-put",
  ...PUT_PHASES.map((p): KillSeam => `put:${p}`),
  "after-put-committed",
];

describe("a worker killed anywhere between the analyzer and the published snapshot", () => {
  it.each(kills)(
    "kill at %s: nothing partial is served, and the restarted worker republishes one whole snapshot",
    async (seam) => {
      const { hooks, reached } = killAt(seam);
      const w1 = worker(complete(), hooks);
      void w1.run(job()); // abandoned: the worker is gone
      await reached;

      // Worker 1 is dead; the next start reads with a fresh handle and no sweep.
      const { published, reader } = await probe();
      const expectPublished =
        seam === "after-put-committed" || (seam.startsWith("put:") && PUT_PHASE_PUBLISHES[seam.slice(4) as PutPhase]);
      expect(published).toBe(expectPublished);
      if (published) await expectWholeComplete(reader);
      else {
        expect(await reader.totalBytes()).toBe(0);
        // Residue of an interrupted put may exist as a writing record; it must be invisible to every read path.
        expect(await reader.list({ includePartial: true })).toEqual([]);
      }

      // Restart: a fresh worker analyzes again and publishes. Exactly one snapshot, byte-exact, nothing duplicated.
      const w2 = worker(complete());
      const reply = await w2.run(job());
      expect(reply).toEqual({ status: "complete", indexed: 2, skipped: 0, cached: true });
      expect(w2.analyzeCalls()).toBe(1);
      await expectWholeComplete(await openHandle());
      expect(await rawCount("manifests")).toBe(1);
      expect(await rawCount("shards")).toBe(2);

      // A third run of the same snapshot is a no-op in the store (dedupe), not a second copy.
      const reply3 = await worker(complete()).run(job());
      expect(reply3).toMatchObject({ status: "complete", cached: true });
      expect(await rawCount("shards")).toBe(2);
    },
  );

  it("a kill inside a transaction is a rollback the worker survives: the answer is still complete, but cached is false", async () => {
    // Negative control for the suite above: the throw seams are rolled back, not hung, so the reply must say the index was not kept.
    const { hooks } = killAt("put:tx2-publishing");
    const reply: AnalysisReply = await worker(complete(), hooks).run(job());
    expect(reply).toEqual({ status: "complete", indexed: 2, skipped: 0, cached: false });
    expect(await (await openHandle()).list({ includePartial: true })).toEqual([]);
  });

  it("every put phase is decided in PUT_PHASE_PUBLISHES and exercised above", () => {
    expect(Object.keys(PUT_PHASE_PUBLISHES).sort()).toEqual([...PUT_PHASES].sort());
    expect(kills.filter((k) => k.startsWith("put:")).length).toBe(PUT_PHASES.length);
  });
});

describe("a killed partial publish is never served as complete, and a later complete verdict replaces it", () => {
  it.each(PUT_PHASES)("kill at put phase %s", async (phase) => {
    const { hooks, reached } = killAt(`put:${phase}`);
    void worker(partial, hooks).run(job({ coverage: { complete: false } }));
    await reached;

    const reader = await openHandle();
    // Default policy: a partial entry is invisible, whatever the phase.
    expect(await reader.list()).toEqual([]);
    const entries = await reader.list({ includePartial: true });
    if (PUT_PHASE_PUBLISHES[phase]) {
      expect(entries).toHaveLength(1);
      expect(entries[0]?.completeness).toBe("partial");
      const key = keyOf(entries[0]);
      expect(await visibleNames(reader, key)).toEqual([]);
      expect(await visibleNames(reader, key, true)).toEqual(NAMES);
    } else {
      expect(entries).toEqual([]);
    }

    // The restarted worker finishes the analysis: complete replaces the partial entry.
    const reply = await worker(complete()).run(job());
    expect(reply).toMatchObject({ status: "complete", cached: true });
    await expectWholeComplete(await openHandle());
    expect(await rawCount("manifests")).toBe(1);
    expect(await rawCount("shards")).toBe(2);
  });

  it("a worker killed after a complete publish is not downgraded by a restarted worker that only reaches partial", async () => {
    const { hooks, reached } = killAt("after-put-committed");
    void worker(complete(), hooks).run(job());
    await reached;
    const reply = await worker(partial).run(job({ coverage: { complete: false } }));
    expect(reply).toMatchObject({ status: "partial" });
    await expectWholeComplete(await openHandle());
  });
});

describe("a kill between the full publish and its refs-withheld retry", () => {
  const bigRefs = (): Extract<ClientVerdict, { status: "complete" }> => {
    const users = Array.from({ length: 40 }, (_, i) => `u${String(i).padStart(2, "0")}.ts`);
    return verdictWithRefs({ refs: [{ path: "a.ts", bytes: refShardOf("a.ts", users) }] });
  };
  const budgetBetween = (v: ReturnType<typeof bigRefs>): number => {
    const built = buildSnapshotShards(v);
    return sizeOf(built.withheld) + Math.floor((sizeOf(built.shards) - sizeOf(built.withheld)) / 2);
  };

  it("the refused first put leaves nothing visible; the restart publishes CBXS plus the omitted record", async () => {
    const v = bigRefs();
    const budgetBytes = budgetBetween(v);
    const { hooks, reached } = killAt("between-puts");
    void worker(v, { ...hooks, budgetBytes }).run(job());
    await reached; // the first put was refused over budget; the retry never ran

    const reader = await openHandle(budgetBytes);
    expect(await reader.list({ includePartial: true })).toEqual([]);
    expect(await reader.totalBytes()).toBe(0);

    const reply = await worker(v, { budgetBytes }).run(job());
    expect(reply).toMatchObject({ status: "complete", cached: true });
    const after = await openHandle(budgetBytes);
    const [entry] = await after.list();
    expect(entry).toBeDefined();
    const cov = await after.getShard(keyOf(entry), REF_COVERAGE_NAME);
    expect(cov.ok && decodeCoverage(cov.bytes)).toMatchObject({ omitted: "over-budget", symbols: 0 });
    expect(await visibleNames(after, keyOf(entry))).toEqual(NAMES);
    expect(await rawCount("manifests")).toBe(1);
  });
});

describe("cancel at a boundary of the analysis path", () => {
  it("an abort while the analyzer runs cancels the client, opens no store and publishes nothing; the next run is clean", async () => {
    const ac = new AbortController();
    let release!: () => void;
    const started = new Promise<void>((r) => {
      release = r;
    });
    const w = worker(
      complete(),
      {
        inAnalyze: () => {
          release();
          return never();
        },
      },
      ac.signal,
    );
    void w.run(job());
    await started;
    ac.abort();
    expect(w.cancels()).toBe(1);

    expect(await (await openHandle()).list({ includePartial: true })).toEqual([]);
    expect(await rawCount("manifests")).toBe(0);
    expect(await rawCount("shards")).toBe(0);

    const reply = await worker(complete()).run(job());
    expect(reply).toMatchObject({ status: "complete", cached: true });
    await expectWholeComplete(await openHandle());
  });

  it("an abort that arrives before the analyzer starts answers cancelled without sending the job or opening the store", async () => {
    const ac = new AbortController();
    ac.abort();
    const open = vi.fn();
    const w = worker(complete(), { inOpen: async () => void open() }, ac.signal);
    expect(await w.run(job())).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(w.analyzeCalls()).toBe(0);
    expect(open).not.toHaveBeenCalled();
    expect(await rawCount("manifests")).toBe(0);
  });

  it.each(PUT_PHASES)(
    "an abort that lands at put phase %s cannot tear the snapshot: it is published whole or not at all",
    async (phase) => {
      const ac = new AbortController();
      const hooks: Hooks = {
        onPutPhase: (p) => {
          if (p === phase) ac.abort();
        },
      };
      const w = worker(complete(), hooks, ac.signal);
      const reply = await w.run(job());
      expect(reply).toMatchObject({ status: "complete", cached: true });
      expect(w.cancels()).toBe(0); // the analyzer had already answered: there is nothing left to cancel
      await expectWholeComplete(await openHandle());
      expect(await rawCount("manifests")).toBe(1);
    },
  );
});
