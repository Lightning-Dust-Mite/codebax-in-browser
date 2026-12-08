// Overhead and call-count harness for the service-worker lookup path (CIB-24, plan item P10; founder P3-5: cold resolution, indexed
// navigation, first-page usages and pagination are measured SEPARATELY). Real handlers (handleShardQuery, handleUsagesQuery), real route
// bound, ref memo, tip coalescer, call budget and fake-indexeddb store; the GitHub API is a FAKE that only counts calls.
//
// Asserted (deterministic on any runner): fake-API calls per method, decode passes (spies on decodeShard and decodeRefShard), store
// opens and reads, and clock reads of the injected clock. NOT asserted: any wall-clock time. `wallMs` in the printed report comes from
// performance.now() in Node and is INFORMATIONAL only; it is NOT a real-browser measurement and says nothing about real GitHub latency.
//
// These are regression guards on ADR-0013 behaviour: a branch tip is read fresh for every request (no tip cache), and a usages page is
// recomputed per request (no client cache of pages). The ONE thing remembered is the decoded immutable shard under its exact snapshot
// key (decodedCache.ts, CIB-24): it removes repeat decode passes only; store opens, lists and byte reads still happen on every request. A change that makes a number below drop is a product change and must update the
// ADR and this table together; a change that makes one rise is a regression.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  countingApi,
  countingClock,
  countingStore,
  createReport,
  type ReportRow,
  settle,
} from "../../tests/support/latencyHarness";
import { coverageOf } from "../../tests/support/refFixtures";
import { TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, decodeShard, encodeShard, lookup } from "../defShard";
import { decodeShardData, parseShardReply, type ShardReply } from "../messages";
import type { Head } from "../refResolver";
import { decodeRefShard, encodeRefShard } from "../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { encodeCoverage, REF_COVERAGE_NAME, refShardName } from "../store/refBundle";
import { openShardStore } from "../store/shardStore";
import { parseUsagesReply, USAGES_PAGE_SIZE, type UsagesReply } from "../usagesMessages";
import { createCallBudget } from "./callBudget";
import { createDecodedCache } from "./decodedCache";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";
import { handleUsagesQuery, type UsagesQueryDeps } from "./usagesQuery";

vi.mock("../defShard", async (original) => {
  const actual = await original<typeof import("../defShard")>();
  return { ...actual, decodeShard: vi.fn(actual.decodeShard) };
});
vi.mock("../refShard", async (original) => {
  const actual = await original<typeof import("../refShard")>();
  return { ...actual, decodeRefShard: vi.fn(actual.decodeRefShard) };
});

const SHA = "a".repeat(40);
const ID = "ext-id";
const MAIN: Head[] = [{ name: "main", sha: SHA }];
const BRANCH = "https://github.com/o/r/blob/main/src/x.ts";
const OTHER_FILE = "https://github.com/o/r/blob/main/src/y.ts";
const BY_SHA = `https://github.com/o/r/blob/${SHA}/src/x.ts`;
const USAGE_ROWS = 3 * USAGES_PAGE_SIZE + 5;
const WINDOW_MS = 61_000; // past the 60 s memo windows
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };

const sender = (url: string, tab: number) => ({ id: ID, url, frameId: 0, tab: { id: tab } });
const shardMsg = (href: string) => ({ kind: "shard", href, observed: SHA });
const usagesMsg = (page: number) => ({
  kind: "usages",
  href: BRANCH,
  observed: SHA,
  path: "src/x.ts",
  line: 1,
  start: 0,
  page,
});

function shardFor(path: string, n: number): Uint8Array {
  const occ = new Uint32Array(3 * n);
  const targets = new Uint32Array(3 * n);
  for (let i = 0; i < n; i++) {
    occ.set([i + 1, 0, 1], 3 * i);
    targets.set([0, 1, 0], 3 * i);
  }
  const shard: DefShard = { paths: [path], occ, targets, flags: new Uint8Array(n) };
  return encodeShard(shard);
}

const key: SnapshotKey = {
  host: "github.com",
  repoId: 42,
  sha: SHA,
  configFingerprint: "fp-1",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
};

let factory: IDBFactory;
const report = createReport("CIB-24 service-worker lookup path: deterministic counters per scenario");

async function seed(): Promise<void> {
  const refs = encodeRefShard({
    paths: ["src/x.ts", "src/u.ts"],
    syms: Uint32Array.from([1, 0, USAGE_ROWS]),
    symFlags: Uint8Array.from([0]),
    rows: Uint32Array.from(Array.from({ length: USAGE_ROWS }, (_, i) => [1, i + 1, 2, 5]).flat()),
  });
  const shards = new Map<string, Uint8Array>([
    ["src/x.ts", shardFor("src/x.ts", 50)],
    ["src/y.ts", shardFor("src/y.ts", 5)],
    [refShardName("src/x.ts"), refs],
    [REF_COVERAGE_NAME, encodeCoverage(coverageOf())],
  ]);
  const store = await openShardStore({ factory });
  expect((await store.putSnapshot(key, shards)).ok).toBe(true);
  store.close();
}

function world(heads: Head[] = MAIN, isCommit = false) {
  const clock = countingClock();
  const api = countingApi(heads, isCommit);
  const store = countingStore(() => openShardStore({ factory }));
  const decoded = createDecodedCache();
  const deps: UsagesQueryDeps = {
    createApi: () => api,
    openStore: store.openStore,
    runtimeId: ID,
    bound: createRouteBound({ now: clock.now }),
    refMemo: createRefMemo({ now: clock.now }),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    decoded,
  };
  return { clock, api, store, deps, decoded };
}
type World = ReturnType<typeof world>;

const counters = (w: World) => ({
  repoId: w.api.calls.repoId,
  heads: w.api.calls.matchingHeads,
  tags: w.api.calls.matchingTags,
  isCommit: w.api.calls.isCommit,
  opens: w.store.ops.opens,
  lists: w.store.ops.lists,
  getShards: w.store.ops.getShards,
  closes: w.store.ops.closes,
  decodeShard: vi.mocked(decodeShard).mock.calls.length,
  decodeRefShard: vi.mocked(decodeRefShard).mock.calls.length,
  clockReads: w.clock.reads(),
});
type Counters = ReturnType<typeof counters>;
const diff = (a: Counters, b: Counters): Counters =>
  Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v - a[k as keyof Counters]])) as Counters;
const apiTotal = (c: Counters): number => c.repoId + c.heads + c.tags + c.isCommit;

/** Runs `run`, records one report row, and returns what the scenario spent. */
async function measure(w: World, scenario: string, run: () => Promise<unknown>): Promise<Counters> {
  const before = counters(w);
  const { wallMs } = await report.timed(run);
  const spent = diff(before, counters(w));
  report.add({ scenario, apiCalls: apiTotal(spent), ...spent, wallMs } as ReportRow);
  return spent;
}

const shardOf = (w: World, href: string, tab = 1): Promise<ShardReply> =>
  handleShardQuery(w.deps, shardMsg(href), sender(href, tab));
const usagesOf = async (w: World, page: number, tab = 1): Promise<UsagesReply> => {
  const reply = await handleUsagesQuery(w.deps, usagesMsg(page), sender(BRANCH, tab));
  expect(parseUsagesReply(reply)).not.toBeNull();
  return reply;
};

beforeEach(async () => {
  factory = new IDBFactory();
  vi.mocked(decodeShard).mockClear();
  vi.mocked(decodeRefShard).mockClear();
  await seed();
  vi.mocked(decodeShard).mockClear(); // seeding is not part of any scenario
  vi.mocked(decodeRefShard).mockClear();
});
afterAll(() => report.print());

describe("cold resolution (ref -> sha)", () => {
  it("a cold branch URL spends the documented 3 calls and one shard decode", async () => {
    const w = world();
    const spent = await measure(w, "cold branch", async () => {
      expect(await shardOf(w, BRANCH)).toMatchObject({ ok: true, status: "indexed", sha: SHA });
    });
    expect([spent.repoId, spent.heads, spent.tags, spent.isCommit]).toEqual([1, 1, 1, 0]); // id, branch list, tag list
    expect([spent.opens, spent.lists, spent.getShards, spent.closes]).toEqual([1, 1, 1, 1]);
    expect(spent.decodeShard).toBe(1);
    expect(spent.clockReads).toBeLessThanOrEqual(4); // bound and ref memo each read the clock a constant number of times
  });

  it("a commit-SHA URL spends the documented 4 calls, then 0 in the same tab inside the window", async () => {
    const w = world([], true);
    const first = await measure(w, "cold sha url", async () => {
      expect(await shardOf(w, BY_SHA)).toMatchObject({ ok: true, status: "indexed" });
    });
    expect([first.repoId, first.heads, first.tags, first.isCommit]).toEqual([1, 1, 1, 1]);
    const again = await measure(w, "sha url, same tab, memoised", () => shardOf(w, BY_SHA));
    expect(apiTotal(again)).toBe(0);
    const other = await measure(w, "sha url, other tab", () => shardOf(w, BY_SHA, 2));
    expect(apiTotal(other)).toBe(3); // another tab, same repository: the remembered repository id is reused (CIB-143), heads, tags and isCommit are not
  });

  it("4 simultaneous cold tabs share ONE id read, ONE branch-list read and ONE tag read (CIB-24)", async () => {
    const w = world();
    w.api.hold();
    const spent = await measure(w, "cold branch, 4 concurrent tabs", async () => {
      const all = [1, 2, 3, 4].map((tab) => shardOf(w, BRANCH, tab));
      await settle(); // every request has reached the held branch-list read
      expect(w.api.calls.matchingHeads).toBe(1);
      w.api.release();
      for (const reply of await Promise.all(all)) expect(reply).toMatchObject({ ok: true, status: "indexed" });
    });
    // Deliberate table update (CIB-24, founder P3-5): was [1, 4, 4] (2N + 1 calls); now 3 calls for any N. The tip is still read fresh
    // by every request that arrives after a read began, and no result is reused after it settled.
    expect([spent.heads, spent.repoId, spent.tags]).toEqual([1, 1, 1]);
  });

  it("past the memo window a branch is cold again (3 calls); inside it the id and tags are reused", async () => {
    const w = world();
    await shardOf(w, BRANCH);
    w.clock.advance(WINDOW_MS);
    const spent = await measure(w, "cold again after window", () => shardOf(w, BRANCH));
    expect([spent.repoId, spent.heads, spent.tags]).toEqual([1, 1, 1]);
  });
});

describe("indexed navigation (warm path)", () => {
  it("a warm navigation spends exactly 1 call (the fresh branch tip) and re-reads the store; a file decodes once (CIB-24 cache)", async () => {
    const w = world();
    await shardOf(w, BRANCH); // cold: decodes src/x.ts
    const decoded: number[] = [];
    for (const href of [BRANCH, OTHER_FILE, BRANCH, OTHER_FILE, BRANCH]) {
      const spent = await measure(w, "warm navigation", async () => {
        expect(await shardOf(w, href)).toMatchObject({ ok: true, status: "indexed" });
      });
      expect([spent.repoId, spent.heads, spent.tags, spent.isCommit]).toEqual([0, 1, 0, 0]);
      expect([spent.opens, spent.lists, spent.getShards, spent.closes]).toEqual([1, 1, 1, 1]);
      decoded.push(spent.decodeShard);
    }
    // Deliberate table update (CIB-24): was 1 decode per navigation. Now only the first visit of src/y.ts decodes; the bytes are still
    // read from the store every time (getShards stays 1 per navigation, asserted above).
    expect(decoded).toEqual([0, 1, 0, 0, 0]);
    expect(w.api.total()).toBe(3 + 5); // cold 3, then one tip read per navigation: there is NO tip cache (ADR-0013)
  });

  it("requests that overlap an in-flight tip read wait for ONE follow-up read: 3 requests cost 2 reads, never 1 stale", async () => {
    const w = world();
    await shardOf(w, BRANCH, 9); // primes the id and tag memo
    w.api.hold();
    const spent = await measure(w, "warm, 1 in flight + 2 late arrivals", async () => {
      const first = shardOf(w, BRANCH, 1);
      await settle(); // its read is in flight
      const late = [shardOf(w, BRANCH, 2), shardOf(w, BRANCH, 3)];
      await settle();
      w.api.release();
      for (const reply of await Promise.all([first, ...late])) expect(reply).toMatchObject({ status: "indexed" });
    });
    expect([spent.heads, spent.repoId, spent.tags]).toEqual([2, 0, 0]);
  });

  it("the client decodes an index once and answers every later lookup with 0 further decode passes", async () => {
    const w = world();
    const reply = await shardOf(w, BRANCH);
    const parsed = parseShardReply(reply);
    if (parsed === null || !parsed.ok || parsed.status !== "indexed") throw new Error("expected an indexed reply");
    const bytes = decodeShardData(parsed);
    expect(bytes).not.toBeNull();
    vi.mocked(decodeShard).mockClear();
    let hits = 0;
    const spent = await measure(w, "client decode once + 50 lookups", async () => {
      const decoded = decodeShard(bytes as Uint8Array, parsed.path);
      if (!decoded.ok) throw new Error("decode failed");
      for (let line = 1; line <= 50; line++) if (lookup(decoded.shard, line, 0) !== null) hits++;
    });
    expect(hits).toBe(50);
    expect(spent.decodeShard).toBe(1);
    expect(apiTotal(spent)).toBe(0);
  });
});

describe("first-page usages and pagination", () => {
  it("cold first page: 3 calls, one CBXR decode, one page of rows", async () => {
    const w = world();
    const spent = await measure(w, "usages page 0, cold", async () => {
      const reply = await usagesOf(w, 0);
      expect(reply).toMatchObject({ ok: true, status: "usages", total: USAGE_ROWS, page: 0 });
    });
    expect([spent.repoId, spent.heads, spent.tags]).toEqual([1, 1, 1]);
    expect([spent.lists, spent.getShards]).toEqual([1, 2]); // the declaring CBXR and the coverage record
    expect([spent.decodeRefShard, spent.decodeShard]).toEqual([1, 0]);
  });

  it("every page costs 1 call and 2 store reads and recomputes its rows (no page cache); the CBXR decodes once (CIB-24)", async () => {
    const w = world();
    await usagesOf(w, 0); // cold: the ONE CBXR decode of this snapshot and file
    const pages = Math.ceil(USAGE_ROWS / USAGES_PAGE_SIZE);
    let rows = 0;
    for (let page = 0; page < pages; page++) {
      const spent = await measure(w, `usages page ${page}, warm`, async () => {
        const reply = await usagesOf(w, page);
        if (!reply.ok || reply.status !== "usages") throw new Error("expected usages");
        expect(reply.total).toBe(USAGE_ROWS);
        expect(reply.rows.length).toBe(Math.min(USAGES_PAGE_SIZE, USAGE_ROWS - page * USAGES_PAGE_SIZE));
        rows += reply.rows.length;
      });
      expect([spent.repoId, spent.heads, spent.tags]).toEqual([0, 1, 0]);
      // Deliberate table update (CIB-24): was [2, 1] per page (pages 0-3 = 4 decodes). Reads of the CBXR and the coverage record stay 2.
      expect([spent.getShards, spent.decodeRefShard]).toEqual([2, 0]);
      expect([spent.opens, spent.lists, spent.closes]).toEqual([1, 1, 1]);
    }
    expect(rows).toBe(USAGE_ROWS);
    expect(vi.mocked(decodeRefShard).mock.calls.length).toBe(1); // cold page plus pages 0-3
    expect(w.decoded.stats().entries).toBe(1);
  });
});

describe("the decoded cache never answers before identity is checked (ADR-0013, CIB-24)", () => {
  it("a stale hint is refused with the cache warm, and a moved tip is refused even though the old snapshot is cached", async () => {
    const w = world();
    await usagesOf(w, 0); // warms the CBXR entry for SHA
    const decodesBefore = vi.mocked(decodeRefShard).mock.calls.length;
    const wrong = await handleUsagesQuery(w.deps, { ...usagesMsg(0), observed: "b".repeat(40) }, sender(BRANCH, 1));
    expect(wrong).toEqual({ ok: false, reason: "stale" });
    // A second worker view of the same store and the SAME cache, whose fresh tip read now says the branch moved on.
    const later = world([{ name: "main", sha: "c".repeat(40) }]);
    const moved = await handleUsagesQuery({ ...later.deps, decoded: w.decoded }, usagesMsg(0), sender(BRANCH, 1));
    expect(moved).toEqual({ ok: false, reason: "stale" });
    expect(vi.mocked(decodeRefShard).mock.calls.length).toBe(decodesBefore);
  });

  it("every request still reads the tip once: 5 pages spend 5 head reads with the cache warm", async () => {
    const w = world();
    await usagesOf(w, 0);
    const before = w.api.calls.matchingHeads;
    for (let page = 0; page < 4; page++) await usagesOf(w, page);
    expect(w.api.calls.matchingHeads - before).toBe(4);
  });
});

describe("shard path and read-only contract (CIB-24)", () => {
  it("a shard request with a warm cache refuses a stale hint and a moved tip before any decode", async () => {
    const w = world();
    expect(await shardOf(w, BRANCH)).toMatchObject({ ok: true, status: "indexed" }); // warms src/x.ts
    const decodes = vi.mocked(decodeShard).mock.calls.length;
    const wrong = await handleShardQuery(w.deps, { ...shardMsg(BRANCH), observed: "b".repeat(40) }, sender(BRANCH, 1));
    expect(wrong).toEqual({ ok: false, reason: "stale" });
    const later = world([{ name: "main", sha: "c".repeat(40) }]);
    const moved = await handleShardQuery({ ...later.deps, decoded: w.decoded }, shardMsg(BRANCH), sender(BRANCH, 1));
    expect(moved).toEqual({ ok: false, reason: "stale" });
    expect(vi.mocked(decodeShard).mock.calls.length).toBe(decodes);
  });

  it("many reads leave the cached CBXR equal to a fresh decode (callers do not mutate it)", async () => {
    const w = world();
    for (let page = 0; page < 4; page++) await usagesOf(w, page);
    const store = await openShardStore({ factory });
    const got = await store.getShard(key, refShardName("src/x.ts"));
    store.close();
    if (!got.ok) throw new Error("expected the CBXR");
    const run = () => decodeRefShard(got.bytes, "src/x.ts");
    const cached = w.decoded.decode("ref", key, refShardName("src/x.ts"), got.bytes, run);
    const fresh = run();
    expect(cached.ok && fresh.ok).toBe(true);
    if (cached.ok && fresh.ok) expect(cached.shard).toEqual(fresh.shard);
  });
});
