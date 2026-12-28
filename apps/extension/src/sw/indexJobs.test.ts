import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { CancelOutcome } from "../analyzer/client";
import { type AnalysisJob, type AnalysisReply, createAnalysis } from "../analyzer/swAnalysis";
import { createSwAnalyzer } from "../analyzer/swWiring";
import { parseStatusReply as parsePageStatusReply } from "../lazy/indexClient";
import type { ApiResult, GithubApi, Head } from "../refResolver";
import type { SnapshotIdentity } from "../snapshot/identity";
import type { LoadOptions, LoadOutcome } from "../snapshotLoader";
import { openShardStore } from "../store/shardStore";
import { createCacheStats } from "./cacheStats";
import { createCallBudget } from "./callBudget";
import { handleIndexMessage, type IndexDeps } from "./indexJobs";
import { parseCancelReply, parseIndexReply, parseStatusReply } from "./indexMessages";
import { createIndexJobs } from "./indexRegistry";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { handleShardQuery } from "./shardQuery";
import { createTipCoalescer } from "./tipReads";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const ID = "ext-id";
const GENEROUS = { maxCallsPerTab: 100_000, maxCallsPerWindow: 100_000, maxCallsPerHour: 100_000, now: () => 0 };
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sender = (tab: number | null = 1, url = PAGE) => ({
  id: ID,
  url,
  frameId: 0,
  ...(tab === null ? {} : { tab: { id: tab } }),
});
const idx = (over: Record<string, unknown> = {}) => ({ kind: "index", href: PAGE, observed: SHA_A, ...over });
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function api(f: { heads?: Head[]; commit?: boolean; repoId?: ApiResult<number> } = {}): GithubApi & { calls: number } {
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
const MAIN = { heads: [{ name: "main", sha: SHA_A }] };
const FILES = new Map([
  ["src/x.ts", Uint8Array.of(1)],
  ["src/y.ts", Uint8Array.of(2)],
  ["tsconfig.json", Uint8Array.of(3)],
]);
const LOADED = { ok: true, files: FILES, coverage: { complete: true } } as unknown as LoadOutcome;

/** A load that waits for `finish`, and resolves `aborted` when its signal aborts (as the real loader does). */
function loader() {
  const calls: { identity: SnapshotIdentity; options: LoadOptions }[] = [];
  let settle: (o: LoadOutcome) => void = () => undefined;
  const load = vi.fn((identity: SnapshotIdentity, options: LoadOptions = {}) => {
    calls.push({ identity, options });
    return new Promise<LoadOutcome>((resolve) => {
      settle = resolve;
      options.signal?.addEventListener("abort", () => resolve({ ok: false, reason: "aborted" }), { once: true });
    });
  });
  return { load, calls, finish: (o: LoadOutcome) => settle(o) };
}

/** An analyze that waits for `finish` and ignores its signal (the analyzer path is exercised separately with createAnalysis). */
function analyzer() {
  const jobs: AnalysisJob[] = [];
  let settle: (r: AnalysisReply) => void = () => undefined;
  const analyze = vi.fn((job: AnalysisJob) => {
    jobs.push(job);
    return new Promise<AnalysisReply>((resolve) => {
      settle = resolve;
    });
  });
  return { analyze, jobs, finish: (r: AnalysisReply) => settle(r) };
}

function setup(over: Partial<IndexDeps> = {}, heads = MAIN) {
  const a = api(heads);
  const ld = loader();
  const an = analyzer();
  let n = 0;
  const timers: (() => void)[] = [];
  const jobs = createIndexJobs({
    newId: () => uuid(++n),
    schedule: (_ms, fire) => {
      timers.push(fire);
      return () => undefined;
    },
  });
  const d: IndexDeps = {
    createApi: () => a,
    openStore: async () => {
      throw new Error("the index handler never opens the store");
    },
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget(GENEROUS),
    load: ld.load,
    analyze: an.analyze,
    jobs,
    ...over,
  };
  return { d, a, ld, an, jobs, timers };
}

const send = (d: IndexDeps, message: unknown, s: unknown = sender()) => handleIndexMessage(d, message, s as never);
async function start(d: IndexDeps, tab = 1) {
  const r = parseIndexReply(await send(d, idx(), sender(tab)));
  if (r === null || !r.ok) throw new Error(JSON.stringify(r));
  return r.jobId;
}
const status = async (d: IndexDeps, jobId: string, tab = 1) =>
  parseStatusReply(await send(d, { kind: "indexStatus", jobId }, sender(tab)));
const cancel = async (d: IndexDeps, jobId: string, tab = 1) =>
  parseCancelReply(await send(d, { kind: "indexCancel", jobId }, sender(tab)));

describe("index: identity rules (ADR-0013) refuse before any download", () => {
  const cases: [string, unknown, string, number][] = [
    ["a hint that is not the tip (page loaded before a push)", idx({ observed: SHA_B }), "stale", 3],
    ["no hint", { kind: "index", href: PAGE }, "identity-unverifiable", 0],
    ["a malformed request", idx({ extra: 1 }), "bad-href", 0],
    [
      "a file with no supported language",
      idx({ href: "https://github.com/o/r/blob/main/README.md" }),
      "unsupported-language",
      3,
    ],
    [
      "Python while its switch is off",
      idx({ href: "https://github.com/o/r/blob/main/a.py" }),
      "unsupported-language",
      3,
    ],
  ];
  it.each(cases)("%s", async (_n, msg, reason, calls) => {
    const { d, a, ld } = setup();
    const r = await send(d, msg, sender(1, (msg as { href?: string }).href ?? PAGE));
    expect(r).toEqual({ ok: false, reason });
    expect(parseIndexReply(r)).not.toBeNull();
    expect(ld.load).not.toHaveBeenCalled();
    expect(a.calls).toBe(calls); // exactly the cold branch resolution (repoId, heads, tags = 3) or none: no extra read, no download
    expect(d.jobs.inFlight()).toBe(0);
  });

  it("a SHA URL whose hint is not its own SHA, a missing hint and a bad request cost zero API calls", async () => {
    const { d, a, ld } = setup();
    const sha = `https://github.com/o/r/blob/${SHA_A}/src/x.ts`;
    expect(await send(d, idx({ href: sha, observed: SHA_B }), sender(1, sha))).toEqual({ ok: false, reason: "stale" });
    expect(await send(d, { kind: "index", href: PAGE })).toEqual({ ok: false, reason: "identity-unverifiable" });
    expect(await send(d, { kind: "index" })).toEqual({ ok: false, reason: "bad-href" });
    expect(a.calls).toBe(0);
    expect(ld.load).not.toHaveBeenCalled();
  });

  it("an unresolvable repository is unavailable and a cool-down is rate-limited, both with no work started", async () => {
    for (const [repoId, reason] of [
      [{ ok: false as const, reason: "not-found" as const }, "unavailable"],
      [{ ok: false as const, reason: "rate-limited" as const }, "rate-limited"],
    ] as const) {
      const { d, ld } = setup({}, { ...MAIN, repoId } as never);
      expect(await send(d, idx())).toEqual({ ok: false, reason });
      expect(ld.load).not.toHaveBeenCalled();
    }
  });

  it("a budget refusal is too-many-requests with no work started and nothing spent", async () => {
    const { d, ld, a } = setup({ budget: createCallBudget({ ...GENEROUS, maxCallsPerTab: 0 }) });
    expect(await send(d, idx())).toEqual({ ok: false, reason: "too-many-requests" });
    expect(a.calls).toBe(0);
    expect(ld.load).not.toHaveBeenCalled();
    expect(d.jobs.inFlight()).toBe(0);
  });

  it.each([
    ["another extension id", { ...sender(), id: "other" }],
    ["a subframe", { ...sender(), frameId: 3 }],
    ["no tab", sender(null)],
    ["a non-numeric tab id", { ...sender(), tab: { id: "1" } }],
    ["a page that is not the href", sender(1, "https://github.com/o/r/blob/main/other.ts")],
  ])("refuses %s as forbidden before any API call", async (_n, s) => {
    const { d, a, ld } = setup();
    expect(await send(d, idx(), s)).toEqual({ ok: false, reason: "forbidden" });
    expect(a.calls).toBe(0);
    expect(ld.load).not.toHaveBeenCalled();
  });
});

describe("index: start, progress and completion", () => {
  it("starts on a fresh tip match, replies at once with the echo, and reports only measured progress", async () => {
    const { d, ld, an } = setup();
    const r = await send(d, idx());
    expect(r).toEqual({ ok: true, status: "started", jobId: uuid(1), sha: SHA_A, path: "src/x.ts" });
    expect(ld.calls).toHaveLength(1);
    expect(ld.calls[0]?.identity).toEqual({ host: "github.com", repoId: 42, sha: SHA_A, owner: "o", repo: "r" });
    const p = (o: Parameters<NonNullable<LoadOptions["onProgress"]>>[0]) => ld.calls[0]?.options.onProgress?.(o);

    expect(await status(d, uuid(1))).toEqual({
      ok: true,
      status: "job",
      jobId: uuid(1),
      phase: "downloading",
      unit: "none",
    });
    p({ phase: "downloading", done: 10, total: 100 });
    expect(await status(d, uuid(1))).toMatchObject({ phase: "downloading", unit: "bytes", done: 10, total: 100 });
    p({ phase: "downloading", done: 40 }); // no Content-Length: no total, never a percentage
    const noTotal = await status(d, uuid(1));
    expect(noTotal).toMatchObject({ phase: "downloading", unit: "bytes", done: 40 });
    expect(noTotal).not.toHaveProperty("total");
    p({ phase: "downloading", done: 120, total: 100 }); // a header smaller than the bytes seen is not a total
    expect(await status(d, uuid(1))).not.toHaveProperty("total");
    p({ phase: "extracting" });
    expect(await status(d, uuid(1))).toEqual({
      ok: true,
      status: "job",
      jobId: uuid(1),
      phase: "extracting",
      unit: "none",
    });

    ld.finish(LOADED);
    await flush();
    // indexing: N is the kept-file count (3), `done` is absent until the protocol reports it
    const indexing = await status(d, uuid(1));
    expect(indexing).toEqual({ ok: true, status: "job", jobId: uuid(1), phase: "indexing", unit: "files", total: 3 });
    expect(an.jobs[0]).toMatchObject({ language: "typescript", identity: ld.calls[0]?.identity });

    an.finish({ status: "complete", indexed: 2, skipped: 1, cached: true });
    await flush();
    expect(await status(d, uuid(1))).toEqual({
      ok: true,
      status: "job",
      jobId: uuid(1),
      phase: "complete",
      unit: "none",
      indexed: 2,
      skipped: 1,
    });
    expect(d.jobs.inFlight()).toBe(0);
  });

  it("reports the analyzer's real done/total while indexing, then a terminal status without counts", async () => {
    const { d, ld, an } = setup();
    await start(d);
    ld.finish(LOADED);
    await flush();
    an.jobs[0]?.onProgress?.(0, 2);
    expect(await status(d, uuid(1))).toEqual({
      ok: true,
      status: "job",
      jobId: uuid(1),
      phase: "indexing",
      unit: "files",
      done: 0,
      total: 2,
    });
    an.jobs[0]?.onProgress?.(2, 2);
    expect(await status(d, uuid(1))).toMatchObject({ phase: "indexing", unit: "files", done: 2, total: 2 });
    an.finish({ status: "complete", indexed: 2, skipped: 0, cached: true });
    await flush();
    const done = await status(d, uuid(1));
    expect(done).toMatchObject({ phase: "complete", indexed: 2, skipped: 0 });
    expect(done).not.toHaveProperty("done");
    an.jobs[0]?.onProgress?.(1, 2); // after the end: ignored
    expect(await status(d, uuid(1))).toMatchObject({ phase: "complete" });
  });

  it("Python: totals only the .py/.pyi files, then reports the analyzer's counts (no invented done)", async () => {
    const files = new Map([
      ["a.py", Uint8Array.of(1)],
      ["pkg/b.pyi", Uint8Array.of(2)],
      ["README.md", Uint8Array.of(3)],
    ]);
    const { d, ld, an } = setup({ pythonEnabled: true });
    const href = "https://github.com/o/r/blob/main/a.py";
    await send(d, idx({ href }), sender(1, href));
    ld.finish({ ok: true, files, coverage: { complete: true } } as unknown as LoadOutcome);
    await flush();
    const first = await status(d, uuid(1));
    expect(first).toMatchObject({ phase: "indexing", unit: "files", total: 2 });
    expect(first).not.toHaveProperty("done");
    an.jobs[0]?.onProgress?.(1, 2);
    expect(await status(d, uuid(1))).toMatchObject({ phase: "indexing", unit: "files", done: 1, total: 2 });
  });

  it("reports a partial analysis as partial with its counts, never as complete", async () => {
    const { d, ld, an } = setup();
    await start(d);
    ld.finish(LOADED);
    await flush();
    an.finish({ status: "partial", reasons: ["input-incomplete"], indexed: 1, skipped: 2, cached: true });
    await flush();
    expect(await status(d, uuid(1))).toMatchObject({ phase: "partial", indexed: 1, skipped: 2 });
  });

  it("a second job while one runs is busy, with no API call and no second download; any tab is refused", async () => {
    const { d, a, ld } = setup();
    await start(d, 1);
    const before = a.calls;
    expect(await send(d, idx(), sender(1))).toEqual({ ok: false, reason: "busy" });
    expect(await send(d, idx(), sender(2))).toEqual({ ok: false, reason: "busy" });
    expect(a.calls).toBe(before);
    expect(ld.load).toHaveBeenCalledTimes(1);
  });
});

describe("index: tab scope", () => {
  it("another tab cannot read or cancel a job: unknown and not-running, and the job keeps running", async () => {
    const { d, ld } = setup();
    const job = await start(d, 1);
    expect(await status(d, job, 2)).toEqual({ ok: true, status: "unknown", jobId: job });
    expect(await cancel(d, job, 2)).toEqual({ ok: true, status: "cancel", jobId: job, outcome: "not-running" });
    expect(ld.calls[0]?.options.signal?.aborted).toBe(false);
    expect(await status(d, job, 1)).toMatchObject({ phase: "downloading" });
  });

  it("another tab cannot read a finished job either", async () => {
    const { d, ld } = setup();
    const job = await start(d, 1);
    ld.finish({ ok: false, reason: "http-error" });
    await flush();
    expect(await status(d, job, 1)).toMatchObject({ phase: "failed", reason: "http-error" });
    expect(await status(d, job, 2)).toEqual({ ok: true, status: "unknown", jobId: job });
  });

  it("status and cancel need our own top-frame github.com page and a well-formed request", async () => {
    const { d } = setup();
    const job = await start(d);
    for (const kind of ["indexStatus", "indexCancel"]) {
      const m = { kind, jobId: job };
      expect(await send(d, m, sender(1, "https://example.com/"))).toEqual({ ok: false, reason: "forbidden" });
      expect(await send(d, m, { ...sender(), id: "other" })).toEqual({ ok: false, reason: "forbidden" });
      expect(await send(d, m, { ...sender(), frameId: 2 })).toEqual({ ok: false, reason: "forbidden" });
      expect(await send(d, m, sender(null))).toEqual({ ok: false, reason: "forbidden" });
      expect(await send(d, { ...m, jobId: "x" })).toEqual({ ok: false, reason: "bad-href" });
      expect(await send(d, { ...m, extra: 1 })).toEqual({ ok: false, reason: "bad-href" });
    }
  });
});

describe("index: cancel", () => {
  it("acks a cancel during download within the bound, ends cancelled and frees the slot", async () => {
    const { d, ld, timers } = setup();
    const job = await start(d);
    expect(await cancel(d, job)).toEqual({ ok: true, status: "cancel", jobId: job, outcome: "acked" });
    expect(timers).toHaveLength(1); // the 250 ms ack timer was armed, and never fired
    expect(ld.calls[0]?.options.signal?.aborted).toBe(true);
    expect(await status(d, job)).toEqual({ ok: true, status: "job", jobId: job, phase: "cancelled", unit: "none" });
    expect(d.jobs.inFlight()).toBe(0);
    expect(await cancel(d, job)).toMatchObject({ outcome: "not-running" }); // a second cancel after the end
  });

  it("answers ack-timeout when the job does not stop within the bound, then still releases when it ends", async () => {
    const { d, ld, an, timers } = setup();
    await start(d);
    ld.finish(LOADED);
    await flush();
    const pending = cancel(d, uuid(1));
    await flush();
    timers[0]?.(); // the ack bound passes; the analyze (which ignores its signal here) has not returned
    expect(await pending).toEqual({ ok: true, status: "cancel", jobId: uuid(1), outcome: "ack-timeout" });
    expect(d.jobs.inFlight()).toBe(1); // honest: still holding resources until it really ends
    an.finish({ status: "unavailable", reason: "cancelled" });
    await flush();
    expect(d.jobs.inFlight()).toBe(0);
    expect(await status(d, uuid(1))).toMatchObject({ phase: "cancelled" });
  });

  const withClient = (outcome: CancelOutcome) => {
    let started = false;
    let input: { key: unknown } | undefined;
    let settle: (v: never) => void = () => undefined;
    const client = {
      analyze: (i: { key: unknown }) =>
        new Promise((r) => {
          started = true;
          input = i;
          settle = r;
        }),
      cancel: vi.fn(async () => {
        settle({ status: "unavailable", reason: "cancelled" } as never);
        return outcome;
      }),
      dispose: () => undefined,
    };
    const analyze = createAnalysis({ client: () => client as never, openStore: async () => ({}) as never });
    return { analyze, client, started: () => started, key: () => input?.key };
  };

  it.each([
    ["acked", "acked"],
    ["ack-timeout", "ack-timeout"],
    ["not-running", "acked"],
  ] as const)("a cancel during indexing reports the offscreen client's outcome %s as %s", async (outcome, reply) => {
    const wc = withClient(outcome);
    const { d, ld } = setup({ analyze: wc.analyze });
    const job = await start(d);
    ld.finish(LOADED);
    await flush();
    expect(await status(d, job)).toMatchObject({ phase: "indexing", unit: "files", total: 3 });
    await vi.waitFor(() => expect(wc.started()).toBe(true)); // the fingerprint is async: the client must be running
    expect(await cancel(d, job)).toEqual({ ok: true, status: "cancel", jobId: job, outcome: reply });
    expect(wc.client.cancel).toHaveBeenCalledTimes(1);
    // the key of THIS job's snapshot: the one the client was asked to analyse, bound to the verified identity
    expect(wc.client.cancel).toHaveBeenCalledWith(wc.key());
    expect(wc.key()).toMatchObject({ host: "github.com", repoId: 42, sha: SHA_A, analyzer: { id: "codebax-ts" } });
    expect((wc.key() as { configFingerprint: string }).configFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(d.jobs.inFlight()).toBe(0);
    expect(await status(d, job)).toMatchObject({ phase: "cancelled" });
  });
});

describe("index: cancel keys and races", () => {
  it("another tab's cancel never reaches the offscreen client; the owner's cancel does, once", async () => {
    const cancelled = vi.fn(async (_key: unknown) => "acked" as const);
    let settle: (v: never) => void = () => undefined;
    let started = false;
    const client = {
      analyze: () =>
        new Promise((r) => {
          started = true;
          settle = r;
        }),
      cancel: async (key: unknown) => {
        settle({ status: "unavailable", reason: "cancelled" } as never);
        return cancelled(key);
      },
      dispose: () => undefined,
    };
    const analyze = createAnalysis({ client: () => client as never, openStore: async () => ({}) as never });
    const { d, ld } = setup({ analyze });
    const job = await start(d, 1);
    ld.finish(LOADED);
    await vi.waitFor(() => expect(started).toBe(true));
    expect(await cancel(d, job, 2)).toMatchObject({ outcome: "not-running" });
    expect(cancelled).not.toHaveBeenCalled();
    expect(await status(d, job, 1)).toMatchObject({ phase: "indexing" });
    expect(await cancel(d, job, 1)).toMatchObject({ outcome: "acked" });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("two index requests in the same tick from one tab: exactly one job and download, the loser is busy", async () => {
    const { d, a, ld } = setup();
    const replies = await Promise.all([send(d, idx(), sender(1)), send(d, idx(), sender(1))]);
    expect(replies.filter((r) => r.ok)).toHaveLength(1);
    expect(replies.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "busy" }]);
    expect(ld.load).toHaveBeenCalledTimes(1);
    expect(d.jobs.inFlight()).toBe(1);
    // Hand-derived (CIB-24): the second request joins the first's repository-id, branch-list and tag-list reads (each issued after both
    // arrived), so each is made once: 3 calls in all.
    expect(a.calls).toBe(3);
  });
});

describe("index: resources are released on complete, cancel and failure", () => {
  const ends: [string, (h: ReturnType<typeof setup>) => Promise<void>, string][] = [
    [
      "complete",
      async (h) => {
        h.ld.finish(LOADED);
        await flush();
        h.an.finish({ status: "complete", indexed: 1, skipped: 0, cached: true });
      },
      "complete",
    ],
    ["download failure", async (h) => h.ld.finish({ ok: false, reason: "network-error" }), "failed"],
    [
      "analysis failure",
      async (h) => {
        h.ld.finish(LOADED);
        await flush();
        h.an.finish({ status: "unavailable", reason: "payload-too-large" });
      },
      "failed",
    ],
    [
      "cancel",
      async (h) => {
        await cancel(h.d, uuid(1));
      },
      "cancelled",
    ],
  ];
  it.each(ends)("%s: signal aborted, slot empty, and a new job can start", async (_n, end, phase) => {
    const h = setup();
    const job = await start(h.d);
    await end(h);
    await flush();
    expect(h.ld.calls[0]?.options.signal?.aborted).toBe(true);
    expect(h.d.jobs.inFlight()).toBe(0);
    expect(h.d.jobs.busy()).toBe(false);
    expect(await status(h.d, job)).toMatchObject({ phase });
    expect(await start(h.d)).toBe(uuid(2));
  });
});

describe("index: no analyzer host", () => {
  it("a no-host analysis ends the job failed with reason no-host, which both wire parsers accept", async () => {
    const sw = createSwAnalyzer({
      runtime: { id: ID } as never,
      host: { kind: "none" },
      openStore: async () => {
        throw new Error("never opened");
      },
    });
    const { d, ld } = setup({ analyze: sw.analyze });
    const job = await start(d, 1);
    ld.finish(LOADED);
    await flush();
    const raw = await send(d, { kind: "indexStatus", jobId: job }, sender(1));
    expect(raw).toMatchObject({ ok: true, status: "job", phase: "failed", reason: "no-host" });
    expect(parseStatusReply(raw)).toMatchObject({ ok: true, phase: "failed", reason: "no-host" });
    expect(parsePageStatusReply(raw)).toMatchObject({ ok: true, status: "job", phase: "failed" });
  });
});

describe("index: the index is built but the store does not keep it (CB02-T03)", () => {
  const verdict = {
    status: "complete",
    shards: [{ path: "src/x.ts", bytes: Uint8Array.of(9) }],
    coverage: { indexed: 2, skipped: 1 },
  };
  const analysisWith = (openStore: () => Promise<never>) =>
    createAnalysis({
      client: () => ({ analyze: async () => verdict, cancel: async () => "acked", dispose: () => undefined }) as never,
      openStore,
    });
  const storeFailing = (reason: string) => async () =>
    ({ putSnapshot: async () => ({ ok: false, reason }), close: () => undefined }) as never;

  it.each([
    ["the store cannot be opened", async () => Promise.reject(new Error("blocked"))],
    ["the store is over quota", storeFailing("quota")],
    ["the snapshot is over the store budget", storeFailing("over-budget")],
  ] as const)("is not reported complete when %s", async (_name, openStore) => {
    const { d, ld } = setup({ analyze: analysisWith(openStore as never) });
    const job = await start(d);
    ld.finish(LOADED);
    await vi.waitFor(async () => expect(await status(d, job)).toMatchObject({ phase: "failed" }));
    const raw = await send(d, { kind: "indexStatus", jobId: job }, sender(1));
    expect(raw).toMatchObject({ ok: true, status: "job", phase: "failed", reason: "not-stored" });
    expect(raw).not.toHaveProperty("indexed");
    expect(parsePageStatusReply(raw)).toMatchObject({ ok: true, status: "job", phase: "failed" });
  });

  it("leaves a following shard query unindexed when the real store refused the snapshot", async () => {
    const factory = new IDBFactory();
    const openStore = async () => {
      const store = await openShardStore({ factory });
      const close = store.close.bind(store);
      return Object.assign(store, {
        putSnapshot: async () => ({ ok: false as const, reason: "quota" as const }),
        close,
      });
    };
    const { d, ld } = setup({ analyze: analysisWith(openStore as never), openStore: openStore as never });
    const job = await start(d);
    ld.finish(LOADED);
    await vi.waitFor(async () => expect(await status(d, job)).toMatchObject({ phase: "failed", reason: "not-stored" }));
    const shard = await handleShardQuery(d, { kind: "shard", href: PAGE, observed: SHA_A }, sender(1) as never);
    expect(shard).toEqual({ ok: true, status: "unindexed" });
  });

  it("still reports complete when the store keeps the snapshot", async () => {
    const stored = async () => ({ putSnapshot: async () => ({ ok: true }), close: () => undefined }) as never;
    const { d, ld } = setup({ analyze: analysisWith(stored) });
    const job = await start(d);
    ld.finish(LOADED);
    await vi.waitFor(async () => expect(await status(d, job)).toMatchObject({ phase: "complete" }));
  });
});

describe("index: build diagnostics (CIB-230)", () => {
  const clocked = () => {
    let t = 0;
    return { stats: createCacheStats(() => t), advance: (ms: number) => (t += ms) };
  };

  it("a completed build records its duration and no failure", async () => {
    const c = clocked();
    const { d, ld, an } = setup({ stats: c.stats });
    await start(d);
    c.advance(120);
    ld.finish(LOADED);
    await flush();
    an.finish({ status: "complete", indexed: 2, skipped: 1, cached: true });
    await flush();
    expect(c.stats.snapshot()).toMatchObject({ lastBuildMs: 120, lastFailure: null });
  });

  it("a failed build records its reason code, not a duration", async () => {
    const c = clocked();
    const { d, ld } = setup({ stats: c.stats });
    await start(d);
    c.advance(50);
    ld.finish({ ok: false, reason: "rate-limited" } as LoadOutcome);
    await flush();
    expect(c.stats.snapshot()).toMatchObject({ lastBuildMs: null, lastFailure: "rate-limited" });
  });

  it("a build that was cancelled records nothing, and one still running records nothing yet", async () => {
    const c = clocked();
    const { d, ld } = setup({ stats: c.stats });
    const id = await start(d);
    c.advance(10_000);
    expect(c.stats.snapshot()).toMatchObject({ lastBuildMs: null, lastFailure: null });
    await cancel(d, id);
    await flush();
    expect(c.stats.snapshot()).toMatchObject({ lastBuildMs: null, lastFailure: null });
    expect(ld.calls).toHaveLength(1);
  });

  it("a built-but-not-stored job is a failure (not-stored), never a success duration", async () => {
    const c = clocked();
    const { d, ld, an } = setup({ stats: c.stats });
    await start(d);
    c.advance(80);
    ld.finish(LOADED);
    await flush();
    an.finish({ status: "complete", indexed: 2, skipped: 0, cached: false });
    await flush();
    expect(c.stats.snapshot()).toMatchObject({ lastBuildMs: null, lastFailure: "not-stored" });
  });
});
