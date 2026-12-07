// CIB-154: the yielding build is the synchronous build with event-loop turns between checkpoints. Its outputs must be byte-identical,
// it must hand the loop back at the cadence it is given, and a cancel that arrives while it is suspended must end it at the next
// checkpoint with the existing `cancelled` outcome and nothing written.
import { describe, expect, it } from "vitest";
import { FROM_SW, fakePort, key, RUNTIME_ID, SW_URL } from "../../../tests/support/analyzerPort";
import { COMPLETE, exportEq, forms, ky, qc, traps, tsx } from "../../../tests/support/tierAFixtures";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { CHANNEL, PROTOCOL_VERSION } from "../../analyzer/protocol";
import type { SnapshotKey } from "../../snapshot";
import type { ShardStore } from "../../store/shardStore";
import { type AnalyzeRequest, analyzeYielding, cacheVerdict } from "./analyzerHost";
import { type IndexOptions, indexSnapshot, indexSnapshotYielding, YIELD_SLICE_MS } from "./indexSnapshot";
import { startOffscreenHandler } from "./offscreenHandler";

const libFiles = loadLibFiles();
const SMALL = ["lib.es5.d.ts"] as const;
const opts = (over: Partial<IndexOptions> = {}): IndexOptions => ({ libFiles, inferredLib: SMALL, ...over });
const withConfig = (f: Record<string, string>, config: string): Record<string, string> => ({
  ...f,
  "tsconfig.json": config,
});

/** Every fixture family: complete builds, Tier A partial builds, a demoted partial build, hover, and files no config owns. */
const FAMILIES: [string, Record<string, string>, Partial<IndexOptions>][] = [
  ["complete (ky, full config)", withConfig(ky, COMPLETE), { inputComplete: true }],
  ["complete with hover", withConfig(ky, COMPLETE), { inputComplete: true, hover: true }],
  ["Tier A partial (ky)", ky, { inputComplete: true }],
  ["Tier A partial with hover", ky, { inputComplete: true, hover: true }],
  ["partial config, input not complete", ky, { inputComplete: false }],
  ["Tier A partial (imports)", qc, { inputComplete: true }],
  ["Tier A partial (resolution traps)", traps, { inputComplete: true }],
  ["Tier A partial (forms)", forms, { inputComplete: true }],
  ["Tier A partial (export =)", exportEq, { inputComplete: true }],
  ["Tier A partial (tsx)", tsx, { inputComplete: true }],
  [
    "no config: inferred project only",
    { "a.ts": "export const a = 1;\n", "b.ts": 'import { a } from "./a";\na;\n' },
    {},
  ],
  ["raw checker answers (foldPartial off)", ky, { inputComplete: true, foldPartial: false }],
];

describe("indexSnapshotYielding is byte-identical to indexSnapshot", () => {
  for (const [name, files, extra] of FAMILIES) {
    it(`${name}: same status, shards, hover shards and coverage when it yields at every checkpoint`, async () => {
      const snapshot = snapshotOf(files);
      const sync = indexSnapshot(snapshot, opts(extra));
      let turns = 0;
      const yielded = await indexSnapshotYielding(snapshot, opts(extra), {
        everyMs: 0,
        yieldFn: () => {
          turns++;
          return Promise.resolve();
        },
      });
      expect(turns).toBeGreaterThan(0);
      expect(yielded).toEqual(sync);
      // toEqual on Maps of typed arrays compares contents; make the byte comparison explicit as well
      if (sync.status !== "cancelled" && yielded.status !== "cancelled") {
        expect([...yielded.shards.keys()]).toEqual([...sync.shards.keys()]);
        for (const [path, bytes] of sync.shards)
          expect(Buffer.compare(yielded.shards.get(path) ?? new Uint8Array(), bytes)).toBe(0);
      }
    });
  }

  it("a build that fails the Tier A gate is demoted identically (a skipped file, shards rewritten as all-abstain)", async () => {
    const snapshot = snapshotOf(ky);
    snapshot.set("src/bad.ts", new Uint8Array([0xff, 0xfe, 0x00]));
    const sync = indexSnapshot(snapshot, opts({ inputComplete: true, hover: true }));
    const yielded = await indexSnapshotYielding(snapshot, opts({ inputComplete: true, hover: true }), { everyMs: 0 });
    expect(yielded).toEqual(sync);
    expect(sync.status === "partial" && sync.tierA).toBe(false);
  });

  it("the default MessageChannel turn gives the same bytes as the synchronous build", async () => {
    const snapshot = snapshotOf(ky);
    expect(await indexSnapshotYielding(snapshot, opts({ inputComplete: true }), { everyMs: 0 })).toEqual(
      indexSnapshot(snapshot, opts({ inputComplete: true })),
    );
  });

  it("analyzeYielding returns the verdict analyze returns, including the Tier A tag", async () => {
    const request: AnalyzeRequest = {
      language: "typescript",
      files: snapshotOf(ky),
      inputComplete: true,
      libFiles,
      inferredLib: SMALL,
    };
    const { analyze } = await import("./analyzerHost");
    expect(await analyzeYielding(request, { everyMs: 0 })).toEqual(analyze(request));
    const partial = await analyzeYielding(request, { everyMs: 0 });
    expect(partial.status === "partial" && partial.tierA).toBe(true);
  });
});

describe("yield cadence", () => {
  it("never yields when the slice is infinite, and at every checkpoint when it is 0", async () => {
    const snapshot = snapshotOf(ky);
    const none = { yields: 0, maxSliceMs: 0 };
    await indexSnapshotYielding(snapshot, opts({ inputComplete: true }), {
      everyMs: Number.POSITIVE_INFINITY,
      stats: none,
    });
    expect(none.yields).toBe(0);
    const all = { yields: 0, maxSliceMs: 0 };
    await indexSnapshotYielding(snapshot, opts({ inputComplete: true }), { everyMs: 0, stats: all });
    expect(all.yields).toBeGreaterThan(20); // staging, programs, files and in-file checkpoints of a 4-file repository
  });

  it("with a clock that advances 10 ms per read it yields about every third checkpoint and no slice outgrows the budget", async () => {
    const snapshot = snapshotOf(ky);
    let t = 0;
    const every = { yields: 0, maxSliceMs: 0 };
    await indexSnapshotYielding(snapshot, opts({ inputComplete: true }), {
      everyMs: 25,
      clock: () => (t += 10),
      yieldFn: () => Promise.resolve(),
      stats: every,
    });
    const all = { yields: 0, maxSliceMs: 0 };
    await indexSnapshotYielding(snapshot, opts({ inputComplete: true }), { everyMs: 0, stats: all });
    expect(every.yields).toBeGreaterThan(0);
    expect(every.yields).toBeLessThan(all.yields / 2);
    expect(every.maxSliceMs).toBeLessThanOrEqual(30);
  });

  it("the default slice is 25 ms", () => {
    expect(YIELD_SLICE_MS).toBe(25);
  });
});

describe("cancellation while suspended", () => {
  /** A token flipped by the yield function, as the offscreen `cancel` message flips it between two macrotasks. */
  function cancelAfterYields(n: number): {
    token: { isCancellationRequested(): boolean };
    yieldFn: () => Promise<void>;
    after: () => number;
  } {
    let cancelled = false;
    let turns = 0;
    let atCancel = -1;
    return {
      token: { isCancellationRequested: () => cancelled },
      yieldFn: () => {
        turns++;
        if (turns === n) {
          cancelled = true;
          atCancel = turns;
        }
        return Promise.resolve();
      },
      after: () => (atCancel < 0 ? -1 : turns - atCancel),
    };
  }

  for (const n of [1, 3, 8, 20]) {
    it(`a cancel flipped during yield ${n} ends the build at the very next checkpoint with the cancelled outcome and no shards`, async () => {
      const c = cancelAfterYields(n);
      const out = await indexSnapshotYielding(
        snapshotOf(ky),
        opts({ inputComplete: true, hover: true, cancel: c.token }),
        {
          everyMs: 0,
          yieldFn: c.yieldFn,
        },
      );
      expect(out.status).toBe("cancelled");
      expect("shards" in out).toBe(false);
      expect("hoverShards" in out).toBe(false);
      expect(out.coverage.cancelled).toBe(true);
      expect(c.after()).toBeLessThanOrEqual(1); // at most the one yield that saw the flag
    });
  }

  it("a cancel during a file leaves no shard of that file (only files finished before it are counted)", async () => {
    const c = cancelAfterYields(12);
    const out = await indexSnapshotYielding(snapshotOf(ky), opts({ inputComplete: true, cancel: c.token }), {
      everyMs: 0,
      yieldFn: c.yieldFn,
    });
    expect(out.status).toBe("cancelled");
    expect(out.coverage.files.indexed).toBeLessThan(4);
  });

  it("analyzeYielding answers cancelled, and a cancelled verdict is never cached", async () => {
    const c = cancelAfterYields(5);
    const verdict = await analyzeYielding(
      {
        language: "typescript",
        files: snapshotOf(ky),
        inputComplete: true,
        libFiles,
        inferredLib: SMALL,
        cancel: c.token,
      },
      { everyMs: 0, yieldFn: c.yieldFn },
    );
    expect(verdict).toEqual({ status: "cancelled" });
    let puts = 0;
    const store = {
      putSnapshot: () => {
        puts++;
        return Promise.resolve({ ok: true });
      },
    } as unknown as Pick<ShardStore, "putSnapshot">;
    const k: SnapshotKey = key();
    expect(await cacheVerdict(store, k, verdict)).toEqual({ ok: false, reason: "not-cacheable" });
    expect(puts).toBe(0);
  });
});

describe("offscreen handler with the yielding analyzer", () => {
  const ID = "req-00000154";
  const bytes = (f: Record<string, string>): { path: string; bytes: Uint8Array }[] =>
    [...snapshotOf(f)].map(([path, b]) => ({ path, bytes: b }));
  const analyzeMsg = (files: Record<string, string>): Record<string, unknown> => ({
    channel: CHANNEL,
    v: PROTOCOL_VERSION,
    type: "analyze",
    id: ID,
    key: key(),
    language: "typescript",
    files: { kind: "bytes", entries: bytes(files) },
    inputComplete: true,
  });
  const cancelMsg = { channel: CHANNEL, v: PROTOCOL_VERSION, type: "cancel", id: ID };
  const typesOf = (port: ReturnType<typeof fakePort>): string[] =>
    port.sent.map((m) => (m as Record<string, string>)["type"] as string);

  it("a cancel delivered while the build is suspended is acknowledged at the next checkpoint; no result follows", async () => {
    const port = fakePort();
    let turns = 0;
    let turnOfCancel = -1;
    let ackTurn = -1;
    startOffscreenHandler({
      port,
      runtimeId: RUNTIME_ID,
      swUrl: SW_URL,
      getLibFiles: () => libFiles,
      resolveRef: () => null,
      analyze: (req) =>
        analyzeYielding(
          { ...req, inferredLib: SMALL },
          {
            everyMs: 0,
            yieldFn: () => {
              turns++;
              if (typesOf(port).includes("cancel-ack") && ackTurn < 0) ackTurn = turns;
              if (turns === 6) {
                turnOfCancel = turns;
                port.deliver(cancelMsg, FROM_SW); // the runtime delivers it between two macrotasks
              }
              return new Promise((r) => setTimeout(r, 0));
            },
          },
        ),
    });
    port.deliver(analyzeMsg(ky), FROM_SW);
    await new Promise((r) => setTimeout(r, 400));
    const types = typesOf(port);
    expect(turnOfCancel).toBe(6);
    expect(types.filter((t) => t === "cancel-ack")).toHaveLength(1);
    expect(types).not.toContain("result");
    expect(types).not.toContain("error");
    expect(turns).toBeLessThanOrEqual(turnOfCancel + 1);
  });

  it("measured: the ack of a cancel sent mid-build arrives within 250 ms (informational on a loaded machine)", async () => {
    const files: Record<string, string> = {
      "tsconfig.json": '{"compilerOptions":{"lib":["es5"],"types":[]},"include":["src"]}',
    };
    for (let i = 0; i < 60; i++) {
      const body: string[] = [];
      for (let j = 0; j < 80; j++)
        body.push(`export function f${j}(a: number, b: number): number {\n  return a + b + ${j};\n}`);
      files[`src/m${i}.ts`] = body.join("\n");
    }
    const port = fakePort();
    startOffscreenHandler({
      port,
      runtimeId: RUNTIME_ID,
      swUrl: SW_URL,
      getLibFiles: () => libFiles,
      resolveRef: () => null,
    });
    port.deliver(analyzeMsg(files), FROM_SW);
    const t0 = performance.now();
    while (!typesOf(port).includes("progress") || port.sent.length < 3) {
      if (performance.now() - t0 > 20000) throw new Error("job never started");
      await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 80)); // somewhere inside the build
    expect(typesOf(port)).not.toContain("result");
    const sentAt = performance.now();
    port.deliver(cancelMsg, FROM_SW);
    while (!typesOf(port).includes("cancel-ack")) {
      if (performance.now() - sentAt > 5000) throw new Error("cancel never acknowledged");
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(performance.now() - sentAt).toBeLessThanOrEqual(250);
    expect(typesOf(port)).not.toContain("result");
  }, 30000);
});
