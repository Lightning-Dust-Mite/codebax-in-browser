import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { coverageOf } from "../../tests/support/refFixtures";
import { TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, encodeShard } from "../defShard";
import { requestShard } from "../lazy/transport";
import { decodeShardData, parseShardReply } from "../messages";
import type { GithubApi, Head } from "../refResolver";
import { encodeRefShard } from "../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { encodeCoverage, REF_COVERAGE_NAME, refShardName } from "../store/refBundle";
import { readRefs } from "../store/refRead";
import { openShardStore } from "../store/shardStore";
import { parseUsagesReply } from "../usagesMessages";
import { createCallBudget } from "./callBudget";
import { createDecodedCache } from "./decodedCache";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery, type ShardQueryDeps } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";
import { handleUsagesQuery } from "./usagesQuery";

// ADR-0007 A3, A6, A7, A8: under the default policy a partial entry is stored but NEVER served. A partial entry never yields
// `indexed`, a usages row or `none`; the definition reply is `incomplete` and usages are `unknown` with no rows.

const SHA_A = "a".repeat(40);
const ID = "ext-id";
const FILE = "src/x.ts";
const PAGE = `https://github.com/o/r/blob/main/${FILE}`;
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: { id: 1 } });
const PARTIAL = { completeness: "partial" } as const;

const keyOf = (over: Partial<SnapshotKey> = {}): SnapshotKey => ({
  host: "github.com",
  repoId: 42,
  sha: SHA_A,
  configFingerprint: "fp-1",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  ...over,
});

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

function refsFor(declaring: string, n: number): Uint8Array {
  return encodeRefShard({
    paths: [declaring, "src/u.ts"],
    syms: Uint32Array.from([1, 0, n]),
    symFlags: Uint8Array.from([0]),
    rows: Uint32Array.from(Array.from({ length: n }, (_, i) => [1, i + 1, 2, 5]).flat()),
  });
}

function fakeApi(heads: Head[] = [{ name: "main", sha: SHA_A }], repoId = 42): GithubApi {
  return {
    repoId: async () => ({ ok: true, value: repoId }),
    isCommit: async () => ({ ok: true, value: false }),
    matchingHeads: async (_o, _r, prefix) => ({
      ok: true,
      value: { heads: heads.filter((h) => h.name.startsWith(prefix)), complete: true },
    }),
    matchingTags: async () => ({ ok: true, value: { heads: [], complete: true } }),
    pin: () => undefined,
  };
}

let factory: IDBFactory;

function deps(over: Partial<ShardQueryDeps> = {}, api: GithubApi = fakeApi()): ShardQueryDeps {
  return {
    createApi: () => api,
    openStore: () => openShardStore({ factory }),
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    ...over,
  };
}

/** A store holding both CBXS and CBXR for the page's file, partial or complete. */
async function seed(key: SnapshotKey, completeness: "partial" | "complete", extra: Record<string, Uint8Array> = {}) {
  const s = await openShardStore({ factory });
  const shards = new Map<string, Uint8Array>(Object.entries({ [FILE]: shardFor(FILE, 2), ...extra }));
  const put = await s.putSnapshot(key, shards, completeness === "partial" ? PARTIAL : undefined);
  expect(put.ok).toBe(true);
  s.close();
}
const withRefs = (): Record<string, Uint8Array> => ({
  [refShardName(FILE)]: refsFor(FILE, 3),
  [REF_COVERAGE_NAME]: encodeCoverage(coverageOf()),
});

const defQuery = (d: ShardQueryDeps, href = PAGE, observed = SHA_A) =>
  handleShardQuery(d, { kind: "shard", href, observed }, sender(href));
const usagesQuery = (d: ShardQueryDeps, over: Record<string, unknown> = {}) =>
  handleUsagesQuery(
    d,
    { kind: "usages", href: PAGE, observed: SHA_A, path: FILE, line: 1, start: 0, page: 0, ...over },
    sender(),
  );

beforeEach(() => {
  factory = new IDBFactory();
});

describe("definition query against a partial entry", () => {
  it("replies `incomplete` with the verified sha and path, never `indexed` and never `unindexed`", async () => {
    await seed(keyOf(), "partial");
    expect(await defQuery(deps())).toEqual({ ok: true, status: "incomplete", sha: SHA_A, path: FILE });
  });

  it("a file with no shard in the partial entry is `incomplete` too: the miss proves nothing", async () => {
    await seed(keyOf(), "partial");
    const other = "https://github.com/o/r/blob/main/src/other.ts";
    expect(await defQuery(deps(), other)).toEqual({ ok: true, status: "incomplete", sha: SHA_A, path: "src/other.ts" });
  });

  it("the reply is accepted by the strict parser, and an unknown status or extra field is refused by it (old clients fail closed)", async () => {
    await seed(keyOf(), "partial");
    const reply = await defQuery(deps());
    expect(parseShardReply(reply)).toEqual({ ok: true, status: "incomplete", sha: SHA_A, path: FILE });
    expect(parseShardReply({ ...(reply as object), data: "AA==" })).toBeNull();
    expect(parseShardReply({ ok: true, status: "incomplete" })).toBeNull();
    expect(parseShardReply({ ok: true, status: "incomplete", sha: "A".repeat(40), path: FILE })).toBeNull();
    expect(parseShardReply({ ok: true, status: "incomplete", sha: SHA_A, path: "a\u0000b.ts" })).toBeNull();
    expect(parseShardReply({ ok: true, status: "partial", sha: SHA_A, path: FILE })).toBeNull(); // `partial` carries size and data
  });

  it("the status `partial` is never emitted under the default policy", async () => {
    await seed(keyOf(), "partial", withRefs());
    expect(JSON.stringify(await defQuery(deps()))).not.toContain('"partial"');
  });

  it("a complete entry beside a partial one for the same commit (another fingerprint) wins and is served", async () => {
    await seed(keyOf({ configFingerprint: "fp-partial" }), "partial");
    await seed(keyOf({ configFingerprint: "fp-complete" }), "complete");
    const parsed = parseShardReply(await defQuery(deps()));
    if (parsed === null || !parsed.ok || parsed.status !== "indexed") throw new Error(JSON.stringify(parsed));
    expect(Array.from(decodeShardData(parsed) ?? [])).toEqual(Array.from(shardFor(FILE, 2)));
  });

  it("two partial entries for one commit stay `unindexed`: never a guess", async () => {
    await seed(keyOf({ configFingerprint: "fp-1" }), "partial");
    await seed(keyOf({ configFingerprint: "fp-2" }), "partial");
    expect(await defQuery(deps())).toEqual({ ok: true, status: "unindexed" });
  });

  it("upgrade: a later complete index replaces the partial entry and the next lookup is served, unqualified", async () => {
    await seed(keyOf(), "partial");
    expect((await defQuery(deps())) as { status: string }).toMatchObject({ status: "incomplete" });
    await seed(keyOf(), "complete");
    const parsed = parseShardReply(await defQuery(deps()));
    expect(parsed).toMatchObject({ ok: true, status: "indexed", sha: SHA_A, path: FILE });
  });

  it("a shared decoded cache never carries completeness: a warm decode does not outlive the entry turning partial", async () => {
    const decoded = createDecodedCache();
    await seed(keyOf(), "complete");
    expect(parseShardReply(await defQuery(deps({ decoded })))).toMatchObject({ status: "indexed" }); // warms the cache
    const s = await openShardStore({ factory });
    await s.deleteSnapshot(keyOf());
    s.close();
    await seed(keyOf(), "partial");
    expect(await defQuery(deps({ decoded }))).toEqual({ ok: true, status: "incomplete", sha: SHA_A, path: FILE });
    await seed(keyOf(), "complete"); // and the reverse: partial -> complete is read afresh
    expect(parseShardReply(await defQuery(deps({ decoded })))).toMatchObject({ status: "indexed" });
  });
});

describe("identity matrix against a partial entry: nothing answers for another identity", () => {
  beforeEach(async () => {
    await seed(keyOf(), "partial");
  });

  it("another repository id (a fork with the same name) is `unindexed`, not `incomplete`", async () => {
    expect(await defQuery(deps({}, fakeApi(undefined, 99)))).toEqual({ ok: true, status: "unindexed" });
  });

  it("another commit: a stale hint is `stale`; an unindexed commit is `unindexed`", async () => {
    expect(await defQuery(deps(), PAGE, "b".repeat(40))).toEqual({ ok: false, reason: "stale" });
    const moved = fakeApi([{ name: "main", sha: "c".repeat(40) }]);
    expect(await defQuery(deps({}, moved), PAGE, "c".repeat(40))).toEqual({ ok: true, status: "unindexed" });
  });

  it("another analyzer: a Python file never sees a partial TypeScript entry; another schema version is `unindexed`", async () => {
    const py = "https://github.com/o/r/blob/main/a.py";
    expect(await defQuery(deps({ pythonEnabled: true }), py)).toEqual({ ok: true, status: "unindexed" });
    const s = await openShardStore({ factory });
    await s.deleteAll();
    await s.putSnapshot(
      keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1 }),
      new Map([[FILE, shardFor(FILE)]]),
      PARTIAL,
    );
    s.close();
    expect(await defQuery(deps())).toEqual({ ok: true, status: "unindexed" });
  });

  it("no hint is `identity-unverifiable` and a foreign sender is `forbidden`, before any store read", async () => {
    expect(await handleShardQuery(deps(), { kind: "shard", href: PAGE }, sender())).toEqual({
      ok: false,
      reason: "identity-unverifiable",
    });
    const foreign = { id: "other", url: PAGE, frameId: 0, tab: { id: 1 } };
    expect(await handleShardQuery(deps(), { kind: "shard", href: PAGE, observed: SHA_A }, foreign)).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });
});

describe("usages query against a partial entry: unknown, no rows", () => {
  it("a partial snapshot that holds CBXR and coverage still answers `unknown` with total 0 and no rows", async () => {
    await seed(keyOf(), "partial", withRefs());
    const reply = await usagesQuery(deps());
    expect(parseUsagesReply(reply)).not.toBeNull();
    expect(reply).toEqual({
      ok: true,
      status: "usages",
      sha: SHA_A,
      path: FILE,
      state: "unknown",
      total: 0,
      page: 0,
      rows: [],
    });
  });

  it("never `none` and never rows, for any page and any symbol position", async () => {
    await seed(keyOf(), "partial", withRefs());
    for (const over of [{ page: 3 }, { line: 9, start: 4 }, { line: 1, start: 0, page: 0 }]) {
      const r = await usagesQuery(deps(), over);
      expect(r).toMatchObject({ ok: true, status: "usages", state: "unknown", total: 0, rows: [] });
    }
  });

  it("the complete control: the same refs in a complete entry are served as usages", async () => {
    await seed(keyOf(), "complete", withRefs());
    expect(await usagesQuery(deps())).toMatchObject({ state: "usages", total: 3 });
  });

  it("identity: another repository, commit or analyzer never answers from a partial entry", async () => {
    await seed(keyOf(), "partial", withRefs());
    expect(await usagesQuery(deps({}, fakeApi(undefined, 99)))).toEqual({ ok: true, status: "unindexed" });
    expect(await usagesQuery(deps(), { observed: "b".repeat(40) })).toEqual({ ok: false, reason: "stale" });
    expect(await usagesQuery(deps({ pythonEnabled: true }), { path: "a.py" })).toEqual({
      ok: true,
      status: "unindexed",
    });
  });

  it("upgrade: a later complete index replaces the partial entry and usages are served", async () => {
    await seed(keyOf(), "partial", withRefs());
    await seed(keyOf(), "complete", withRefs());
    expect(await usagesQuery(deps())).toMatchObject({ state: "usages", total: 3 });
  });
});

describe("readRefs never reads a partial entry's references", () => {
  it("by default a partial entry reads as absent (unknown to the consumer), never `no usages`", async () => {
    await seed(keyOf(), "partial", withRefs());
    const s = await openShardStore({ factory });
    try {
      expect(await readRefs(s, keyOf(), FILE)).toEqual({ shard: undefined, coverage: undefined });
    } finally {
      s.close();
    }
  });
});

describe("the client boundary: an `incomplete` reply is never a hit and never `unindexed` (wire, ADR-0007 A6)", () => {
  // The real worker handler behind the client's own transport: what a page would see end to end.
  const viaWorker = (d: ShardQueryDeps) => ({
    sendMessage: (m: unknown) => handleShardQuery(d, m, sender()),
  });

  it("the client maps the worker's `incomplete` reply to incomplete with the replied identity, not `indexed`, not `unindexed`", async () => {
    await seed(keyOf(), "partial");
    expect(await requestShard(viaWorker(deps()), PAGE, { sha: SHA_A, path: FILE })).toEqual({
      status: "incomplete",
      identity: { sha: SHA_A, path: FILE },
    });
  });

  it("a reply whose sha or path is not the displayed one is unavailable; the displayed one is incomplete", async () => {
    const wire = { sendMessage: async () => ({ ok: true, status: "incomplete", sha: SHA_A, path: FILE }) };
    expect(await requestShard(wire, PAGE, { sha: "b".repeat(40), path: FILE })).toEqual({ status: "unavailable" });
    expect(await requestShard(wire, PAGE, { sha: SHA_A, path: "src/other.ts" })).toEqual({ status: "unavailable" });
    expect(await requestShard(wire, PAGE, { sha: SHA_A, path: FILE })).toEqual({
      status: "incomplete",
      identity: { sha: SHA_A, path: FILE },
    });
  });

  it("the old strict-parser behaviour for a status it does not know is unavailable as well", async () => {
    const wire = { sendMessage: async () => ({ ok: true, status: "partial", sha: SHA_A, path: FILE }) };
    expect(await requestShard(wire, PAGE, { sha: SHA_A, path: FILE })).toEqual({ status: "unavailable" });
  });
});
