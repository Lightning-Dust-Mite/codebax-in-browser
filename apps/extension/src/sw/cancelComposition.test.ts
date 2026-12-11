// CIB-26 composition: the REAL job registry, the REAL index handler and the REAL loadSnapshot (fetch, gunzip, tar) joined, with
// only the network (a streamed fake fetchFn) and the analyzer faked. A cancel sent while the body is downloading and one sent
// while the archive is extracting must each be acknowledged, end the job `cancelled`, free the slot and never reach the analyzer.
// Wall-clock latency in a real browser is NOT measured here (see docs/engineering/SNAPSHOT-CAPS.md).
import { describe, expect, it, vi } from "vitest";
import { repoTarball } from "../../tests/support/tarWriter";
import type { AnalysisReply } from "../analyzer/swAnalysis";
import type { ApiResult, GithubApi } from "../refResolver";
import { loadSnapshot } from "../snapshotLoader";
import { createCallBudget } from "./callBudget";
import { handleIndexMessage, type IndexDeps } from "./indexJobs";
import { parseCancelReply, parseIndexReply, parseStatusReply } from "./indexMessages";
import { createIndexJobs } from "./indexRegistry";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { createTipCoalescer } from "./tipReads";

const SHA = "a".repeat(40);
const ID = "ext-id";
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const JOB = "00000000-0000-4000-8000-000000000001";
const sender = { id: ID, url: PAGE, frameId: 0, tab: { id: 1 } };
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const api: GithubApi = {
  repoId: async () => ({ ok: true, value: 42 }) as ApiResult<number>,
  isCommit: async () => ({ ok: true, value: false }),
  matchingHeads: async (_o, _r, prefix) => ({
    ok: true,
    value: { heads: [{ name: "main", sha: SHA }].filter((h) => h.name.startsWith(prefix)), complete: true },
  }),
  matchingTags: async () => ({ ok: true, value: { heads: [], complete: true } }),
  pin: () => undefined,
} as GithubApi;

function respond(body: ReadableStream<Uint8Array>, url: string): Response {
  const res = new Response(body, { status: 200 });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

function setup(fetchFn: typeof fetch, onProgress?: (phase: string) => void) {
  const outcomes: { ok: boolean; reason?: string }[] = [];
  const analyze = vi.fn(async (): Promise<AnalysisReply> => ({ status: "unavailable", reason: "cancelled" }));
  const d: IndexDeps = {
    createApi: () => api,
    openStore: async () => {
      throw new Error("a cancelled job must never open the index store");
    },
    runtimeId: ID,
    bound: createRouteBound(),
    refMemo: createRefMemo(),
    tips: createTipCoalescer(),
    budget: createCallBudget({
      maxCallsPerTab: 100_000,
      maxCallsPerWindow: 100_000,
      maxCallsPerHour: 100_000,
      now: () => 0,
    }),
    load: async (identity, options = {}) => {
      const out = await loadSnapshot(identity, {
        ...options,
        fetch: { fetchFn },
        onProgress: (p) => {
          options.onProgress?.(p);
          onProgress?.(p.phase);
        },
      });
      outcomes.push(out.ok ? { ok: true } : { ok: false, reason: out.reason });
      return out;
    },
    analyze,
    jobs: createIndexJobs({ newId: () => JOB, schedule: () => () => undefined }),
  };
  const send = (message: unknown) => handleIndexMessage(d, message, sender as never);
  const start = async () => {
    const r = parseIndexReply(await send({ kind: "index", href: PAGE, observed: SHA }));
    if (r === null || !r.ok) throw new Error(JSON.stringify(r));
  };
  const cancel = async () => parseCancelReply(await send({ kind: "indexCancel", jobId: JOB }));
  const status = async () => parseStatusReply(await send({ kind: "indexStatus", jobId: JOB }));
  return { d, analyze, outcomes, start, cancel, status };
}

describe("cancel composes through the real registry, handler and loader", () => {
  it("a cancel while the body is downloading is acked, ends cancelled, frees the slot and never analyses", async () => {
    const gz = repoTarball(`r-${SHA}`, { "src/x.ts": "export const x = 1;\n" });
    let pulled = 0;
    // One chunk arrives, then the connection stalls: only a cancel can end this download.
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1;
          if (pulled === 1) {
            controller.enqueue(gz.subarray(0, 8));
            return Promise.resolve();
          }
          return new Promise<void>(() => undefined);
        },
      },
      { highWaterMark: 0 },
    );
    const t = setup((async (input: Parameters<typeof fetch>[0]) => respond(body, String(input))) as typeof fetch);
    await t.start();
    await vi.waitFor(() => expect(pulled).toBeGreaterThan(0));
    await flush();
    expect(await t.status()).toMatchObject({ ok: true, phase: "downloading" });
    expect(await t.cancel()).toEqual({ ok: true, status: "cancel", jobId: JOB, outcome: "acked" });
    expect(await t.status()).toMatchObject({ ok: true, phase: "cancelled" });
    expect(t.d.jobs.inFlight()).toBe(0);
    expect(t.analyze).not.toHaveBeenCalled();
  });

  it("a cancel while the archive is extracting is acked, ends cancelled, frees the slot and never analyses", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 400; i++) files[`src/f${i}.ts`] = `export const v${i} = ${i};\n`;
    const gz = repoTarball(`r-${SHA}`, files);
    let cancelAtExtract: Promise<unknown> | undefined;
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) =>
      respond(new Response(gz as BlobPart).body as ReadableStream<Uint8Array>, String(input))) as typeof fetch;
    // The cancel is sent from inside the real "extracting" progress callback, so the extraction is genuinely under way.
    const t = setup(fetchFn, (phase) => {
      if (phase === "extracting") cancelAtExtract = t.cancel();
    });
    await t.start();
    await vi.waitFor(() => expect(cancelAtExtract).toBeDefined());
    expect(await cancelAtExtract).toEqual({ ok: true, status: "cancel", jobId: JOB, outcome: "acked" });
    expect(await t.status()).toMatchObject({ ok: true, phase: "cancelled" });
    expect(t.d.jobs.inFlight()).toBe(0);
    expect(t.outcomes).toEqual([{ ok: false, reason: "aborted" }]); // the loader itself stopped: no files were returned
    expect(t.analyze).not.toHaveBeenCalled(); // so no partial snapshot is handed on, let alone saved as complete
  });
});
