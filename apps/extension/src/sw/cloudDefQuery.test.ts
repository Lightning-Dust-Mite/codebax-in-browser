import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TS_ANALYZER } from "../analyzer/analysisKey";
import { parseCloudDefReply } from "../cloudDefMessages";
import type { ApiResult, GithubApi } from "../refResolver";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { openShardStore } from "../store/shardStore";
import { createCallBudget } from "./callBudget";
import { type CloudDefDeps, handleCloudDef } from "./cloudDefQuery";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { createTipCoalescer } from "./tipReads";

// MOCK tests: the worker side of the Cloud definition query over a fake GitHub API, a real store on fake-indexeddb and a fake Cloud.
const SHA = "a".repeat(40);
const ID = "ext-id";
const PAGE = `https://github.com/o/r/blob/${SHA}/src/x.ts`;
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };
const sender = (url = PAGE) => ({ id: ID, url, frameId: 0, tab: { id: 1 } });
const req = (over: Record<string, unknown> = {}) => ({
  kind: "cloudDef",
  href: PAGE,
  observed: SHA,
  line: 3,
  col: 4,
  ...over,
});
const TARGET = { path: "src/y.ts", line: 7, column: 2 };
let factory: IDBFactory;

function githubApi(repoId: ApiResult<number> = { ok: true, value: 42 }): GithubApi & { calls: number } {
  const self = {
    calls: 0,
    hit<T>(v: T): T {
      self.calls++;
      return v;
    },
    repoId: async () => self.hit(repoId),
    isCommit: async () => self.hit({ ok: true as const, value: true }),
    matchingHeads: async () => self.hit({ ok: true as const, value: { heads: [], complete: true } }),
    matchingTags: async () => self.hit({ ok: true as const, value: { heads: [], complete: true } }),
    pin: () => undefined,
  };
  return self;
}

function fakeCloud(over: Partial<CloudDefDeps["cloud"]> = {}) {
  return {
    ready: vi.fn(async () => true),
    find: vi.fn(async (_q: unknown) => TARGET as typeof TARGET | null),
    ...over,
  };
}

function deps(over: Partial<CloudDefDeps> = {}) {
  const api = githubApi();
  const cloud = fakeCloud();
  const d: CloudDefDeps & { api: typeof api; cloud: typeof cloud } = {
    api,
    cloud,
    createApi: () => api,
    openStore: () => openShardStore({ factory }),
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    ...over,
  } as never;
  return d;
}

async function ask(d: CloudDefDeps, message: unknown = req(), s: unknown = sender()) {
  const reply = await handleCloudDef(d, message, s as never);
  expect(parseCloudDefReply(reply), JSON.stringify(reply)).not.toBeNull(); // every reply is one the client parser accepts
  return reply;
}

const key = (over: Partial<SnapshotKey> = {}): SnapshotKey => ({
  host: "github.com",
  repoId: 42,
  sha: SHA,
  configFingerprint: "fp-1",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  ...over,
});

beforeEach(() => {
  factory = new IDBFactory();
});

const UNINDEXED = { ok: true, status: "unindexed" };

describe("handleCloudDef", () => {
  it("answers `cloud` with the verified commit and file and the Cloud target, asking with the resolved repository id", async () => {
    const d = deps();
    expect(await ask(d)).toEqual({ ok: true, status: "cloud", sha: SHA, path: "src/x.ts", target: TARGET });
    expect(d.cloud.find).toHaveBeenCalledTimes(1);
    expect(d.cloud.find).toHaveBeenCalledWith({ repoId: 42, sha: SHA, path: "src/x.ts", line: 3, col: 4 });
  });

  it("refuses a sender that is not the content script of the page the href names, asking nothing", async () => {
    const d = deps();
    for (const s of [
      sender("https://github.com/o/r/blob/main/other.ts"),
      { ...sender(), id: "x" },
      { ...sender(), frameId: 2 },
      {},
    ])
      expect(await ask(d, req(), s)).toEqual({ ok: false, reason: "forbidden" });
    expect(d.cloud.ready).not.toHaveBeenCalled();
    expect(d.api.calls).toBe(0);
  });

  it("refuses a malformed request, asking nothing", async () => {
    const d = deps();
    expect(await ask(d, req({ path: "src/secret.ts" }))).toEqual({ ok: false, reason: "bad-href" });
    expect(await ask(d, req({ observed: undefined }))).toEqual({ ok: false, reason: "bad-href" });
    expect(d.cloud.ready).not.toHaveBeenCalled();
  });

  it("makes no GitHub API call and no Cloud query when Cloud is not ready (off, no permission, signed out)", async () => {
    const d = deps();
    d.cloud.ready.mockResolvedValue(false);
    expect(await ask(d)).toEqual(UNINDEXED);
    expect(d.api.calls).toBe(0);
    expect(d.cloud.find).not.toHaveBeenCalled();
  });

  it("asks nothing when the page commit is not the current one (stale)", async () => {
    const d = deps();
    expect(await ask(d, req({ observed: "b".repeat(40) }))).toEqual(UNINDEXED);
    expect(d.cloud.find).not.toHaveBeenCalled();
  });

  it("asks nothing when the repository cannot be resolved (private, unavailable, rate-limited)", async () => {
    for (const repoId of [
      { ok: false as const, reason: "not-found" },
      { ok: false as const, reason: "rate-limited" },
    ]) {
      const api = githubApi(repoId as never);
      const d = deps({ api, createApi: () => api } as never);
      expect(await ask(d)).toEqual(UNINDEXED);
      expect(d.cloud.find).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["a Markdown file", `https://github.com/o/r/blob/${SHA}/README.md`],
    ["a Python file while Python analysis is off", `https://github.com/o/r/blob/${SHA}/src/x.py`],
  ])("asks nothing for %s", async (_n, href) => {
    const d = deps();
    expect(await ask(d, req({ href }), sender(href))).toEqual(UNINDEXED);
    expect(d.cloud.find).not.toHaveBeenCalled();
  });

  it.each([
    ["a complete", "complete"],
    ["a partial", "partial"],
  ] as const)("asks nothing when %s local snapshot of the commit exists", async (_n, completeness) => {
    const store = await openShardStore({ factory });
    expect((await store.putSnapshot(key(), new Map([["src/x.ts", Uint8Array.of(1)]]), { completeness })).ok).toBe(true);
    store.close();
    const d = deps();
    expect(await ask(d)).toEqual(UNINDEXED);
    expect(d.cloud.find).not.toHaveBeenCalled();
  });

  it("is `unindexed` when Cloud has no answer, when it throws, and when the store cannot be opened", async () => {
    const none = deps();
    none.cloud.find.mockResolvedValue(null);
    expect(await ask(none)).toEqual(UNINDEXED);
    const boom = deps();
    boom.cloud.find.mockRejectedValue(new Error("x"));
    expect(await ask(boom)).toEqual(UNINDEXED);
    const noStore = deps({ openStore: () => Promise.reject(new Error("idb")) } as never);
    expect(await ask(noStore)).toEqual(UNINDEXED);
    expect(noStore.cloud.find).not.toHaveBeenCalled();
  });
});
