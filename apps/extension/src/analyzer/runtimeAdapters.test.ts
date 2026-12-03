import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, FROM_SW, key, OFFSCREEN_URL, RUNTIME_ID, SW_URL } from "../../tests/support/analyzerPort";
import { type FakeRuntime, fakeRuntime, runtimePair } from "../../tests/support/fakeRuntime";
import { inAnalyzerZone, networkModulesReachable, reachableFiles } from "../gates/boundaries";
import { startOffscreenHandler } from "../indexer/ts/offscreenHandler";
import { type AnalyzerClient, createAnalyzerClient } from "./client";
import type { Lease, LeaseSource } from "./offscreenLifecycle";
import { createOffscreenPort } from "./offscreenPort";
import { type AnalyzerPort, CHANNEL, LIMITS, type MessageSender, PROTOCOL_VERSION, wrap } from "./protocol";
import { createSwPort, offscreenUrlOf } from "./swPort";
import { CHUNK_BYTES, encodeMessage } from "./wire";

const root = path.resolve(import.meta.dirname, "../..");
const ID = "req-00000001";
const seq = (n: number, salt = 0): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 29 + salt) & 255);
const files = (n = 3) => [{ path: "src/a.ts", bytes: seq(n) }];
const analyzeMsg = (entries = files(), id = ID): Record<string, unknown> =>
  wrap({
    type: "analyze",
    id,
    key: key(),
    language: "typescript",
    files: { kind: "bytes", entries },
    inputComplete: true,
  });
const resultMsg = (shards = files(), id = ID): Record<string, unknown> =>
  wrap({ type: "result", id, verdict: { status: "complete", shards, coverage: { indexed: 1, skipped: 0 } } });
const wireOf = (m: Record<string, unknown>): unknown[] =>
  [...encodeMessage(m)].map((f) => JSON.parse(JSON.stringify(f)));

function leases(): LeaseSource & { held: Set<number>; acquired: number; order: string[] } {
  const held = new Set<number>();
  const l = {
    held,
    acquired: 0,
    order: [] as string[],
    async acquire(): Promise<Lease> {
      const n = ++l.acquired;
      held.add(n);
      l.order.push("acquire");
      return { release: () => void held.delete(n) };
    },
  };
  return l;
}

describe("runtime URLs", () => {
  it("derives the expected sender URLs from runtime.getURL, matching the realistic chrome-extension values", () => {
    const rt = fakeRuntime();
    expect(offscreenUrlOf(rt)).toBe(OFFSCREEN_URL);
    expect(OFFSCREEN_URL).toMatch(/^chrome-extension:\/\/[a-p]{32}\/offscreen\.html$/);
    expect(rt.getURL("background.js")).toBe(SW_URL);
  });
});

describe("service-worker port", () => {
  let rt: FakeRuntime;
  let lease: ReturnType<typeof leases>;
  let port: AnalyzerPort & { abort(id: string): void };
  beforeEach(() => {
    rt = fakeRuntime();
    lease = leases();
    port = createSwPort({ runtime: rt, offscreen: lease });
  });

  it("registers nothing on the runtime until something subscribes, and removes it on unsubscribe", () => {
    expect(rt.listeners.size).toBe(0);
    const off = port.subscribe(() => undefined);
    const off2 = port.subscribe(() => undefined);
    expect(rt.listeners.size).toBe(1);
    off();
    expect(rt.listeners.size).toBe(1);
    off2();
    expect(rt.listeners.size).toBe(0);
  });

  it("leases the document, then sends begin and chunks in order, every frame JSON-safe", async () => {
    const big = [{ path: "src/a.ts", bytes: seq(CHUNK_BYTES + 7) }];
    await port.send(analyzeMsg(big));
    expect(lease.held.size).toBe(1);
    const kinds = rt.sent.map((f) => (f as { kind: string }).kind);
    expect(kinds).toEqual(["begin", "chunk", "chunk"]);
    expect(JSON.stringify(rt.sent)).not.toContain('"0":');
  });

  it.each([
    ["a message from another channel", { type: "cancel", id: ID }],
    ["an unknown key", { ...analyzeMsg(), extra: 1 }],
    ["a bad id", analyzeMsg(files(), "x")],
    ["a non-object", "analyze"],
  ])("refuses to send %s and takes no lease", async (_n, m) => {
    await expect(port.send(m)).rejects.toThrow();
    expect(rt.sent).toEqual([]);
    expect(lease.acquired).toBe(0);
  });

  it("refuses an oversized request (total bytes over the 64 MiB cap) before sending anything", async () => {
    await expect(
      port.send(analyzeMsg([{ path: "a.ts", bytes: new Uint8Array(LIMITS.maxTotalBytes + 1) }])),
    ).rejects.toThrow();
    expect(rt.sent).toEqual([]);
    expect(lease.acquired).toBe(0);
  });

  it("a rejected send mid-sequence rejects, sends no further frame and gives the lease back", async () => {
    rt.failAfter(2);
    await expect(port.send(analyzeMsg([{ path: "a.ts", bytes: seq(CHUNK_BYTES * 3) }]))).rejects.toThrow(
      "Receiving end",
    );
    expect(rt.sent).toHaveLength(2);
    expect(lease.held.size).toBe(0);
  });

  it("a failing lease acquisition rejects the send and sends nothing", async () => {
    const p = createSwPort({
      runtime: rt,
      offscreen: {
        acquire: () => Promise.reject(new Error("cannot create offscreen")),
      },
    });
    await expect(p.send(analyzeMsg())).rejects.toThrow("cannot create");
    expect(rt.sent).toEqual([]);
  });

  it("sends the validated copy, not the caller's object: a getter that changes after validation cannot alter the frames", async () => {
    let reads = 0;
    const hostile = analyzeMsg();
    Object.defineProperty(hostile, "language", {
      enumerable: true,
      get: () => (++reads === 1 ? "typescript" : "x".repeat(500)),
    });
    await port.send(hostile);
    expect((rt.sent[0] as { body: { language: string } }).body.language).toBe("typescript");
  });

  it("sends a cancel without leasing, and a cancel stops the remaining frames of that analyze", async () => {
    const gate = rt.hold();
    const sending = port.send(analyzeMsg([{ path: "a.ts", bytes: seq(CHUNK_BYTES * 3) }]));
    await vi.waitFor(() => expect(lease.acquired).toBe(1));
    const cancel = port.send(wrap({ type: "cancel", id: ID }));
    gate.release();
    await Promise.all([sending, cancel]);
    const kinds = rt.sent.map((f) => (f as { kind?: string; type?: string }).kind ?? (f as { type: string }).type);
    expect(kinds.filter((k) => k === "chunk").length).toBeLessThan(3);
    expect(kinds).toContain("cancel");
    expect(lease.acquired).toBe(1);
  });

  describe("replies", () => {
    let got: { m: unknown; s: MessageSender }[];
    beforeEach(() => {
      got = [];
      port.subscribe((m, s) => void got.push({ m, s }));
    });
    const lease1 = async (): Promise<void> => void (await port.send(analyzeMsg()));

    it("delivers progress without ending the lease, and ends it on a terminal message", async () => {
      await lease1();
      rt.deliver(wrap({ type: "progress", id: ID, phase: "indexing" }), FROM_OFFSCREEN);
      expect(lease.held.size).toBe(1);
      for (const t of [
        wrap({ type: "cancel-ack", id: ID }),
        wrap({ type: "error", id: ID, code: "internal" }),
        resultMsg(),
      ]) {
        await lease1();
        expect(lease.held.size).toBe(1);
        rt.deliver(t, FROM_OFFSCREEN);
        expect(lease.held.size).toBe(0);
      }
      expect(got).toHaveLength(4);
    });

    it("reassembles a chunked result and hands it over with the sender", () => {
      const shards = [{ path: "x.ts", bytes: seq(CHUNK_BYTES + 3, 4) }];
      for (const f of wireOf(resultMsg(shards))) rt.deliver(f, FROM_OFFSCREEN);
      expect(got).toEqual([{ m: resultMsg(shards), s: FROM_OFFSCREEN }]);
    });

    it("a replayed reply sequence after completion is not delivered a second time", () => {
      const fs = wireOf(resultMsg([{ path: "x.ts", bytes: seq(CHUNK_BYTES + 1) }]));
      for (const f of fs) rt.deliver(f, FROM_OFFSCREEN);
      for (const f of fs) rt.deliver(f, FROM_OFFSCREEN);
      expect(got).toHaveLength(1);
    });

    it("a partial reply sequence is never delivered", () => {
      const fs = wireOf(resultMsg([{ path: "x.ts", bytes: seq(CHUNK_BYTES * 2) }]));
      for (const f of fs.slice(0, 2)) rt.deliver(f, FROM_OFFSCREEN);
      expect(got).toEqual([]);
    });

    it("an interrupted sequence (bad chunk) is delivered as a poison the client fails closed on", () => {
      const fs = wireOf(resultMsg([{ path: "x.ts", bytes: seq(CHUNK_BYTES * 2) }])) as Record<string, unknown>[];
      rt.deliver(fs[0], FROM_OFFSCREEN);
      rt.deliver({ ...fs[2], offset: 5 }, FROM_OFFSCREEN);
      expect(got).toEqual([
        { m: { channel: CHANNEL, v: PROTOCOL_VERSION, type: "result", id: ID }, s: FROM_OFFSCREEN },
      ]);
    });

    const forged: [string, MessageSender][] = [
      ["a content-script tab", { id: RUNTIME_ID, url: OFFSCREEN_URL, tab: { id: 1 } }],
      ["another extension id", { id: "p".repeat(32), url: `chrome-extension://${"p".repeat(32)}/offscreen.html` }],
      ["no extension id", { url: OFFSCREEN_URL }],
      ["the service worker's own url", FROM_SW],
      ["a web page url", { id: RUNTIME_ID, url: "https://github.com/a/b" }],
      ["a lookalike url", { id: RUNTIME_ID, url: `${OFFSCREEN_URL}?x=1` }],
      ["no url", { id: RUNTIME_ID }],
    ];
    it.each(forged)("ignores a message from %s: no delivery, no lease change, nothing buffered", async (_n, sender) => {
      await lease1();
      const frames = wireOf(resultMsg([{ path: "x.ts", bytes: seq(5) }]));
      rt.deliver(resultMsg(), sender);
      for (const f of frames) rt.deliver(f, sender);
      expect(got).toEqual([]);
      expect(lease.held.size).toBe(1);
      for (const f of frames) rt.deliver(f, FROM_OFFSCREEN); // the same frames from the real sender still work: nothing was buffered
      expect(got).toHaveLength(1);
    });
    it("ignores a message on an unknown channel or without an envelope", () => {
      rt.deliver({ type: "result", id: ID }, FROM_OFFSCREEN);
      rt.deliver(null, FROM_OFFSCREEN);
      rt.deliver("hi", FROM_OFFSCREEN);
      expect(got).toEqual([]);
    });
    it("a second subscriber still hears the reply when the first one throws", () => {
      const second: unknown[] = [];
      port.subscribe(() => {
        throw new Error("boom");
      });
      port.subscribe((m) => void second.push(m));
      rt.deliver(wrap({ type: "cancel-ack", id: ID }), FROM_OFFSCREEN);
      expect(second).toHaveLength(1);
    });
  });
});

describe("offscreen port", () => {
  let rt: FakeRuntime;
  let port: ReturnType<typeof createOffscreenPort>;
  let got: unknown[];
  beforeEach(() => {
    rt = fakeRuntime();
    port = createOffscreenPort({ runtime: rt });
    got = [];
    port.subscribe((m) => void got.push(m));
  });

  it("assembles an analyze from the service worker", () => {
    const m = analyzeMsg([{ path: "a.ts", bytes: seq(CHUNK_BYTES * 2 + 1) }]);
    for (const f of wireOf(m)) rt.deliver(f, FROM_SW);
    expect(got).toEqual([m]);
  });

  it("drops a half-assembled message when the last subscriber unsubscribes", () => {
    const m = analyzeMsg([{ path: "a.ts", bytes: seq(CHUNK_BYTES * 2) }]);
    const fs = wireOf(m);
    const rt2 = fakeRuntime();
    const port2 = createOffscreenPort({ runtime: rt2 });
    const off = port2.subscribe(() => undefined);
    rt2.deliver(fs[0], FROM_SW);
    rt2.deliver(fs[1], FROM_SW);
    off();
    const got2: unknown[] = [];
    port2.subscribe((x) => void got2.push(x));
    rt2.deliver(fs[2], FROM_SW); // the tail of the message that was in progress before the unsubscribe
    expect(got2).toEqual([]);
    for (const f of fs) rt2.deliver(f, FROM_SW); // a fresh full sequence still assembles
    expect(got2).toEqual([m]);
  });

  it("keeps a half-assembled message while another subscriber remains after one unsubscribes", () => {
    const m = analyzeMsg([{ path: "a.ts", bytes: seq(CHUNK_BYTES * 2) }]);
    const fs = wireOf(m);
    const rt2 = fakeRuntime();
    const port2 = createOffscreenPort({ runtime: rt2 });
    const got2: unknown[] = [];
    const offA = port2.subscribe(() => undefined);
    port2.subscribe((x) => void got2.push(x));
    rt2.deliver(fs[0], FROM_SW);
    rt2.deliver(fs[1], FROM_SW);
    offA();
    rt2.deliver(fs[2], FROM_SW);
    expect(got2).toEqual([m]);
  });

  const forged: [string, MessageSender][] = [
    ["a tab", { id: RUNTIME_ID, url: SW_URL, tab: { id: 2 } }],
    ["another extension", { id: "p".repeat(32), url: `chrome-extension://${"p".repeat(32)}/background.js` }],
    ["the offscreen document itself", FROM_OFFSCREEN],
    ["a web page", { id: RUNTIME_ID, url: "https://github.com/" }],
    ["no id", { url: SW_URL }],
  ];
  it.each(forged)("ignores requests from %s", (_n, sender) => {
    for (const f of wireOf(analyzeMsg())) rt.deliver(f, sender);
    rt.deliver(wrap({ type: "cancel", id: ID }), sender);
    expect(got).toEqual([]);
  });

  it("answers a cancel that arrives while the analyze is still being reassembled, and never starts that job", () => {
    const fs = wireOf(analyzeMsg([{ path: "a.ts", bytes: seq(CHUNK_BYTES * 2) }]));
    rt.deliver(fs[0], FROM_SW);
    rt.deliver(fs[1], FROM_SW);
    rt.deliver(wrap({ type: "cancel", id: ID }), FROM_SW);
    rt.deliver(fs[2], FROM_SW); // a late chunk of the cancelled job
    expect(got).toEqual([]);
    expect(rt.sent).toEqual([wrap({ type: "cancel-ack", id: ID })]);
  });
  it("passes a cancel for a job it is not assembling through to the handler", () => {
    rt.deliver(wrap({ type: "cancel", id: ID }), FROM_SW);
    expect(got).toEqual([wrap({ type: "cancel", id: ID })]);
  });
  it("sends its validated copy of a reply, not the caller's object (getter TOCTOU)", async () => {
    let reads = 0;
    const hostile = { channel: CHANNEL, v: PROTOCOL_VERSION, type: "cancel-ack", id: "" };
    Object.defineProperty(hostile, "id", { enumerable: true, get: () => (++reads === 1 ? ID : "req-00000002") });
    await port.send(hostile);
    expect((rt.sent[0] as { id: string }).id).toBe(ID);
    expect((rt.sent[0] as { id: string }).id).toBe(ID); // a second read of what was sent is stable too
  });
  it("sends validated replies only, with result shards framed", async () => {
    await expect(port.send({ type: "result", id: ID })).rejects.toThrow();
    await expect(port.send(analyzeMsg())).rejects.toThrow(); // a request is not a reply
    await port.send(resultMsg([{ path: "s.ts", bytes: seq(4) }]));
    expect((rt.sent[0] as { kind: string }).kind).toBe("begin");
  });
  it("reaches no network module and no analyzer-zone file through its imports (boundary gates stay green)", () => {
    const read = (rel: string): string => readFileSync(path.join(root, rel), "utf8");
    const exists = (rel: string): boolean => existsSync(path.join(root, rel));
    const entry = "src/analyzer/offscreenPort.ts";
    expect(networkModulesReachable([entry], read, exists)).toEqual([]);
    expect(reachableFiles([entry], read, exists).files.filter(inAnalyzerZone)).toEqual([]);
  });
});

describe("service worker <-> offscreen end to end over a JSON-serialising runtime", () => {
  let pair: ReturnType<typeof runtimePair>;
  let lease: ReturnType<typeof leases>;
  let client: AnalyzerClient;
  let force: ReturnType<typeof vi.fn<() => void>>;
  let analyzeCalls: number;
  const stop: (() => void)[] = [];
  const entries = [
    { path: "src/a.ts", bytes: seq(CHUNK_BYTES + 9) },
    { path: "src/b.ts", bytes: seq(4, 3) },
  ];
  const input = { key: key(), language: "typescript", files: { kind: "bytes" as const, entries }, inputComplete: true };

  beforeEach(() => {
    vi.useFakeTimers();
    pair = runtimePair();
    lease = leases();
    force = vi.fn();
    analyzeCalls = 0;
    const swPort = createSwPort({ runtime: pair.sw, offscreen: lease });
    client = createAnalyzerClient({
      port: swPort,
      runtimeId: pair.sw.id,
      offscreenUrl: offscreenUrlOf(pair.sw),
      forceRelease: force,
      newId: () => ID,
      timeoutMs: 1000,
      releaseMs: 500,
    });
    stop.push(() => client.dispose());
  });
  afterEach(() => {
    for (const s of stop.splice(0)) s();
    vi.useRealTimers();
  });
  const handler = (analyze: Parameters<typeof startOffscreenHandler>[0]["analyze"]): void => {
    stop.push(
      startOffscreenHandler({
        port: createOffscreenPort({ runtime: pair.off }),
        runtimeId: pair.off.id,
        swUrl: pair.off.getURL("background.js"),
        getLibFiles: () => new Map(),
        resolveRef: () => null,
        schedule: (run) => void queueMicrotask(run),
        ...(analyze === undefined ? {} : { analyze }),
      }),
    );
  };
  const okAnalyze = (req: { files: ReadonlyMap<string, Uint8Array> }) => {
    analyzeCalls++;
    // The bytes the analyzer sees are the original bytes, not JSON residue.
    const shards = new Map([...req.files].map(([p, b]) => [`${p}.shard`, b] as const));
    return { status: "complete", shards, coverage: { files: { indexed: req.files.size, skipped: 0 } } } as never;
  };

  it("analyzes with bytes intact in both directions and gives the lease back", async () => {
    handler(okAnalyze);
    const v = await client.analyze(input);
    expect(analyzeCalls).toBe(1);
    expect(v).toEqual({
      status: "complete",
      shards: entries.map((e) => ({ path: `${e.path}.shard`, bytes: e.bytes })),
      coverage: { indexed: 2, skipped: 0 },
    });
    expect(lease.held.size).toBe(0);
  });

  it("the offscreen side going away mid-request is unavailable (send-failed), never an empty success", async () => {
    handler(okAnalyze);
    pair.sw.failAfter(1);
    const v = await client.analyze(input);
    expect(v).toEqual({ status: "unavailable", reason: "send-failed" });
    expect(analyzeCalls).toBe(0);
    expect(lease.held.size).toBe(0);
  });

  it("an offscreen document that never answers ends in unavailable/timeout and forces a release", async () => {
    stop.push(
      startOffscreenHandler({
        port: createOffscreenPort({ runtime: pair.off }),
        runtimeId: pair.off.id,
        swUrl: pair.off.getURL("background.js"),
        getLibFiles: () => new Map(),
        resolveRef: () => null,
        schedule: () => undefined, // never runs the job
      }),
    );
    const p = client.analyze(input);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ status: "unavailable", reason: "timeout" });
    await vi.advanceTimersByTimeAsync(600);
    expect(force).toHaveBeenCalled();
  });

  it("an offscreen reply cut off mid-sequence leaves the job unavailable, not complete", async () => {
    pair.off.failAfter(3); // queued, progress, then only the begin of the result
    handler(okAnalyze);
    const p = client.analyze(input);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("an analyzer failure on the offscreen side reaches the client as unavailable", async () => {
    handler(() => {
      throw new Error("boom");
    });
    expect(await client.analyze(input)).toEqual({ status: "unavailable", reason: "offscreen-error" });
  });
});
