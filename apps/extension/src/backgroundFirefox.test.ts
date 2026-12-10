import { afterEach, describe, expect, it, vi } from "vitest";
import { parseIndexReply, parseStatusReply } from "./sw/indexMessages";

// CIB-152: the Firefox event-page wiring of entrypoints/background.ts, driven through the real control-plane listener. Only the
// network and the snapshot loader are replaced. This covers the unload-relevant contract in-process (keep-alive while a job is
// pending, nothing while idle, a fresh page after an unload reports the old job as unknown). It is NOT a real Firefox run.

const SHA = "a".repeat(40);
const PAGE = "https://github.com/o/r/blob/main/src/x.ts";
const ID = "abcdefghijklmnopabcdefghijklmnop";
const SENDER = { id: ID, url: PAGE, frameId: 0, tab: { id: 1 } };

type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;
type Pending = { resolve: (o: unknown) => void };

const pendingLoads: Pending[] = [];

vi.mock("./snapshotLoader", () => ({
  loadSnapshot: (_identity: unknown, options: { signal?: AbortSignal } = {}) =>
    new Promise((resolve) => {
      pendingLoads.push({ resolve });
      options.signal?.addEventListener("abort", () => resolve({ ok: false, reason: "aborted" }), { once: true });
    }),
}));

vi.mock("./githubApi", () => ({
  createGithubApi: () => ({
    repoId: async () => ({ ok: true, value: 42 }),
    isCommit: async () => ({ ok: true, value: false }),
    matchingHeads: async (_o: string, _r: string, prefix: string) => ({
      ok: true,
      value: { heads: [{ name: "main", sha: SHA }].filter((h) => h.name.startsWith(prefix)), complete: true },
    }),
    matchingTags: async () => ({ ok: true, value: { heads: [], complete: true } }),
    pin: () => undefined,
  }),
}));

async function boot(firefox: boolean) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  if (firefox) vi.stubEnv("FIREFOX", "true");
  let listener: Listener | undefined;
  const getPlatformInfo = vi.fn(async () => ({}));
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("browser", {
    tabs: { onRemoved: { addListener: () => undefined } },
    runtime: {
      id: ID,
      getPlatformInfo,
      getURL: (p: string) => `moz-extension://${ID}${p}`,
      onMessage: {
        addListener: (l: Listener): void => {
          listener = l;
        },
      },
    },
  });
  const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
  mod.default();
  if (listener === undefined) throw new Error("no listener");
  const l = listener;
  const ask = async (message: unknown): Promise<unknown> => {
    const send = vi.fn();
    expect(l(message, SENDER, send)).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    return send.mock.calls[0]?.[0];
  };
  return { ask, getPlatformInfo };
}

async function startJob(ask: (m: unknown) => Promise<unknown>): Promise<string> {
  const reply = parseIndexReply(await ask({ kind: "index", href: PAGE, observed: SHA }));
  if (reply === null || !reply.ok) throw new Error(JSON.stringify(reply));
  await vi.waitFor(() => expect(pendingLoads.length).toBeGreaterThan(0));
  return reply.jobId;
}

afterEach(() => {
  pendingLoads.length = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Firefox background event page (in-process, not a real Firefox)", () => {
  it("does nothing while idle, then pings at once and every 10 s while a download is pending, and stops when it fails", async () => {
    const { ask, getPlatformInfo } = await boot(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getPlatformInfo).not.toHaveBeenCalled();

    await startJob(ask);
    expect(getPlatformInfo).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(65_000); // longer than the 30 s unload threshold measured in E1
    expect(getPlatformInfo).toHaveBeenCalledTimes(7);

    pendingLoads[0]?.resolve({ ok: false, reason: "network" });
    await vi.advanceTimersByTimeAsync(0);
    const calls = getPlatformInfo.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getPlatformInfo).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the keep-alive when the job is cancelled mid-download", async () => {
    const { ask, getPlatformInfo } = await boot(true);
    const jobId = await startJob(ask);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getPlatformInfo.mock.calls.length).toBeGreaterThanOrEqual(3);
    await ask({ kind: "indexCancel", jobId });
    await vi.advanceTimersByTimeAsync(0);
    const calls = getPlatformInfo.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getPlatformInfo).toHaveBeenCalledTimes(calls);
  });

  it("a fresh event page after an unload does not know the old job and accepts a new one", async () => {
    const first = await boot(true);
    const jobId = await startJob(first.ask);
    const running = parseStatusReply(await first.ask({ kind: "indexStatus", jobId }));
    expect(running).toMatchObject({ ok: true, status: "job", phase: "downloading" });

    // Simulate the unload: the old module instance and its timers are gone; a new page loads the background again.
    vi.clearAllTimers();
    vi.resetModules();
    pendingLoads.length = 0;
    const second = await boot(true);
    const after = await second.ask({ kind: "indexStatus", jobId });
    expect(parseStatusReply(after)).toEqual({ ok: true, status: "unknown", jobId });
    await startJob(second.ask);
    expect(second.getPlatformInfo).toHaveBeenCalledTimes(1);
  });

  it("the non-Firefox build never calls the keep-alive API", async () => {
    const { ask, getPlatformInfo } = await boot(false);
    await startJob(ask);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(getPlatformInfo).not.toHaveBeenCalled();
  });
});
