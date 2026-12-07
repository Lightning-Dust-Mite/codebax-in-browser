import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { coverageOf } from "../../tests/support/refFixtures";
import { TS_ANALYZER } from "../analyzer/analysisKey";
import { type DefShard, decodeShard, encodeShard, FLAG_ABSTAIN, FLAG_EXTERNAL } from "../defShard";
import { requestShard } from "../lazy/transport";
import { decodeShardData, parseShardReply } from "../messages";
import type { GithubApi, Head } from "../refResolver";
import { encodeRefShard } from "../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { encodeCoverage, REF_COVERAGE_NAME, refShardName } from "../store/refBundle";
import { openShardStore } from "../store/shardStore";
import { openShardStore as openS1Store } from "../store/shardStore.s1.fixture";
import { parseUsagesReply } from "../usagesMessages";
import { createCallBudget } from "./callBudget";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery, type ShardQueryDeps } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";
import { handleUsagesQuery } from "./usagesQuery";

// ADR-0016 section 6 (S2c2): a Tier A hit is served from a partial index ONLY when the entry is partial AND carries the CURRENT serving
// tag AND the build switch is on AND the shard exists AND the decoded shard has no FLAG_EXTERNAL. Every other partial case stays
// `incomplete`; usages stay `unknown` with no rows and no reference shard is read.

const SHA_A = "a".repeat(40);
const ID = "ext-id";
const FILE = "src/x.ts";
const PAGE = `https://github.com/o/r/blob/main/${FILE}`;
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: { id: 1 } });
const TAGGED = { completeness: "partial", serving: 1 } as const;
const UNTAGGED = { completeness: "partial" } as const;

const keyOf = (over: Partial<SnapshotKey> = {}): SnapshotKey => ({
  host: "github.com",
  repoId: 42,
  sha: SHA_A,
  configFingerprint: "fp-1",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  ...over,
});

function shardFor(path: string, flag = 0): Uint8Array {
  const answered = flag === 0;
  const shard: DefShard = {
    paths: [path],
    occ: Uint32Array.from([1, 0, 1]),
    targets: Uint32Array.from(answered ? [0, 1, 0] : [0, 0, 0]),
    flags: Uint8Array.from([flag]),
  };
  return encodeShard(shard);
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
let read: { name: string; acceptPartial: boolean | undefined }[];

function deps(over: Partial<ShardQueryDeps> = {}, api: GithubApi = fakeApi()): ShardQueryDeps {
  return {
    createApi: () => api,
    openStore: async () => {
      const s = await openShardStore({ factory });
      return {
        ...s,
        list: s.list,
        close: s.close,
        getShard: (key, name, options) => {
          read.push({ name, acceptPartial: options?.acceptPartial });
          return s.getShard(key, name, options);
        },
      };
    },
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    ...over,
  };
}
const ON = { servePartialTierA: true } as const;

async function seed(
  key: SnapshotKey,
  options: { completeness: "partial"; serving?: 1 } | undefined,
  shards: Record<string, Uint8Array> = { [FILE]: shardFor(FILE) },
) {
  const s = await openShardStore({ factory });
  expect((await s.putSnapshot(key, new Map(Object.entries(shards)), options)).ok).toBe(true);
  s.close();
}

const defQuery = (d: ShardQueryDeps, href = PAGE, observed = SHA_A) =>
  handleShardQuery(d, { kind: "shard", href, observed }, sender(href));
const INCOMPLETE = { ok: true, status: "incomplete", sha: SHA_A, path: FILE };

beforeEach(() => {
  factory = new IDBFactory();
  read = [];
});

describe("the build switch", () => {
  it("OFF (absent, false): a tagged partial entry is `incomplete`, raw, and its shard is not read", async () => {
    await seed(keyOf(), TAGGED);
    expect(await defQuery(deps())).toEqual(INCOMPLETE);
    expect(await defQuery(deps({ servePartialTierA: false }))).toEqual(INCOMPLETE);
    expect(read).toEqual([]);
  });

  it("ON: a tagged partial entry answers `partial` with exactly the indexed-reply shape and the stored shard bytes", async () => {
    await seed(keyOf(), TAGGED);
    const reply = await defQuery(deps(ON));
    expect(Object.keys(reply).sort()).toEqual(["data", "ok", "path", "sha", "size", "status"]);
    expect(reply).toMatchObject({
      ok: true,
      status: "partial",
      sha: SHA_A,
      path: FILE,
      size: shardFor(FILE).byteLength,
    });
    const parsed = parseShardReply(reply);
    if (parsed === null || !parsed.ok || parsed.status !== "partial") throw new Error(JSON.stringify(reply));
    expect(Array.from(decodeShardData(parsed) ?? [])).toEqual(Array.from(shardFor(FILE)));
    expect(read).toEqual([{ name: FILE, acceptPartial: true }]); // the definition shard only: never a reference shard
  });

  it("ON: the shard of the displayed file is read, never refs or coverage, even when the entry holds them", async () => {
    await seed(keyOf(), TAGGED, {
      [FILE]: shardFor(FILE),
      [refShardName(FILE)]: encodeRefShard({
        paths: [FILE, "src/u.ts"],
        syms: Uint32Array.from([1, 0, 1]),
        symFlags: Uint8Array.from([0]),
        rows: Uint32Array.from([1, 1, 2, 5]),
      }),
      [REF_COVERAGE_NAME]: encodeCoverage(coverageOf()),
    });
    expect((await defQuery(deps(ON))) as { status: string }).toMatchObject({ status: "partial" });
    expect(read.map((r) => r.name)).toEqual([FILE]);
  });
});

describe("with the switch ON only a tagged, intact, non-external partial shard is served", () => {
  it("an untagged partial entry stays `incomplete`", async () => {
    await seed(keyOf(), UNTAGGED);
    expect(await defQuery(deps(ON))).toEqual(INCOMPLETE);
  });

  it("an S1-era partial entry (written by a build that predates the tag) stays `incomplete`", async () => {
    const s1 = await openS1Store({ factory });
    await s1.putSnapshot(keyOf(), new Map([[FILE, shardFor(FILE)]]), { completeness: "partial" });
    s1.close();
    expect(await defQuery(deps(ON))).toEqual(INCOMPLETE);
  });

  it("a tagged partial entry without a shard for the displayed file stays `incomplete`: a miss proves nothing", async () => {
    await seed(keyOf(), TAGGED, { "src/other.ts": shardFor("src/other.ts") });
    expect(await defQuery(deps(ON))).toEqual(INCOMPLETE);
  });

  it("a shard holding a FLAG_EXTERNAL occurrence stays `incomplete` (defence in depth; Tier A never writes one)", async () => {
    await seed(keyOf(), TAGGED, { [FILE]: shardFor(FILE, FLAG_EXTERNAL) });
    expect(await defQuery(deps(ON))).toEqual(INCOMPLETE);
  });

  it("an abstaining shard is still served: the abstain is decoded by the client and shown as incomplete", async () => {
    await seed(keyOf(), TAGGED, { [FILE]: shardFor(FILE, FLAG_ABSTAIN) });
    expect(await defQuery(deps(ON))).toMatchObject({ ok: true, status: "partial" });
  });

  it("a corrupt shard, or one stored for another file, stays `incomplete` and is never sent", async () => {
    await seed(keyOf(), TAGGED, { [FILE]: new Uint8Array([1, 2, 3]) });
    expect(await defQuery(deps(ON))).toEqual(INCOMPLETE);
    const s = await openShardStore({ factory });
    await s.deleteAll();
    s.close();
    await seed(keyOf(), TAGGED, { [FILE]: shardFor("src/else.ts") });
    expect(await defQuery(deps(ON))).toEqual(INCOMPLETE);
  });

  it("a complete entry beside a tagged partial one (another fingerprint) wins and is `indexed`", async () => {
    await seed(keyOf({ configFingerprint: "fp-partial" }), TAGGED);
    await seed(keyOf({ configFingerprint: "fp-complete" }), undefined);
    expect(await defQuery(deps(ON))).toMatchObject({ ok: true, status: "indexed" });
  });

  it("two partial entries for one commit stay `unindexed`, tagged or not: never a guess", async () => {
    await seed(keyOf({ configFingerprint: "fp-1" }), TAGGED);
    await seed(keyOf({ configFingerprint: "fp-2" }), UNTAGGED);
    expect(await defQuery(deps(ON))).toEqual({ ok: true, status: "unindexed" });
  });

  it("a later complete index replaces the tagged partial one and is served as `indexed`", async () => {
    await seed(keyOf(), TAGGED);
    await seed(keyOf(), undefined);
    expect(await defQuery(deps(ON))).toMatchObject({ ok: true, status: "indexed" });
  });
});

describe("the entry-level serving guard stands alone", () => {
  it("a listed partial entry without the current tag is `incomplete` and its shard is never read, even if the store would tag the read", async () => {
    await seed(keyOf(), TAGGED);
    const calls: string[] = [];
    const d = deps({
      ...ON,
      openStore: async () => {
        const s = await openShardStore({ factory });
        return {
          close: s.close,
          list: async (o) => (await s.list(o)).map(({ serving: _dropped, ...e }) => e),
          getShard: (key, name, options) => {
            calls.push(name);
            return s.getShard(key, name, options);
          },
        };
      },
    });
    expect(await defQuery(d)).toEqual(INCOMPLETE);
    expect(calls).toEqual([]);
  });
});

describe("identity matrix for `partial`: nothing answers for another identity", () => {
  beforeEach(async () => {
    await seed(keyOf(), TAGGED);
  });

  it("another repository id is `unindexed`; a stale hint is `stale`; an unindexed commit is `unindexed`", async () => {
    expect(await defQuery(deps(ON, fakeApi(undefined, 99)))).toEqual({ ok: true, status: "unindexed" });
    expect(await defQuery(deps(ON), PAGE, "b".repeat(40))).toEqual({ ok: false, reason: "stale" });
    const moved = fakeApi([{ name: "main", sha: "c".repeat(40) }]);
    expect(await defQuery(deps(ON, moved), PAGE, "c".repeat(40))).toEqual({ ok: true, status: "unindexed" });
  });

  it("another analyzer and another schema version never see the entry", async () => {
    const py = "https://github.com/o/r/blob/main/a.py";
    expect(await defQuery(deps({ ...ON, pythonEnabled: true }), py)).toEqual({ ok: true, status: "unindexed" });
    const s = await openShardStore({ factory });
    await s.deleteAll();
    s.close();
    await seed(keyOf({ schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1 }), TAGGED);
    expect(await defQuery(deps(ON))).toEqual({ ok: true, status: "unindexed" });
  });

  it("no hint is `identity-unverifiable` and a foreign sender is `forbidden`", async () => {
    expect(await handleShardQuery(deps(ON), { kind: "shard", href: PAGE }, sender())).toEqual({
      ok: false,
      reason: "identity-unverifiable",
    });
    const foreign = { id: "other", url: PAGE, frameId: 0, tab: { id: 1 } };
    expect(await handleShardQuery(deps(ON), { kind: "shard", href: PAGE, observed: SHA_A }, foreign)).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });

  it("the client refuses a reply that names another commit or file, and accepts the displayed one with the replied identity", async () => {
    const real = { sendMessage: (m: unknown) => handleShardQuery(deps(ON), m, sender()) };
    const ok = await requestShard(real, PAGE, { sha: SHA_A, path: FILE });
    expect(ok).toMatchObject({ status: "partial", identity: { sha: SHA_A, path: FILE } });
    if (ok.status !== "partial") throw new Error("expected partial");
    expect(ok.shard.paths[0]).toBe(FILE);
    const wire = async () => ({
      ok: true,
      status: "partial",
      sha: SHA_A,
      path: FILE,
      size: shardFor(FILE).byteLength,
      data: ((await defQuery(deps(ON))) as { data: string }).data,
    });
    const fixed = { sendMessage: wire };
    expect(await requestShard(fixed, PAGE, { sha: "b".repeat(40), path: FILE })).toEqual({ status: "unavailable" });
    expect(await requestShard(fixed, PAGE, { sha: SHA_A, path: "src/y.ts" })).toEqual({ status: "unavailable" });
  });
});

describe("usages stay `unknown` with no rows, switch on or off", () => {
  it("a tagged partial entry with refs answers `unknown` and total 0, and no ref shard is read", async () => {
    await seed(keyOf(), TAGGED, {
      [FILE]: shardFor(FILE),
      [REF_COVERAGE_NAME]: encodeCoverage(coverageOf()),
    });
    const reply = await handleUsagesQuery(
      deps(ON),
      { kind: "usages", href: PAGE, observed: SHA_A, path: FILE, line: 1, start: 0, page: 0 },
      sender(),
    );
    expect(parseUsagesReply(reply)).not.toBeNull();
    expect(reply).toMatchObject({ ok: true, status: "usages", state: "unknown", total: 0, rows: [] });
    expect(read.filter((r) => r.acceptPartial === true)).toEqual([]);
    expect(decodeShard(shardFor(FILE)).ok).toBe(true);
  });
});
