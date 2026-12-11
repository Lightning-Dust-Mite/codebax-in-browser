// CIB-26 harness contract: the hosted Chrome harness (tools/chrome-e2e/swHarness.ts `watchPhases`) cannot read the job registry, so it
// wraps three platform globals and stamps a mark when production code calls them. A timer callback cannot run in the middle of a
// synchronous run, so the last mark at fire time names the registry phase ONLY IF every registry phase change and its mark happen in the
// same macrotask. This test pins that with the REAL registry, index handler, loadSnapshot and createAnalysis (a fake analyzer client only
// answers the offscreen round trip; cancelComposition.test.ts fakes `analyze` itself, so it cannot see the digest). The three globals are
// stubbed with loggers that delegate unchanged; a self-rearming setTimeout(0) numbers the macrotasks.
//   downloading  registry set by the loader's report(downloading)  <->  the tarball `fetch`
//   extracting   registry set by the loader's report(extracting)   <->  `new DecompressionStream("gzip")` in gunzipBounded
//   indexing     registry set by runIndex                          <->  `crypto.subtle.digest` in configFingerprint
// This file moves no production code and measures no wall-clock latency.
import { afterEach, describe, expect, it, vi } from "vitest";
import { repoTarball } from "../../tests/support/tarWriter";
import type { AnalyzerClient } from "../analyzer/client";
import { createAnalysis } from "../analyzer/swAnalysis";
import type { ApiResult, GithubApi } from "../refResolver";
import { loadSnapshot } from "../snapshotLoader";
import { createCallBudget } from "./callBudget";
import { handleIndexMessage, type IndexDeps } from "./indexJobs";
import { parseIndexReply } from "./indexMessages";
import { createIndexJobs, type IndexJobs } from "./indexRegistry";
import { createRefMemo } from "./refMemo";
import { createRouteBound } from "./routeBound";
import { createTipCoalescer } from "./tipReads";

const SHA = "a".repeat(40);
const ID = "ext-id";
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const JOB = "00000000-0000-4000-8000-000000000001";
const TAB = 1;
const sender = { id: ID, url: PAGE, frameId: 0, tab: { id: TAB } };
const TARBALL_URL = /^https:\/\/codeload\.github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/tar\.gz\/[0-9a-f]{40}$/;

type Event = { kind: "set" | "mark"; phase: string; task: number; registry: string | undefined };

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

// The offscreen round trip only: the real createAnalysis (payloadOf, configFingerprint, key, retry loop) runs in front of it.
const fakeClient = {
  analyze: async () => ({ status: "unavailable", reason: "cancelled" }),
  cancel: async () => "not-running",
} as unknown as AnalyzerClient;

let stopTicks: (() => void) | undefined;
afterEach(() => {
  stopTicks?.();
  stopTicks = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function runJob(): Promise<{ events: Event[]; fetchCalls: number }> {
  const events: Event[] = [];
  let task = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = (): void => {
    task += 1;
    timer = setTimeout(tick, 0);
  };
  timer = setTimeout(tick, 0);
  stopTicks = () => clearTimeout(timer);

  const real = createIndexJobs({ newId: () => JOB, schedule: () => () => undefined });
  const registryPhase = (): string | undefined => real.status(TAB, JOB)?.phase;
  const jobs: IndexJobs = {
    ...real,
    start: (tab, run) =>
      real.start(tab, (control) =>
        run({
          ...control,
          set: (status) => {
            events.push({ kind: "set", phase: status.phase, task, registry: registryPhase() });
            control.set(status);
          },
        }),
      ),
  };

  const files: Record<string, string> = {};
  for (let i = 0; i < 20; i++) files[`src/f${i}.ts`] = `export const v${i} = ${i};\n`;
  const gz = repoTarball(`r-${SHA}`, files);
  let fetchCalls = 0;
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (typeof input === "string" && TARBALL_URL.test(input)) {
      fetchCalls += 1;
      events.push({ kind: "mark", phase: "downloading", task, registry: registryPhase() });
    }
    void init;
    const res = new Response(gz as BlobPart, { status: 200 });
    Object.defineProperty(res, "url", { value: String(input) });
    return res;
  });
  const RealDecompression = globalThis.DecompressionStream;
  vi.stubGlobal(
    "DecompressionStream",
    class extends RealDecompression {
      constructor(format: CompressionFormat) {
        events.push({ kind: "mark", phase: "extracting", task, registry: registryPhase() });
        super(format);
      }
    },
  );
  const realDigest = crypto.subtle.digest.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "digest").mockImplementation(((...args: Parameters<typeof realDigest>) => {
    events.push({ kind: "mark", phase: "indexing", task, registry: registryPhase() });
    return realDigest(...args);
  }) as typeof crypto.subtle.digest);

  const deps: IndexDeps = {
    createApi: () => api,
    openStore: async () => {
      throw new Error("not used");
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
    load: (identity, options) => loadSnapshot(identity, options),
    analyze: createAnalysis({
      client: () => fakeClient,
      openStore: async () => {
        throw new Error("not used");
      },
    }),
    jobs,
  };
  const reply = parseIndexReply(
    await handleIndexMessage(deps, { kind: "index", href: PAGE, observed: SHA }, sender as never),
  );
  if (reply === null || !reply.ok) throw new Error(JSON.stringify(reply));
  await vi.waitFor(() => expect(real.inFlight()).toBe(0), { timeout: 10_000 });
  return { events, fetchCalls };
}

describe("registry phase changes are paired with a harness mark in the same macrotask", () => {
  it("each phase is set, then marked, in one synchronous run, with the registry already in that phase", async () => {
    const { events, fetchCalls } = await runJob();
    expect(fetchCalls).toBe(1);
    for (const phase of ["downloading", "extracting", "indexing"]) {
      const marks = events.filter((e) => e.kind === "mark" && e.phase === phase);
      expect(marks, `one ${phase} mark`).toHaveLength(1);
      const first = events.find((e) => e.kind === "set" && e.phase === phase);
      expect(first, `${phase} is set`).toBeDefined();
      const mark = marks[0] as Event;
      expect(events.indexOf(first as Event), `${phase}: set before its mark`).toBeLessThan(events.indexOf(mark));
      expect(mark.registry, `${phase}: registry already in the phase at the mark`).toBe(phase);
      expect(mark.task, `${phase}: same macrotask as the set`).toBe((first as Event).task);
    }
  });

  it("the marks arrive in phase order, so the last mark at any fire time is the latest phase begun", async () => {
    const { events } = await runJob();
    expect(events.filter((e) => e.kind === "mark").map((e) => e.phase)).toEqual([
      "downloading",
      "extracting",
      "indexing",
    ]);
  });
});
