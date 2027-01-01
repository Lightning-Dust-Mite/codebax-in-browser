// CIB-26: the sliced forms of the extraction-to-analysis handoff steps agree with the synchronous ones, no synchronous stretch of the
// whole chain exceeds the budget on a fake clock, and a cancel that lands in the chain is honoured at the next slice.
import { describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, key, OFFSCREEN_URL, RUNTIME_ID } from "../../tests/support/analyzerPort";
import { fakeRuntime } from "../../tests/support/fakeRuntime";
import { createCooperative, HANDOFF_BUDGET_MS } from "../sw/cooperative";
import { createIndexJobs, type JobControl } from "../sw/indexRegistry";
import { configFingerprint, configFingerprintSliced } from "./analysisKey";
import { createAnalyzerClient } from "./client";
import type { Lease, LeaseSource } from "./offscreenLifecycle";
import { parseSwToOffscreen, parseSwToOffscreenSliced, wrap } from "./protocol";
import { createAnalysis, payloadOf, payloadOfSliced } from "./swAnalysis";
import { createSwPort } from "./swPort";

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A deterministic clock that advances by `step` ms on every read: reading it is "doing a unit of work". */
function workClock(step = 0.001) {
  const s = { t: 0, yields: [] as number[], stop: false };
  const co = (stopFn: () => boolean = () => s.stop, onYield?: () => void) =>
    createCooperative({
      now: () => (s.t += step),
      yieldFn: async () => {
        s.yields.push(s.t);
        onYield?.();
        await tick();
      },
      stop: stopFn,
    });
  return { s, co };
}

const filesOf = (n: number, bytes = 4): Map<string, Uint8Array> =>
  new Map(
    Array.from({ length: n }, (_, i) => [
      i === 3 ? "package.json" : `src/d${String(i % 100).padStart(2, "0")}/f${String(i).padStart(5, "0")}.ts`,
      new Uint8Array(bytes).fill(i % 251),
    ]),
  );
const analyzeMsg = (files: unknown) =>
  wrap({
    type: "analyze" as const,
    id: "req-00000001",
    key: key(),
    language: "typescript",
    files: files as never,
    inputComplete: true,
  });

describe("sliced steps agree with the synchronous ones", () => {
  it("payloadOf, configFingerprint and the SW-to-offscreen parse give the same result", async () => {
    const files = filesOf(3000);
    const { co } = workClock(1); // a yield at every checkpoint: the harshest slicing
    expect(await payloadOfSliced(files, co())).toEqual(payloadOf(files));
    expect(await configFingerprintSliced(files, "typescript", co())).toBe(await configFingerprint(files, "typescript"));
    expect(await configFingerprintSliced(files, "python", co())).toBe(await configFingerprint(files, "python"));
    const msg = analyzeMsg(payloadOf(files));
    expect(await parseSwToOffscreenSliced(msg, co())).toEqual(parseSwToOffscreen(msg));
  });

  it("refuses exactly what the synchronous parse refuses", async () => {
    const { co } = workClock(1);
    const good = { path: "src/a.ts", bytes: new Uint8Array(2) };
    const cases: unknown[] = [
      analyzeMsg({ kind: "bytes", entries: [good, { path: "SRC/A.ts", bytes: new Uint8Array(1) }] }), // case collision
      analyzeMsg({ kind: "bytes", entries: [good, { path: "../x.ts", bytes: new Uint8Array(1) }] }), // unsafe path
      analyzeMsg({ kind: "bytes", entries: [good, { path: "b.ts", bytes: [1, 2] }] }), // not a Uint8Array
      analyzeMsg({ kind: "bytes", entries: [good, { path: "b.ts", bytes: new Uint8Array(1), extra: 1 }] }),
      analyzeMsg({ kind: "bytes", entries: "nope" }),
      analyzeMsg({ kind: "ref", ref: "r1" }),
      analyzeMsg({ kind: "other" }),
      wrap({ type: "cancel", id: "req-00000001" }),
      { channel: "x" },
    ];
    for (const msg of cases) expect(await parseSwToOffscreenSliced(msg, co())).toEqual(parseSwToOffscreen(msg));
  });

  it("copies each entry as it validates: changing the caller's array between slices cannot change what was checked", async () => {
    const entries = [
      { path: "src/a.ts", bytes: new Uint8Array(1) },
      { path: "src/b.ts", bytes: new Uint8Array(1) },
      { path: "src/c.ts", bytes: new Uint8Array(1) },
    ];
    const msg = analyzeMsg({ kind: "bytes", entries });
    const { co } = workClock(HANDOFF_BUDGET_MS); // a yield before every entry
    let yields = 0;
    const parsed = parseSwToOffscreenSliced(
      msg,
      co(undefined, () => {
        // from the 2nd yield on, entry 0 is already validated and copied: overwriting it must not show up in the output
        if (++yields >= 2) entries[0] = { path: "../evil", bytes: new Uint8Array(1) };
      }),
    );
    const out = await parsed;
    expect(yields).toBeGreaterThanOrEqual(2); // the mutation really ran between slices
    expect(out).not.toBe("aborted");
    if (out === "aborted" || !out.ok || out.value.type !== "analyze" || out.value.files.kind !== "bytes")
      throw new Error("bad");
    expect(out.value.files.entries.map((e) => e.path)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
  });
});

describe("the longest synchronous stretch of the handoff (fake clock, 20k files)", () => {
  it("never exceeds the budget by more than one unit of work across payload, fingerprint, parse and re-validation", async () => {
    const step = 0.005;
    const files = filesOf(20_000, 16);
    const { s, co } = workClock(step);
    const c = co();
    const payload = await payloadOfSliced(files, c);
    expect(payload).not.toBe("aborted");
    await configFingerprintSliced(files, "typescript", c);
    const msg = analyzeMsg(payload);
    const first = await parseSwToOffscreenSliced(msg, c);
    expect(first).not.toBe("aborted");
    if (first === "aborted" || !first.ok) throw new Error("bad");
    await parseSwToOffscreenSliced(wrap(first.value), c); // the second pass (getter/TOCTOU guard) is sliced too
    const sorted = await c.sorted([...files], (a, b) => (a[0] < b[0] ? -1 : 1));
    expect(sorted).toHaveLength(20_000);

    expect(s.yields.length).toBeGreaterThan(5); // the chain really does yield
    const gaps = s.yields.map((t, i) => t - (s.yields[i - 1] ?? 0));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(HANDOFF_BUDGET_MS + 8 * step);
  });
});

function slowLease(): LeaseSource & { acquired: number; released: number } {
  const src = {
    acquired: 0,
    released: 0,
    async acquire(): Promise<Lease> {
      src.acquired++;
      return { release: () => void src.released++ };
    },
  };
  return src;
}

describe("a cancel that lands during the handoff", () => {
  it("while the first validation runs: acknowledged locally, no lease, no frame", async () => {
    const rt = fakeRuntime();
    const lease = slowLease();
    const { co } = workClock(HANDOFF_BUDGET_MS); // a yield at every entry
    const forceRelease = vi.fn();
    const client = createAnalyzerClient({
      port: createSwPort({ runtime: rt, offscreen: lease, cooperative: (stop) => co(stop) }),
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease,
      newId: () => "req-00000001",
    });
    const entries = Array.from({ length: 200 }, (_, i) => ({ path: `src/f${i}.ts`, bytes: new Uint8Array(2) }));
    const analyzed = client.analyze({
      key: key(),
      language: "typescript",
      files: { kind: "bytes", entries },
      inputComplete: true,
    });
    await tick();
    await tick(); // the first parse is under way (each entry yields a macrotask)
    const outcome = await client.cancel(key());
    expect(await analyzed).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(outcome).toBe("acked");
    await tick();
    expect(lease.acquired).toBe(0); // createDocument is never reached
    expect(rt.sent).toEqual([]);
    expect(forceRelease).not.toHaveBeenCalled();
  });

  it("while the re-validation after the lease runs: no analyze frame is sent, the cancel goes to the offscreen side and acks", async () => {
    const rt = fakeRuntime();
    const lease = slowLease();
    const n = 40;
    let cancelled: Promise<unknown> | undefined;
    const { co } = workClock(HANDOFF_BUDGET_MS);
    const client = createAnalyzerClient({
      port: createSwPort({
        runtime: rt,
        offscreen: lease,
        cooperative: (stop) =>
          co(stop, () => {
            // the lease was taken, so this yield belongs to the re-validation that follows it
            if (lease.acquired === 1 && cancelled === undefined) cancelled = client.cancel(key());
          }),
      }),
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: vi.fn(),
      // This test waits ~150 real timer ticks before the ack arrives. The default 250 ms real-time ack window raced with that wait under load
      // (ack-timeout instead of acked); the test checks the slicing, not the window, so give it a window the wait cannot outlast.
      cancelAckMs: 60_000,
      releaseMs: 120_000,
      newId: () => "req-00000001",
    });
    const entries = Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.ts`, bytes: new Uint8Array(2) }));
    const analyzed = client.analyze({
      key: key(),
      language: "typescript",
      files: { kind: "bytes", entries },
      inputComplete: true,
    });
    for (let i = 0; i < 400 && cancelled === undefined; i++) await tick();
    expect(cancelled).toBeDefined();
    for (let i = 0; i < 150; i++) await tick(); // long enough for the whole re-validation (one macrotask per entry) to have run
    expect(lease.acquired).toBe(1);
    const frames = rt.sent.map((m) => (m as { type?: string; kind?: string }).type ?? (m as { kind?: string }).kind);
    expect(frames).toEqual(["cancel"]); // no begin/chunk frame of the analyze was sent
    rt.deliver(wrap({ type: "cancel-ack", id: "req-00000001" }), FROM_OFFSCREEN);
    expect(await cancelled).toBe("acked");
    expect(await analyzed).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(lease.released).toBe(1); // the terminal ack returned the lease
  });

  it("registry: a cancel while the analysis prepares is acked within one slice and no analyzer client is ever built", async () => {
    const { co, s } = workClock(0.001);
    const client = vi.fn();
    const analyze = createAnalysis({
      client: client as never,
      openStore: vi.fn() as never,
      cooperative: (stop) => co(stop),
    });
    let n = 0;
    const jobs = createIndexJobs({
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
      schedule: () => () => undefined,
    });
    const id = jobs.start(1, async (control: JobControl) => {
      const reply = await analyze({
        identity: { host: "github.com", repoId: 1, sha: "a".repeat(40) } as never,
        language: "typescript",
        files: filesOf(20_000),
        coverage: { complete: true },
        signal: control.signal,
      });
      return reply.status === "unavailable" && reply.reason === "cancelled"
        ? { phase: "cancelled", unit: "none" }
        : { phase: "failed", unit: "none", reason: "aborted" };
    });
    expect(id).toBeDefined();
    while (s.yields.length < 2) await tick(); // the preparation has yielded: the queued cancel can now run
    const t = s.t;
    expect(await jobs.cancel(1, id as string)).toBe("acked");
    expect(s.t - t).toBeLessThanOrEqual(HANDOFF_BUDGET_MS + 1); // at most one more slice of work after the cancel
    expect(client).not.toHaveBeenCalled();
  });
});
