import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { coverageOf } from "../../tests/support/refFixtures";
import { PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import type { RefCoverage } from "../analyzer/refCoverage";
import type { ApiResult, GithubApi, Head } from "../refResolver";
import { encodeRefShard, SYM_PARTIAL } from "../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { encodeCoverage, REF_COVERAGE_NAME, refShardName } from "../store/refBundle";
import { openShardStore } from "../store/shardStore";
import { parseUsagesReply, USAGES_PAGE_SIZE } from "../usagesMessages";
import { createCacheStats } from "./cacheStats";
import { createCallBudget } from "./callBudget";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { createTipCoalescer } from "./tipReads";
import { handleUsagesQuery, type UsagesQueryDeps } from "./usagesQuery";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ID = "ext-id";
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const DECL = "src/x.ts";
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: { id: 1 } });
const req = (over: Record<string, unknown> = {}) => ({
  kind: "usages",
  href: PAGE,
  observed: SHA_A,
  path: DECL,
  line: 1,
  start: 0,
  page: 0,
  ...over,
});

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

/** A CBXR for `DECL` with one symbol at 1:0 and `n` rows in `src/u.ts` (lines 1..n). */
function refsWith(n: number, partial = false, declaring = DECL, user = "src/u.ts"): Uint8Array {
  return encodeRefShard({
    paths: n === 0 ? [declaring] : [declaring, user],
    syms: Uint32Array.from([1, 0, n]),
    symFlags: Uint8Array.from([partial ? SYM_PARTIAL : 0]),
    rows: Uint32Array.from(Array.from({ length: n }, (_, i) => [1, i + 1, 2, 5]).flat()),
  });
}

type Fake = { heads?: Head[]; commit?: boolean; repoId?: ApiResult<number> };
function api(f: Fake = {}): GithubApi & { calls: number } {
  const self = {
    calls: 0,
    hit<T>(v: T): T {
      self.calls++;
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
    pin: () => undefined,
  };
  return self;
}

const MAIN: Fake = { heads: [{ name: "main", sha: SHA_A }] };
let factory: IDBFactory;

type Seed = {
  decl?: string;
  user?: string;
  n?: number;
  partial?: boolean;
  coverage?: RefCoverage | null;
  refs?: boolean;
  key?: SnapshotKey;
};
/** A complete snapshot: CBXS of the declaring file, its CBXR and the coverage record (each optional). */
async function seed(s: Seed = {}): Promise<void> {
  const decl = s.decl ?? DECL;
  const shards = new Map<string, Uint8Array>([[decl, Uint8Array.of(1)]]);
  if (s.refs !== false) shards.set(refShardName(decl), refsWith(s.n ?? 3, s.partial === true, decl, s.user));
  if (s.coverage !== null) shards.set(REF_COVERAGE_NAME, encodeCoverage(s.coverage ?? coverageOf()));
  const store = await openShardStore({ factory });
  expect((await store.putSnapshot(s.key ?? keyOf(), shards)).ok).toBe(true);
  store.close();
}

function deps(f: Fake = MAIN, over: Partial<UsagesQueryDeps> = {}): UsagesQueryDeps & { api: ReturnType<typeof api> } {
  const a = api(f);
  return {
    api: a,
    createApi: () => a,
    openStore: () => openShardStore({ factory }),
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    ...over,
  };
}

async function ask(d: UsagesQueryDeps, over: Record<string, unknown> = {}) {
  const reply = await handleUsagesQuery(d, req(over), sender(typeof over.href === "string" ? over.href : PAGE));
  expect(parseUsagesReply(reply), JSON.stringify(reply)).not.toBeNull(); // every reply is one the client parser accepts
  return reply;
}

beforeEach(() => {
  factory = new IDBFactory();
});

describe("handleUsagesQuery: rows and paging", () => {
  it("answers the usages of the symbol, echoing the commit sha and the declaring path", async () => {
    await seed({ n: 3 });
    const reply = await ask(deps());
    expect(reply).toEqual({
      ok: true,
      status: "usages",
      sha: SHA_A,
      path: DECL,
      state: "usages",
      total: 3,
      page: 0,
      rows: [1, 2, 3].map((line) => ({ path: "src/u.ts", line, start: 2, end: 5 })),
    });
  });

  it("caps a page at 20 rows and covers 0, 20 and 21 rows and the last page", async () => {
    const lines = async (n: number, page: number) => {
      factory = new IDBFactory();
      await seed({ n });
      const r = await ask(deps(), { page });
      if (!r.ok || r.status !== "usages") throw new Error(JSON.stringify(r));
      return { state: r.state, total: r.total, lines: r.rows.map((x) => x.line) };
    };
    expect(USAGES_PAGE_SIZE).toBe(20);
    expect(await lines(0, 0)).toEqual({ state: "none", total: 0, lines: [] });
    expect((await lines(20, 0)).lines).toHaveLength(20);
    expect(await lines(20, 1)).toMatchObject({ total: 20, lines: [] });
    const first = await lines(21, 0);
    expect(first.lines).toEqual(Array.from({ length: 20 }, (_, i) => i + 1)); // never more than a page
    expect(await lines(21, 1)).toMatchObject({ total: 21, lines: [21] });
    expect(await lines(21, 2)).toMatchObject({ total: 21, lines: [] });
    expect(await lines(45, 2)).toMatchObject({ lines: [41, 42, 43, 44, 45] });
  });
});

describe("handleUsagesQuery: the page file is not the declaring file", () => {
  it("reads the CBXR of the requested path, picks the analyzer from it and echoes it, whatever file the page shows", async () => {
    await seed({ n: 2 });
    const readme = "https://github.com/o/r/blob/main/docs/README.md";
    const reply = await ask(deps(), { href: readme });
    expect(reply).toMatchObject({ ok: true, status: "usages", sha: SHA_A, path: DECL, total: 2 });
  });
});

describe("handleUsagesQuery: analyzer and wire guard", () => {
  it("answers a Python declaring file from the Python snapshot only when Python is enabled", async () => {
    await seed({ decl: "src/p.py", key: keyOf({ analyzer: { ...PY_ANALYZER } }), n: 2 });
    const on = await ask(deps(MAIN, { pythonEnabled: true }), { path: "src/p.py" });
    expect(on).toMatchObject({ ok: true, status: "usages", path: "src/p.py", total: 2 });
    expect(await ask(deps(), { path: "src/p.py" })).toEqual({ ok: false, reason: "unsupported-language" });
  });

  it("answers unavailable, not a reply its client would refuse, when a stored row path is not a safe path", async () => {
    await seed({ user: "src/a\u0001b.ts", n: 1 });
    const reply = await handleUsagesQuery(deps(), req(), sender()); // not through `ask`: no pre-validation
    expect(reply).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("handleUsagesQuery: state is computed in the worker (ADR-0012 section 5a)", () => {
  const state = async (s: Seed, over: Record<string, unknown> = {}) => {
    factory = new IDBFactory();
    await seed(s);
    const r = await ask(deps(), over);
    if (!r.ok || r.status !== "usages") throw new Error(JSON.stringify(r));
    return r;
  };

  it("is none only for an empty symbol with coverage that has no abstentions or multi-declarations", async () => {
    expect(await state({ n: 0 })).toMatchObject({ state: "none", total: 0, rows: [] });
    expect((await state({ n: 0, coverage: coverageOf({ abstained: 1 }) })).state).toBe("unknown");
    expect((await state({ n: 0, coverage: coverageOf({ multi: 1 }) })).state).toBe("unknown");
    expect((await state({ n: 0, coverage: coverageOf({ omitted: "over-budget" }) })).state).toBe("unknown");
  });

  it("is unknown, never none, when coverage is absent or corrupt, the shard is absent or the symbol is not declared there", async () => {
    expect((await state({ n: 0, coverage: null })).state).toBe("unknown");
    expect((await state({ n: 0, refs: false })).state).toBe("unknown");
    expect((await state({ n: 0 }, { line: 9 })).state).toBe("unknown"); // no symbol at 9:0
    factory = new IDBFactory();
    const store = await openShardStore({ factory });
    await store.putSnapshot(
      keyOf(),
      new Map([
        [DECL, Uint8Array.of(1)],
        [refShardName(DECL), refsWith(0)],
        [REF_COVERAGE_NAME, Uint8Array.of(123, 125)], // "{}": not a valid record
      ]),
    );
    store.close();
    expect(await ask(deps())).toMatchObject({ state: "unknown" });
  });

  it("is partial for a SYM_PARTIAL symbol, for rows without coverage and for rows beside abstentions, and keeps the rows", async () => {
    expect(await state({ n: 2, partial: true })).toMatchObject({ state: "partial", total: 2 });
    expect(await state({ n: 2, coverage: null })).toMatchObject({ state: "partial", total: 2 });
    expect(await state({ n: 2, coverage: coverageOf({ abstained: 3 }) })).toMatchObject({ state: "partial", total: 2 });
  });

  it("pages the edges: the last page index, past the end of a partial symbol, and exactly one full partial page", async () => {
    expect(await state({ n: 3 }, { page: 4095 })).toMatchObject({ state: "usages", total: 3, page: 4095, rows: [] });
    const full = await state({ n: 20, partial: true });
    expect(full).toMatchObject({ state: "partial", total: 20 });
    expect(full.rows).toHaveLength(20);
    expect(await state({ n: 20, partial: true }, { page: 1 })).toMatchObject({ state: "partial", total: 20, rows: [] });
    expect(await state({ n: 21, partial: true }, { page: 2 })).toMatchObject({ state: "partial", total: 21, rows: [] });
  });

  it("sends no rows and no count when the state is unknown, even if the shard holds rows (omitted set)", async () => {
    const r = await state({ n: 4, coverage: coverageOf({ omitted: "derivation-failed" }) });
    expect(r).toMatchObject({ state: "unknown", total: 0, rows: [] });
  });
});

describe("handleUsagesQuery: identity (ADR-0013)", () => {
  it("a missing hint is identity-unverifiable with 0 API calls and no store open", async () => {
    await seed();
    const d = deps();
    const open = vi.spyOn(d, "openStore");
    const { observed: _o, ...unhinted } = req();
    expect(await handleUsagesQuery(d, unhinted, sender())).toEqual({ ok: false, reason: "identity-unverifiable" });
    expect(d.api.calls).toBe(0);
    expect(open).not.toHaveBeenCalled();
    // an unhinted request that is also malformed is bad-href, and an unhinted one from a wrong sender is forbidden
    expect(await handleUsagesQuery(d, { ...unhinted, line: 0 }, sender())).toEqual({ ok: false, reason: "bad-href" });
    expect(await handleUsagesQuery(d, unhinted, { ...sender(), id: "other" })).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });

  it("a forged hint for an older commit is stale against the fresh tip, even with a snapshot of that commit", async () => {
    await seed({ key: keyOf({ sha: SHA_A }) });
    const d = deps({ heads: [{ name: "main", sha: SHA_B }] });
    expect(await ask(d, { observed: SHA_A })).toEqual({ ok: false, reason: "stale" });
  });

  it("answers for the hint only when it equals the tip read now: a tip that moved after a first answer is stale", async () => {
    await seed();
    const heads: Head[] = [{ name: "main", sha: SHA_A }];
    const d = deps({ heads });
    expect(await ask(d)).toMatchObject({ ok: true, status: "usages" });
    heads[0] = { name: "main", sha: SHA_B }; // the branch advanced; the page still shows A
    expect(await ask(d)).toEqual({ ok: false, reason: "stale" });
  });

  it("a SHA URL whose hint is not the URL's SHA is stale with 0 API calls; the SHA URL itself is answered", async () => {
    await seed();
    const href = `https://github.com/o/r/blob/${SHA_A}/src/x.ts`;
    const d = deps({ commit: true, heads: [] });
    expect(await ask(d, { href, observed: SHA_B })).toEqual({ ok: false, reason: "stale" });
    expect(d.api.calls).toBe(0);
    expect(await ask(d, { href })).toMatchObject({ ok: true, status: "usages", sha: SHA_A });
  });
});

describe("handleUsagesQuery: exact snapshot key", () => {
  const unindexed = { ok: true, status: "unindexed" };

  it("is unindexed for another commit, repository, analyzer or schema version, never answered from them", async () => {
    await seed({ key: keyOf({ sha: SHA_B }) });
    expect(await ask(deps())).toEqual(unindexed);
    factory = new IDBFactory();
    await seed({ key: keyOf({ repoId: 43 }) });
    expect(await ask(deps())).toEqual(unindexed);
    // each key dimension alone in a fresh store: a dropped predicate would then find ONE match and answer from it
    const alone: SnapshotKey[] = [
      keyOf({ analyzer: { id: "codebax-ts", version: "0.0.1" } }),
      keyOf({ analyzer: { ...PY_ANALYZER } }),
      keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION - 1 }),
      keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1 }),
    ];
    for (const key of alone) {
      factory = new IDBFactory();
      await seed({ key });
      expect(await ask(deps()), JSON.stringify(key)).toEqual(unindexed);
    }
  });

  it("is unindexed rather than guessing between two complete snapshots of one commit", async () => {
    await seed({ n: 1, key: keyOf({ configFingerprint: "fp-1" }) });
    await seed({ n: 2, key: keyOf({ configFingerprint: "fp-2" }) });
    expect(await ask(deps())).toEqual(unindexed);
  });

  it("is unindexed with an empty store, and unsupported-language for a path the analyzers do not handle", async () => {
    expect(await ask(deps())).toEqual(unindexed);
    expect(await ask(deps(), { path: "README.md" })).toEqual({ ok: false, reason: "unsupported-language" });
    expect(await ask(deps(), { path: "a.py" })).toEqual({ ok: false, reason: "unsupported-language" }); // Python off
  });
});

describe("handleUsagesQuery: refusals", () => {
  it("a wrong sender is forbidden before any API call or store open", async () => {
    const d = deps();
    const open = vi.spyOn(d, "openStore");
    for (const s of [
      { ...sender(), id: "other" },
      { ...sender(), tab: undefined },
      sender("https://evil.example/o/r/blob/main/src/x.ts"),
    ])
      expect(await handleUsagesQuery(d, req(), s)).toEqual({ ok: false, reason: "forbidden" });
    expect(d.api.calls).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it("a malformed request is bad-href before the sender check, the API and the store", async () => {
    const d = deps();
    const open = vi.spyOn(d, "openStore");
    for (const m of [
      null,
      "x",
      req({ observed: SHA_A.toUpperCase() }),
      req({ line: 0 }),
      req({ page: 4096 }),
      req({ extra: 1 }),
    ])
      expect(await handleUsagesQuery(d, m, { ...sender(), id: "other" })).toEqual({ ok: false, reason: "bad-href" });
    expect(d.api.calls).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it("answers too-many-requests past the per-tab call budget and gives no answer from the store", async () => {
    await seed();
    const d = deps(MAIN, { budget: createCallBudget({ ...GENEROUS, maxCallsPerTab: 3 }) });
    expect(await ask(d)).toMatchObject({ ok: true, status: "usages" }); // cold: exactly 3 calls fit
    const other = "https://github.com/o/r/blob/main/src/y.ts";
    expect(await ask(d, { href: other })).toEqual({ ok: false, reason: "too-many-requests" });
    expect(d.api.calls).toBe(3);
  });

  it("never rejects: a failing store is unavailable", async () => {
    const d = deps(MAIN, {
      openStore: async () => {
        throw new Error("boom");
      },
    });
    expect(await ask(d)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("handleUsagesQuery: cache diagnostics counters (CIB-230)", () => {
  it("counts a served reference shard as a hit and an empty store as a miss", async () => {
    const stats = createCacheStats();
    await ask(deps(MAIN, { stats }));
    expect(stats.snapshot()).toMatchObject({ hits: 0, misses: 1 });
    await seed({ n: 3 });
    await ask(deps(MAIN, { stats }));
    expect(stats.snapshot()).toMatchObject({ hits: 1, misses: 1 });
  });

  it("a snapshot without a reference shard for the file is a miss", async () => {
    const stats = createCacheStats();
    await seed({ refs: false });
    await ask(deps(MAIN, { stats }));
    expect(stats.snapshot()).toMatchObject({ hits: 0, misses: 1 });
  });
});
