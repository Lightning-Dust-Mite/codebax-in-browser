// CIB-26 / CIB-29 PR H: the service-worker Python routing path with `pythonEnabled: true` INJECTED (the production constant
// `PYTHON_ANALYSIS_ENABLED` in analyzer/swWiring.ts stays false and is not touched) and a FAKE analyzer client that stands in for the
// offscreen engine. Nothing here runs Python or Pyright: the fake only returns deterministic shard bytes, so what these tests pin is the
// service worker's own behaviour end to end: `index` message -> `runIndex` -> `createAnalysis` (real key, real store write) -> store ->
// `handleShardQuery` / `handleUsagesQuery`. The store is a real shard store over fake-indexeddb; the repository API and the snapshot
// loader are fakes. Real-engine behaviour is NOT_VERIFIED here (see the hosted chrome-e2e-python job for the worker itself).
//
// The fake engine deliberately emits a shard for EVERY source path in the payload whatever the language, with bytes that differ by
// engine (TypeScript or Python) and by commit, and reference rows whose user path differs by engine. A lookup that served the wrong
// analyzer's snapshot, or the wrong commit's, would therefore return different bytes or rows, not merely a different status.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { coverageOf, refShardOf } from "../../tests/support/refFixtures";
import { languageOfPath, PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import type { AnalyzeInput, AnalyzerClient, ClientVerdict } from "../analyzer/client";
import { PYRIGHT_VERSION } from "../analyzer/pyEngineIdentity";
import { createAnalysis } from "../analyzer/swAnalysis";
import { type DefShard, encodeShard } from "../defShard";
import { decodeShardData, parseShardReply } from "../messages";
import type { GithubApi, Head } from "../refResolver";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import type { SnapshotIdentity } from "../snapshot/identity";
import type { LoadOptions, LoadOutcome } from "../snapshotLoader";
import { encodeCoverage, REF_COVERAGE_NAME, refShardName } from "../store/refBundle";
import { openShardStore, type StoreEntry } from "../store/shardStore";
import { handleMessage } from "../swHandler";
import { parseUsagesReply } from "../usagesMessages";
import { createCallBudget } from "./callBudget";
import { handleIndexMessage, type IndexDeps } from "./indexJobs";
import { parseCancelReply, parseIndexReply, parseStatusReply } from "./indexMessages";
import { createIndexJobs } from "./indexRegistry";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";
import { handleUsagesQuery } from "./usagesQuery";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ID = "ext-id";
const REPO_ID = 42;
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };
const TS_FILE = "src/x.ts";
const PY_FILE = "pkg/m.py";
const blob = (path: string, ref = "main"): string => `https://github.com/o/r/blob/${ref}/${path}`;
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sender = (url: string, tab = 1) => ({ id: ID, url, frameId: 0, tab: { id: tab } });

type Engine = "typescript" | "python";

/** Shard bytes the fake engine writes for `path`: differ by engine and by commit. */
const engineN = (engine: Engine, sha: string): number => (engine === "python" ? 2 : 1) + (sha === SHA_B ? 10 : 0);
const OLD_ENGINE_N = 77;

/** A valid CBXS for `path` with `n` occurrences, so different engines/commits differ byte for byte. */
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
const expectedBytes = (path: string, engine: Engine, sha = SHA_A): number[] =>
  Array.from(shardFor(path, engineN(engine, sha)));
const callerOf = (engine: Engine): string => (engine === "python" ? "use/caller.py" : "use/caller.ts");

/** The fake offscreen engine: a complete verdict with a def shard and a ref shard for every source path in the payload. */
function verdictOf(input: AnalyzeInput): ClientVerdict {
  if (input.files.kind !== "bytes") throw new Error("the fake engine expects a bytes payload");
  const engine: Engine = input.language === "python" ? "python" : "typescript";
  const paths = input.files.entries
    .map((e) => e.path)
    .filter((p) => languageOfPath(p) !== null)
    .sort();
  const n = engineN(engine, input.key.sha);
  return {
    status: "complete",
    shards: paths.map((path) => ({ path, bytes: shardFor(path, n) })),
    refs: paths.map((path) => ({ path, bytes: refShardOf(path, [callerOf(engine)]) })),
    refCoverage: coverageOf({ shardsComplete: paths.length, symbols: paths.length }),
    coverage: { indexed: paths.length, skipped: 0 },
  };
}

const LOADED = (): LoadOutcome =>
  ({
    ok: true,
    files: new Map<string, Uint8Array>([
      [TS_FILE, Uint8Array.of(1)],
      ["src/y.ts", Uint8Array.of(2)],
      [PY_FILE, Uint8Array.of(3)],
      ["pkg/n.py", Uint8Array.of(4)],
      ["tsconfig.json", Uint8Array.of(5)],
    ]),
    coverage: { complete: true },
  }) as unknown as LoadOutcome;

let factory: IDBFactory;

type WorldOptions = {
  python?: boolean;
  gated?: boolean;
  /** Replaces the fake engine's verdict for a request (default: `verdictOf`). */
  verdict?: (input: AnalyzeInput) => ClientVerdict;
};

/** One service worker lifetime: ONE set of deps (budget, bound, tips, registry) shared by every handler, as in swHandler. */
function world(opts: WorldOptions = {}) {
  const state = { tip: SHA_A, commit: false, apiCalls: 0 };
  const hit = <T>(v: T): T => {
    state.apiCalls++;
    return v;
  };
  const api: GithubApi = {
    repoId: async () => hit({ ok: true as const, value: REPO_ID }),
    isCommit: async () => hit({ ok: true as const, value: state.commit }),
    matchingHeads: async (_o, _r, prefix) => {
      const heads: Head[] = [{ name: "main", sha: state.tip }].filter((h) => h.name.startsWith(prefix));
      return hit({ ok: true as const, value: { heads, complete: true } });
    },
    matchingTags: async () => hit({ ok: true as const, value: { heads: [], complete: true } }),
    pin: () => undefined,
  };
  const loads: SnapshotIdentity[] = [];
  let release: () => void = () => undefined;
  const load: IndexDeps["load"] = (identity, options: LoadOptions = {}) => {
    loads.push(identity);
    if (opts.gated !== true) return Promise.resolve(LOADED());
    return new Promise<LoadOutcome>((resolve) => {
      release = () => resolve(LOADED());
      options.signal?.addEventListener("abort", () => resolve({ ok: false, reason: "aborted" }), { once: true });
    });
  };
  const analyzed: AnalyzeInput[] = [];
  const client: AnalyzerClient = {
    async analyze(input) {
      analyzed.push(input);
      return (opts.verdict ?? verdictOf)(input);
    },
    async cancel() {
      return "not-running";
    },
    dispose: () => undefined,
  };
  const openStore = () => openShardStore({ factory });
  let n = 0;
  const deps: IndexDeps = {
    createApi: () => api,
    openStore,
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    load,
    analyze: createAnalysis({ client: () => client, openStore }),
    jobs: createIndexJobs({ newId: () => uuid(++n), schedule: () => () => undefined }),
    pythonEnabled: opts.python ?? true,
  };
  return { deps, state, loads, analyzed, release: () => release() };
}
type World = ReturnType<typeof world>;

const indexMsg = (href: string, observed: string) => ({ kind: "index", href, observed });
const sendIndex = (w: World, message: unknown, href: string, tab = 1) =>
  handleIndexMessage(w.deps, message, sender(href, tab));

async function startJob(w: World, href: string, observed: string, tab = 1): Promise<string> {
  const r = parseIndexReply(await sendIndex(w, indexMsg(href, observed), href, tab));
  if (r === null || !r.ok) throw new Error(JSON.stringify(r));
  return r.jobId;
}

async function waitComplete(w: World, jobId: string, tab = 1): Promise<void> {
  await vi.waitFor(
    async () => {
      const s = parseStatusReply(await sendIndex(w, { kind: "indexStatus", jobId }, blob(TS_FILE), tab));
      expect(s).toMatchObject({ ok: true, status: "job", phase: "complete" });
    },
    { timeout: 5000 },
  );
}

async function indexAndWait(w: World, href: string, observed: string, tab = 1): Promise<void> {
  await waitComplete(w, await startJob(w, href, observed, tab), tab);
}

const askShard = (w: World, href: string, observed: string) =>
  handleShardQuery(w.deps, { kind: "shard", href, observed }, sender(href));

async function indexedBytes(w: World, href: string, observed: string): Promise<number[]> {
  const reply = await askShard(w, href, observed);
  const parsed = parseShardReply(reply);
  if (parsed === null || !parsed.ok || parsed.status !== "indexed") throw new Error(JSON.stringify(reply));
  return Array.from(decodeShardData(parsed) ?? []);
}

async function askUsages(w: World, href: string, observed: string, path: string) {
  const reply = await handleUsagesQuery(
    w.deps,
    { kind: "usages", href, observed, path, line: 1, start: 0, page: 0 },
    sender(href),
  );
  expect(parseUsagesReply(reply), JSON.stringify(reply)).not.toBeNull();
  return reply;
}

const usagesOf = (engine: Engine, path: string, sha = SHA_A) => ({
  ok: true,
  status: "usages",
  sha,
  path,
  state: "usages",
  total: 1,
  page: 0,
  rows: [{ path: callerOf(engine), line: 2, start: 3, end: 5 }],
});

const UNINDEXED = { ok: true, status: "unindexed" };
const stale = { ok: false, reason: "stale" };

async function entries(): Promise<StoreEntry[]> {
  const store = await openShardStore({ factory });
  try {
    return await store.list();
  } finally {
    store.close();
  }
}

beforeEach(() => {
  factory = new IDBFactory();
});

describe("Python routing with the switch injected on and a fake engine", () => {
  it("control: with the switch off the same Python page is refused at index, shard and usages, and nothing is downloaded", async () => {
    const w = world({ python: false });
    expect(await sendIndex(w, indexMsg(blob(PY_FILE), SHA_A), blob(PY_FILE))).toEqual({
      ok: false,
      reason: "unsupported-language",
    });
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual({ ok: false, reason: "unsupported-language" });
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual({ ok: false, reason: "unsupported-language" });
    expect(w.loads).toHaveLength(0);
    expect(w.analyzed).toHaveLength(0);
  });

  it("index -> runIndex -> shard write -> shard and usages queries answer from the Python snapshot under the Python key", async () => {
    const w = world();
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED); // nothing indexed yet
    const started = parseIndexReply(await sendIndex(w, indexMsg(blob(PY_FILE), SHA_A), blob(PY_FILE)));
    expect(started).toEqual({ ok: true, status: "started", jobId: uuid(1), sha: SHA_A, path: PY_FILE });
    await waitComplete(w, uuid(1));
    expect(w.loads).toEqual([{ host: "github.com", repoId: REPO_ID, sha: SHA_A, owner: "o", repo: "r" }]);
    expect(w.analyzed).toHaveLength(1);
    expect(w.analyzed[0]?.language).toBe("python");
    expect(w.analyzed[0]?.key.analyzer).toEqual({ id: "pyright-codebax", version: PY_ANALYZER.version });
    expect(PY_ANALYZER.version).toMatch(/^1\.1\.415\+[0-9a-f]{12}$/);
    expect(await indexedBytes(w, blob(PY_FILE), SHA_A)).toEqual(expectedBytes(PY_FILE, "python"));
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(usagesOf("python", PY_FILE));
    const stored = await entries();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.key).toMatchObject({ repoId: REPO_ID, sha: SHA_A, analyzer: { id: "pyright-codebax" } });
  });
});

describe("wrong commit and stale tip are refused with the Python switch on", () => {
  it("refuses to start an index whose hint is not the tip, and a SHA URL whose hint is not its own SHA, before any download", async () => {
    const w = world();
    expect(await sendIndex(w, indexMsg(blob(PY_FILE), SHA_B), blob(PY_FILE))).toEqual(stale);
    const shaHref = blob(PY_FILE, SHA_B);
    const before = w.state.apiCalls;
    expect(await sendIndex(w, indexMsg(shaHref, SHA_A), shaHref)).toEqual(stale);
    expect(w.state.apiCalls - before).toBe(0); // the SHA URL refusal costs no API call
    expect(w.loads).toHaveLength(0);
    expect(w.deps.jobs.inFlight()).toBe(0);
  });

  it("serves nothing for a tip that moved after indexing: the old hint is stale and the new commit is unindexed", async () => {
    const w = world();
    await indexAndWait(w, blob(PY_FILE), SHA_A);
    expect(await indexedBytes(w, blob(PY_FILE), SHA_A)).toEqual(expectedBytes(PY_FILE, "python")); // control
    w.state.tip = SHA_B; // a push: the page still displays A
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(stale);
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(stale);
    expect(await askShard(w, blob(PY_FILE), SHA_B)).toEqual(UNINDEXED); // A's shards are never served for B
    expect(await askUsages(w, blob(PY_FILE), SHA_B, PY_FILE)).toEqual(UNINDEXED);
  });

  it("keeps two commits of one repository apart: each is answered only from its own Python snapshot", async () => {
    const w = world();
    await indexAndWait(w, blob(PY_FILE), SHA_A);
    w.state.tip = SHA_B;
    await indexAndWait(w, blob(PY_FILE), SHA_B);
    expect(w.loads.map((l) => l.sha)).toEqual([SHA_A, SHA_B]);
    expect(await indexedBytes(w, blob(PY_FILE), SHA_B)).toEqual(expectedBytes(PY_FILE, "python", SHA_B));
    w.state.commit = true; // SHA URLs are checked as commits
    const aHref = blob(PY_FILE, SHA_A);
    expect(await indexedBytes(w, aHref, SHA_A)).toEqual(expectedBytes(PY_FILE, "python", SHA_A));
    expect(expectedBytes(PY_FILE, "python", SHA_A)).not.toEqual(expectedBytes(PY_FILE, "python", SHA_B));
    expect(await askUsages(w, aHref, SHA_A, PY_FILE)).toEqual(usagesOf("python", PY_FILE, SHA_A));
    expect(await entries()).toHaveLength(2);
  });
});

describe("a mixed TypeScript and Python repository cannot collide", () => {
  it.each<[string, readonly Engine[]]>([
    ["TypeScript first", ["typescript", "python"]],
    ["Python first", ["python", "typescript"]],
  ])(
    "%s: both snapshots of one commit coexist and each query is answered by its own analyzer",
    async (_name, order) => {
      const w = world();
      const hrefOf = (e: Engine): string => blob(e === "python" ? PY_FILE : TS_FILE);
      const first = order[0] as Engine;
      const second = order[1] as Engine;
      const otherPath = (e: Engine): string => (e === "python" ? TS_FILE : PY_FILE);

      await indexAndWait(w, hrefOf(first), SHA_A);
      // Only the first language's snapshot exists: the other language is `unindexed`, never answered from it.
      expect(await askShard(w, hrefOf(second), SHA_A)).toEqual(UNINDEXED);
      expect(await askUsages(w, hrefOf(second), SHA_A, otherPath(first))).toEqual(UNINDEXED);
      expect(await indexedBytes(w, hrefOf(first), SHA_A)).toEqual(
        expectedBytes(otherPath(second), first) /* the first language's own path */,
      );

      await indexAndWait(w, hrefOf(second), SHA_A);
      expect(w.analyzed.map((a) => a.key.analyzer.id)).toEqual(
        order.map((e) => (e === "python" ? "pyright-codebax" : "codebax-ts")),
      );
      const stored = await entries();
      expect(stored.map((e) => e.key.analyzer.id).sort()).toEqual(["codebax-ts", "pyright-codebax"]);
      expect(new Set(stored.map((e) => `${String(e.key.repoId)}/${e.key.sha}`))).toEqual(
        new Set([`${String(REPO_ID)}/${SHA_A}`]),
      );
      expect(stored.find((e) => e.key.analyzer.id === "codebax-ts")?.key.analyzer).toEqual({ ...TS_ANALYZER });
      expect(stored.find((e) => e.key.analyzer.id === "pyright-codebax")?.key.analyzer).toEqual({ ...PY_ANALYZER });

      // Each snapshot also holds a shard for the OTHER language's path (the fake engine emits one for every source path), with other
      // bytes: a lookup keyed by the wrong analyzer would return them.
      expect(await indexedBytes(w, blob(TS_FILE), SHA_A)).toEqual(expectedBytes(TS_FILE, "typescript"));
      expect(await indexedBytes(w, blob(PY_FILE), SHA_A)).toEqual(expectedBytes(PY_FILE, "python"));
      expect(await askUsages(w, blob(TS_FILE), SHA_A, TS_FILE)).toEqual(usagesOf("typescript", TS_FILE));
      expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(usagesOf("python", PY_FILE));
    },
  );
});

describe("a rebuilt engine invalidates the old Python shards", () => {
  const oldVersion = `${PYRIGHT_VERSION}+${"0".repeat(12)}`;
  const oldKey: SnapshotKey = {
    host: "github.com",
    repoId: REPO_ID,
    sha: SHA_A,
    configFingerprint: "fp-old-engine",
    analyzer: { id: PY_ANALYZER.id, version: oldVersion },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };

  async function seedOldEngine(): Promise<void> {
    const store = await openShardStore({ factory });
    const shards = new Map<string, Uint8Array>([
      [PY_FILE, shardFor(PY_FILE, OLD_ENGINE_N)],
      [refShardName(PY_FILE), refShardOf(PY_FILE, ["old/caller.py"])],
      [REF_COVERAGE_NAME, encodeCoverage(coverageOf())],
    ]);
    expect((await store.putSnapshot(oldKey, shards)).ok).toBe(true);
    store.close();
  }

  it("never serves a snapshot built by another engine sha, re-indexes under the current key and keeps the old one apart", async () => {
    expect(oldVersion).not.toBe(PY_ANALYZER.version); // the seeded key really is a different engine build
    await seedOldEngine();
    const w = world();
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(UNINDEXED);

    await indexAndWait(w, blob(PY_FILE), SHA_A);
    expect(w.analyzed[0]?.key.analyzer.version).toBe(PY_ANALYZER.version);
    expect(await indexedBytes(w, blob(PY_FILE), SHA_A)).toEqual(expectedBytes(PY_FILE, "python"));
    expect(await indexedBytes(w, blob(PY_FILE), SHA_A)).not.toEqual(Array.from(shardFor(PY_FILE, OLD_ENGINE_N)));
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(usagesOf("python", PY_FILE));
    const versions = (await entries()).map((e) => e.key.analyzer.version).sort();
    expect(versions).toEqual([oldVersion, PY_ANALYZER.version].sort());
  });
});

describe("the one index slot is shared by both languages", () => {
  it.each<[string, string, string]>([
    ["TypeScript running, Python asked", TS_FILE, PY_FILE],
    ["Python running, TypeScript asked", PY_FILE, TS_FILE],
  ])(
    "%s: busy with no API call and no download, then the slot is free after completion",
    async (_name, running, asked) => {
      const w = world({ gated: true });
      const job = await startJob(w, blob(running), SHA_A, 1);
      const calls = w.state.apiCalls;
      expect(await sendIndex(w, indexMsg(blob(asked), SHA_A), blob(asked), 1)).toEqual({ ok: false, reason: "busy" });
      expect(await sendIndex(w, indexMsg(blob(asked), SHA_A), blob(asked), 2)).toEqual({ ok: false, reason: "busy" });
      expect(w.state.apiCalls).toBe(calls);
      expect(w.loads).toHaveLength(1);
      expect(w.deps.jobs.inFlight()).toBe(1);

      w.release();
      await waitComplete(w, job, 1);
      expect(w.deps.jobs.busy()).toBe(false);
      const second = await startJob(w, blob(asked), SHA_A, 2);
      expect(second).toBe(uuid(2));
      w.release();
      await waitComplete(w, second, 2);
      expect((await entries()).map((e) => e.key.analyzer.id).sort()).toEqual(["codebax-ts", "pyright-codebax"]);
    },
  );

  it("a cancelled Python job frees the slot for TypeScript and leaves no Python snapshot behind", async () => {
    const w = world({ gated: true });
    const job = await startJob(w, blob(PY_FILE), SHA_A);
    const cancel = parseCancelReply(await sendIndex(w, { kind: "indexCancel", jobId: job }, blob(PY_FILE)));
    expect(cancel).toEqual({ ok: true, status: "cancel", jobId: job, outcome: "acked" });
    expect(w.deps.jobs.busy()).toBe(false);
    const ts = await startJob(w, blob(TS_FILE), SHA_A);
    w.release();
    await waitComplete(w, ts);
    expect(await indexedBytes(w, blob(TS_FILE), SHA_A)).toEqual(expectedBytes(TS_FILE, "typescript"));
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
    expect((await entries()).map((e) => e.key.analyzer.id)).toEqual(["codebax-ts"]);
    expect(w.analyzed.map((a) => a.language)).toEqual(["typescript"]);
  });
});

describe("the switch gates all four routes, and a stored Python snapshot is not served while it is off", () => {
  const hrefs = { py: blob(PY_FILE), ts: blob(TS_FILE) };
  const askHandler = (w: World, href: string) => handleMessage(w.deps, { kind: "defShard", href }, sender(href));
  const UNSUPPORTED = { ok: false, reason: "unsupported-language" };

  it("with the switch off: handler, index, shard and usages all refuse Python with no download, while TypeScript still works", async () => {
    const on = world();
    await indexAndWait(on, hrefs.py, SHA_A); // a Python snapshot exists in the store from an earlier run with the switch on
    const w = world({ python: false });

    const handled = await askHandler(w, hrefs.py);
    expect(handled).toMatchObject({
      ok: true,
      identity: { repoId: REPO_ID, sha: SHA_A, path: PY_FILE },
      analysisStatus: "unavailable",
      analysis: { status: "unavailable", reason: "unsupported-language" },
    });
    expect(await sendIndex(w, indexMsg(hrefs.py, SHA_A), hrefs.py)).toEqual(UNSUPPORTED);
    expect(await askShard(w, hrefs.py, SHA_A)).toEqual(UNSUPPORTED); // the stored bytes are NOT served
    expect(await askUsages(w, hrefs.py, SHA_A, PY_FILE)).toEqual(UNSUPPORTED);
    expect(w.loads).toHaveLength(0);
    expect(w.analyzed).toHaveLength(0);
    expect(w.deps.jobs.busy()).toBe(false);

    await indexAndWait(w, hrefs.ts, SHA_A); // the same off-switch worker still serves TypeScript
    expect(await indexedBytes(w, hrefs.ts, SHA_A)).toEqual(expectedBytes(TS_FILE, "typescript"));
    expect(w.analyzed.map((a) => a.language)).toEqual(["typescript"]);
  });

  it("with the switch on, the handler route analyses Python through the real analysis step and publishes it under the Python key", async () => {
    const w = world();
    const handled = await askHandler(w, hrefs.py);
    expect(handled).toMatchObject({
      ok: true,
      analysisStatus: "complete",
      analysis: { status: "complete", cached: true },
    });
    expect(w.analyzed[0]?.language).toBe("python");
    expect((await entries()).map((e) => e.key.analyzer)).toEqual([{ ...PY_ANALYZER }]);
    expect(await indexedBytes(w, hrefs.py, SHA_A)).toEqual(expectedBytes(PY_FILE, "python"));
    expect(await askShard(w, hrefs.ts, SHA_A)).toEqual(UNINDEXED); // no TypeScript snapshot came from it
  });
});

describe("a snapshot published under any other identity never answers a Python query", () => {
  const MARK = 55; // the occurrence count of every foreign shard: no real engine run produces it
  const right: SnapshotKey = {
    host: "github.com",
    repoId: REPO_ID,
    sha: SHA_A,
    configFingerprint: "fp-seeded",
    analyzer: { id: PY_ANALYZER.id, version: PY_ANALYZER.version },
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
  const foreign: [string, SnapshotKey][] = [
    ["another repository", { ...right, repoId: REPO_ID + 1 }],
    ["another commit", { ...right, sha: SHA_B }],
    ["another analyzer id", { ...right, analyzer: { id: "pyright-other", version: PY_ANALYZER.version } }],
    ["the TypeScript analyzer", { ...right, analyzer: { ...TS_ANALYZER } }],
    [
      "another engine build",
      { ...right, analyzer: { id: PY_ANALYZER.id, version: `${PYRIGHT_VERSION}+${"f".repeat(12)}` } },
    ],
    ["another schema version", { ...right, schemaVersion: SNAPSHOT_SCHEMA_VERSION + 1 }],
  ];

  async function seed(key: SnapshotKey, paths: readonly string[]): Promise<void> {
    const store = await openShardStore({ factory });
    const shards = new Map<string, Uint8Array>();
    for (const path of paths) {
      shards.set(path, shardFor(path, MARK));
      shards.set(refShardName(path), refShardOf(path, ["foreign/caller.py"]));
    }
    shards.set(REF_COVERAGE_NAME, encodeCoverage(coverageOf()));
    expect((await store.putSnapshot(key, shards)).ok).toBe(true);
    store.close();
  }

  it.each(foreign)(
    "%s: shard and usages queries stay unindexed even though it holds this very path",
    async (_name, key) => {
      await seed(key, [PY_FILE]);
      const w = world();
      expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
      expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(UNINDEXED);
    },
  );

  it("a Python snapshot does not answer a TypeScript query for a path it holds", async () => {
    await seed(right, [TS_FILE]);
    const w = world();
    expect(await askShard(w, blob(TS_FILE), SHA_A)).toEqual(UNINDEXED);
    expect(await askUsages(w, blob(TS_FILE), SHA_A, TS_FILE)).toEqual(UNINDEXED);
  });

  it("two snapshots of the exact identity (different fingerprints) are ambiguous and answer nothing", async () => {
    await seed(right, [PY_FILE]);
    await seed({ ...right, configFingerprint: "fp-seeded-2" }, [PY_FILE]);
    const w = world();
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(UNINDEXED);
  });

  it("the exact identity answers only for the paths it holds, and every foreign snapshot together changes nothing", async () => {
    for (const [, key] of foreign) await seed(key, [PY_FILE, "pkg/n.py"]);
    await seed(right, ["pkg/n.py"]);
    const w = world();
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED); // a path the exact snapshot lacks
    expect(await indexedBytes(w, blob("pkg/n.py"), SHA_A)).toEqual(Array.from(shardFor("pkg/n.py", MARK))); // control
    expect(await askUsages(w, blob("pkg/n.py"), SHA_A, "pkg/n.py")).toMatchObject({
      ok: true,
      status: "usages",
      sha: SHA_A,
    });
  });
});

// ADR-0007 A5 (open PR #279): a Python partial verdict is NOT cacheable. This pins today's behaviour only, without the partial-store
// code (CIB-91): `createAnalysis` publishes shards for a complete verdict alone, so a partial or unavailable Python verdict leaves no
// snapshot and the next lookup is `unindexed`. When the partial store lands, Python must keep this exclusion explicitly.
describe("a Python verdict that is not complete publishes nothing", () => {
  const partialPython = (input: AnalyzeInput): ClientVerdict =>
    input.language === "python"
      ? {
          status: "partial",
          reasons: ["index-partial"],
          shards: [{ path: PY_FILE, bytes: shardFor(PY_FILE, 3) }],
          coverage: { indexed: 1, skipped: 1 },
        }
      : verdictOf(input);

  async function phaseOf(w: World, jobId: string): Promise<unknown> {
    return parseStatusReply(await sendIndex(w, { kind: "indexStatus", jobId }, blob(TS_FILE)));
  }

  it("a partial Python job ends partial with its counts but stores no shard, and shard and usages queries stay unindexed", async () => {
    const w = world({ verdict: partialPython });
    const job = await startJob(w, blob(PY_FILE), SHA_A);
    await vi.waitFor(async () => expect(await phaseOf(w, job)).toMatchObject({ status: "job", phase: "partial" }), {
      timeout: 5000,
    });
    expect(await phaseOf(w, job)).toMatchObject({ indexed: 1, skipped: 1 });
    expect(w.analyzed).toHaveLength(1);
    expect(await entries()).toEqual([]);
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
    expect(await askUsages(w, blob(PY_FILE), SHA_A, PY_FILE)).toEqual(UNINDEXED);
    expect(w.deps.jobs.busy()).toBe(false);
  });

  it("an unavailable Python verdict fails the job and stores nothing", async () => {
    const w = world({
      verdict: (i) => (i.language === "python" ? { status: "unavailable", reason: "analyzer-error" } : verdictOf(i)),
    });
    const job = await startJob(w, blob(PY_FILE), SHA_A);
    await vi.waitFor(async () => expect(await phaseOf(w, job)).toMatchObject({ status: "job", phase: "failed" }), {
      timeout: 5000,
    });
    expect(await entries()).toEqual([]);
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
  });

  it("in a mixed repository a complete TypeScript snapshot is kept while the partial Python one is not", async () => {
    const w = world({ verdict: partialPython });
    await indexAndWait(w, blob(TS_FILE), SHA_A);
    const job = await startJob(w, blob(PY_FILE), SHA_A);
    await vi.waitFor(async () => expect(await phaseOf(w, job)).toMatchObject({ phase: "partial" }), { timeout: 5000 });
    expect((await entries()).map((e) => e.key.analyzer.id)).toEqual(["codebax-ts"]);
    expect(await indexedBytes(w, blob(TS_FILE), SHA_A)).toEqual(expectedBytes(TS_FILE, "typescript"));
    expect(await askShard(w, blob(PY_FILE), SHA_A)).toEqual(UNINDEXED);
  });
});
