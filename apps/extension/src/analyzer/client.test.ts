import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type FakePort,
  FROM_OFFSCREEN,
  FROM_SW,
  fakePort,
  key,
  OFFSCREEN_URL,
  RUNTIME_ID,
} from "../../tests/support/analyzerPort";
import { type AnalyzeInput, type AnalyzerClient, createAnalyzerClient, SAME_FILES_COMPARE_BUDGET } from "./client";
import { CHANNEL, PROTOCOL_VERSION } from "./protocol";

const bytes = new Uint8Array(2);
const input = (over: Partial<AnalyzeInput> = {}): AnalyzeInput => ({
  key: key(),
  language: "typescript",
  files: { kind: "ref", ref: "r1" },
  inputComplete: true,
  ...over,
});
const msg = (type: string, id: string, rest: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: CHANNEL,
  v: PROTOCOL_VERSION,
  type,
  id,
  ...rest,
});
const complete = { status: "complete", shards: [{ path: "a.ts", bytes }], coverage: { indexed: 1, skipped: 0 } };
const partial = (reasons: string[]): Record<string, unknown> => ({ ...complete, status: "partial", reasons });
const result = (id: string, verdict: unknown): Record<string, unknown> => msg("result", id, { verdict });

let port: FakePort;
let release: ReturnType<typeof vi.fn<() => void>>;
let n: number;
let client: AnalyzerClient;
const sentIds = (type: string): string[] =>
  port.sent
    .map((m) => m as Record<string, string>)
    .filter((m) => m["type"] === type)
    .map((m) => m["id"] as string);

beforeEach(() => {
  vi.useFakeTimers();
  port = fakePort();
  release = vi.fn();
  n = 0;
  client = createAnalyzerClient({
    port,
    runtimeId: RUNTIME_ID,
    offscreenUrl: OFFSCREEN_URL,
    forceRelease: release,
    newId: () => `req-${String(++n).padStart(8, "0")}`,
  });
});
afterEach(() => {
  client.dispose();
  vi.useRealTimers();
});

describe("happy path", () => {
  it("sends a wrapped analyze request and resolves the verdict from the offscreen document", async () => {
    const p = client.analyze(input());
    expect(port.sent).toHaveLength(1);
    expect(port.sent[0]).toMatchObject({
      channel: CHANNEL,
      v: 1,
      type: "analyze",
      id: "req-00000001",
      inputComplete: true,
    });
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await expect(p).resolves.toMatchObject({ status: "complete" });
  });
  it("reports progress for the requested key", async () => {
    const seen: string[] = [];
    client.dispose();
    client = createAnalyzerClient({
      port,
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: release,
      newId: () => "req-progress-1",
      onProgress: (_k, ph) => seen.push(ph),
    });
    const p = client.analyze(input());
    port.deliver(msg("progress", "req-progress-1", { phase: "indexing" }), FROM_OFFSCREEN);
    port.deliver(result("req-progress-1", complete), FROM_OFFSCREEN);
    await p;
    expect(seen).toEqual(["indexing"]);
  });
  it("forwards counted progress to the request's onProgress and ignores a throwing observer", async () => {
    const seen: [number, number][] = [];
    const p = client.analyze(
      input({
        onProgress: (d, t) => {
          seen.push([d, t]);
          throw new Error("observer");
        },
      }),
    );
    port.deliver(msg("progress", "req-00000001", { phase: "indexing", done: 1, total: 4 }), FROM_OFFSCREEN);
    port.deliver(msg("progress", "req-00000001", { phase: "indexing" }), FROM_OFFSCREEN);
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await expect(p).resolves.toMatchObject({ status: "complete" });
    expect(seen).toEqual([[1, 4]]);
  });
  it("fails closed on a progress message whose done exceeds its total", async () => {
    const seen: [number, number][] = [];
    const p = client.analyze(input({ onProgress: (d, t) => void seen.push([d, t]) }));
    port.deliver(msg("progress", "req-00000001", { phase: "indexing", done: 5, total: 4 }), FROM_OFFSCREEN);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "protocol-error" });
    expect(seen).toEqual([]);
  });
  it("passes a partial verdict through unchanged (never upgraded)", async () => {
    const p = client.analyze(input({ inputComplete: false }));
    port.deliver(result("req-00000001", partial(["input-incomplete"])), FROM_OFFSCREEN);
    await expect(p).resolves.toMatchObject({ status: "partial", reasons: ["input-incomplete"] });
  });
});

describe("inputComplete gate", () => {
  it("refuses a complete verdict for a request whose input was incomplete", async () => {
    const p = client.analyze(input({ inputComplete: false }));
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "protocol-error" });
  });
  it("refuses a partial verdict that hides the incomplete input", async () => {
    const p = client.analyze(input({ inputComplete: false }));
    port.deliver(result("req-00000001", partial(["index-partial"])), FROM_OFFSCREEN);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "protocol-error" });
  });
});

describe("fail closed", () => {
  it("maps a send failure to unavailable", async () => {
    port.failNextSend();
    await expect(client.analyze(input())).resolves.toEqual({ status: "unavailable", reason: "send-failed" });
  });
  it("maps an error message to unavailable", async () => {
    const p = client.analyze(input());
    port.deliver(msg("error", "req-00000001", { code: "internal" }), FROM_OFFSCREEN);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "offscreen-error" });
  });
  it("maps a malformed reply for a live id to unavailable", async () => {
    const p = client.analyze(input());
    port.deliver(result("req-00000001", { status: "complete" }), FROM_OFFSCREEN);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "protocol-error" });
  });
  it("maps an unsolicited cancel-ack to unavailable", async () => {
    const p = client.analyze(input());
    port.deliver(msg("cancel-ack", "req-00000001"), FROM_OFFSCREEN);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "protocol-error" });
  });
  it("maps a malformed key to unavailable without sending", async () => {
    await expect(client.analyze(input({ key: key("bad") }))).resolves.toEqual({
      status: "unavailable",
      reason: "bad-key",
    });
    expect(port.sent).toHaveLength(0);
  });
  it("maps a reused or malformed generated id to unavailable", async () => {
    client.dispose();
    client = createAnalyzerClient({
      port,
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: release,
      newId: () => "same-id-0001",
    });
    const first = client.analyze(input({ key: key("a".repeat(40)) }));
    port.deliver(result("same-id-0001", complete), FROM_OFFSCREEN);
    await first;
    await expect(client.analyze(input({ key: key("c".repeat(40)) }))).resolves.toEqual({
      status: "unavailable",
      reason: "protocol-error",
    });
  });
  it("times out per request as unavailable and cancels the job", async () => {
    const p = client.analyze(input());
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "timeout" });
    expect(sentIds("cancel")).toEqual(["req-00000001"]);
  });
});

describe("send failures and dispose", () => {
  it("maps a synchronously throwing send to send-failed (analyze)", async () => {
    port.send = () => {
      throw new Error("sync boom");
    };
    await expect(client.analyze(input())).resolves.toEqual({ status: "unavailable", reason: "send-failed" });
  });
  it("forces release when a cancel send throws synchronously", async () => {
    void client.analyze(input());
    port.send = () => {
      throw new Error("sync boom");
    };
    void client.cancel(key());
    await vi.advanceTimersByTimeAsync(0);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it("dispose sends a cancel for in-flight jobs and clears every timer (nothing fires later)", async () => {
    const p = client.analyze(input({ key: key("a".repeat(40)) }));
    const c = client.cancel(key("a".repeat(40)));
    client.dispose();
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "cancelled" });
    await c;
    expect(sentIds("cancel")).toEqual(["req-00000001"]);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(release).not.toHaveBeenCalled();
  });
  it("dispose unsubscribes the listener exactly once", () => {
    const unsub = vi.fn();
    const spyPort = { ...fakePort(), subscribe: vi.fn(() => unsub) };
    const c = createAnalyzerClient({
      port: spyPort,
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: release,
    });
    expect(spyPort.subscribe).toHaveBeenCalledTimes(1);
    c.dispose();
    expect(unsub).toHaveBeenCalledTimes(1);
  });
  it("treats an empty complete verdict as a protocol error, never an empty success", async () => {
    const p = client.analyze(input());
    port.deliver(
      result("req-00000001", { status: "complete", shards: [], coverage: { indexed: 0, skipped: 0 } }),
      FROM_OFFSCREEN,
    );
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "protocol-error" });
  });
});

describe("forged, replayed and spoofed replies are ignored", () => {
  const senders = {
    "a content script": { id: RUNTIME_ID, url: "https://github.com/o/r", tab: { id: 1 }, frameId: 0 },
    "another extension": { id: "otherextensionid", url: OFFSCREEN_URL },
    "the service worker itself": FROM_SW,
    "an unidentified page": { url: OFFSCREEN_URL },
  };
  it.each(Object.entries(senders))("ignores a result from %s", async (_n, sender) => {
    const p = client.analyze(input());
    port.deliver(result("req-00000001", complete), sender);
    port.deliver(msg("error", "req-00000001", { code: "internal" }), sender);
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(false);
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await expect(p).resolves.toMatchObject({ status: "complete" });
  });
  it("ignores a reply whose sender has our extension id and the offscreen URL but carries a tab", async () => {
    const p = client.analyze(input());
    port.deliver(result("req-00000001", complete), { id: RUNTIME_ID, url: OFFSCREEN_URL, tab: { id: 9 } });
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(false);
  });
  it("ignores a class-instance reply from the right sender", async () => {
    const p = client.analyze(input());
    class Reply {
      channel = CHANNEL;
      v = PROTOCOL_VERSION;
      type = "result";
      id = "req-00000001";
      verdict = complete;
    }
    port.deliver(new Reply(), FROM_OFFSCREEN);
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(false);
  });
  it("ignores replies for unknown ids", () => {
    const p = client.analyze(input());
    port.deliver(result("req-99999999", complete), FROM_OFFSCREEN);
    port.deliver(msg("progress", "req-99999999", { phase: "queued" }), FROM_OFFSCREEN);
    void p;
    expect(release).not.toHaveBeenCalled();
  });
  it("ignores a replayed result for an already finished request", async () => {
    const first = client.analyze(input());
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await first;
    const second = client.analyze(input());
    // replay of the first id must not answer the second request
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    let settled = false;
    void second.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(false);
    port.deliver(result("req-00000002", partial(["index-partial"])), FROM_OFFSCREEN);
    await expect(second).resolves.toMatchObject({ status: "partial" });
  });
  it("a forged malformed reply from a bad sender cannot fail a live job", async () => {
    const p = client.analyze(input());
    port.deliver(result("req-00000001", { junk: 1 }), { id: "x", url: "https://evil.example" });
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await expect(p).resolves.toMatchObject({ status: "complete" });
  });
});

describe("de-duplication per snapshot key", () => {
  it("shares one job (one request on the wire) for concurrent identical keys", async () => {
    const a = client.analyze(input());
    const b = client.analyze(input({ inputComplete: true }));
    expect(b).toBe(a);
    expect(sentIds("analyze")).toHaveLength(1);
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await a;
  });
  it("never shares a job across a different inputComplete: B never receives A's complete verdict", async () => {
    const a = client.analyze(input({ inputComplete: true }));
    const b = await client.analyze(input({ inputComplete: false }));
    expect(b).toEqual({ status: "unavailable", reason: "conflicting-request" });
    expect(sentIds("analyze")).toHaveLength(1);
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await expect(a).resolves.toMatchObject({ status: "complete" });
  });
  it("never shares a job across a different language or file set", async () => {
    const a = client.analyze(input());
    const lang = await client.analyze(input({ language: "javascript" }));
    const files = await client.analyze(input({ files: { kind: "ref", ref: "other" } }));
    const bytesVsRef = await client.analyze(input({ files: { kind: "bytes", entries: [{ path: "a.ts", bytes }] } }));
    for (const v of [lang, files, bytesVsRef])
      expect(v).toEqual({ status: "unavailable", reason: "conflicting-request" });
    void a;
  });
  it("shares a job for identical byte content in distinct arrays", () => {
    const mk = (): AnalyzeInput =>
      input({ files: { kind: "bytes", entries: [{ path: "a.ts", bytes: new Uint8Array([1, 2]) }] } });
    const a = client.analyze(mk());
    expect(client.analyze(mk())).toBe(a);
  });
  it("conflicts when byte content differs", async () => {
    const mk = (b: number): AnalyzeInput =>
      input({ files: { kind: "bytes", entries: [{ path: "a.ts", bytes: new Uint8Array([b]) }] } });
    void client.analyze(mk(1));
    await expect(client.analyze(mk(2))).resolves.toEqual({ status: "unavailable", reason: "conflicting-request" });
  });
  describe("duplicate detection stays cheap", () => {
    const withBytes = (b: Uint8Array): AnalyzeInput =>
      input({ files: { kind: "bytes", entries: [{ path: "a.ts", bytes: b }] } });
    const big = (n: number): Uint8Array => new Uint8Array(n);
    it("shares a job for the same payload object or the same buffer even far above the compare budget", () => {
      const buf = big(SAME_FILES_COMPARE_BUDGET * 4);
      const first = withBytes(buf);
      const a = client.analyze(first);
      expect(client.analyze(first)).toBe(a); // same payload reference
      expect(client.analyze(withBytes(buf))).toBe(a); // same buffer, new wrapper: no content read
    });
    it("decides a length mismatch without reading content", async () => {
      void client.analyze(withBytes(big(SAME_FILES_COMPARE_BUDGET * 4)));
      await expect(client.analyze(withBytes(big(SAME_FILES_COMPARE_BUDGET * 4 + 1)))).resolves.toEqual({
        status: "unavailable",
        reason: "conflicting-request",
      });
    });
    it("compares distinct equal-length buffers byte for byte only within the budget, and fails closed above it", async () => {
      const at = SAME_FILES_COMPARE_BUDGET;
      const within = client.analyze(withBytes(big(at)));
      expect(client.analyze(withBytes(big(at)))).toBe(within); // exactly at the budget: compared, equal
      port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
      await within;
      const keyed = (b: Uint8Array): AnalyzeInput => ({ ...withBytes(b), key: key("c".repeat(40)) });
      void client.analyze(keyed(big(at + 1)));
      await expect(client.analyze(keyed(big(at + 1)))).resolves.toEqual({
        status: "unavailable",
        reason: "conflicting-request",
      });
    });
  });
  it("allows one analyze in flight per client: a second key is refused as busy, nothing is sent for it", async () => {
    const a = client.analyze(input({ key: key("a".repeat(40)) }));
    await expect(client.analyze(input({ key: key("b".repeat(40)) }))).resolves.toEqual({
      status: "unavailable",
      reason: "busy",
    });
    expect(sentIds("analyze")).toHaveLength(1);
    expect(client.analyze(input({ key: key("a".repeat(40)) }))).toBe(a); // the same key still shares the job
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await a;
    void client.analyze(input({ key: key("b".repeat(40)) })); // free again once the job finished
    expect(sentIds("analyze")).toHaveLength(2);
  });
  it("stays busy while a cancelled job has not released, then admits the next one", async () => {
    void client.analyze(input({ key: key("a".repeat(40)) }));
    const c = client.cancel(key("a".repeat(40)));
    await expect(client.analyze(input({ key: key("b".repeat(40)) }))).resolves.toMatchObject({ reason: "busy" });
    port.deliver(msg("cancel-ack", "req-00000001"), FROM_OFFSCREEN);
    await c;
    void client.analyze(input({ key: key("b".repeat(40)) }));
    expect(sentIds("analyze")).toHaveLength(2);
  });
  it("starts a fresh job once the previous one finished", async () => {
    const a = client.analyze(input());
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await a;
    void client.analyze(input());
    expect(sentIds("analyze")).toEqual(["req-00000001", "req-00000002"]);
  });
});

describe("cancellation timing", () => {
  it("resolves the pending analyze as unavailable/cancelled and sends a cancel at once", async () => {
    const p = client.analyze(input());
    void client.cancel(key());
    await expect(p).resolves.toEqual({ status: "unavailable", reason: "cancelled" });
    expect(sentIds("cancel")).toEqual(["req-00000001"]);
  });
  it("reports acked when the ack lands inside 250 ms and never forces release", async () => {
    void client.analyze(input());
    const c = client.cancel(key());
    await vi.advanceTimersByTimeAsync(249);
    port.deliver(msg("cancel-ack", "req-00000001"), FROM_OFFSCREEN);
    await expect(c).resolves.toBe("acked");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release).not.toHaveBeenCalled();
  });
  it("reports ack-timeout at 250 ms, and forces release exactly at 30 s without a terminal message", async () => {
    void client.analyze(input());
    const c = client.cancel(key());
    await vi.advanceTimersByTimeAsync(249);
    let outcome: string | undefined;
    void c.then((o) => {
      outcome = o;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe("ack-timeout");
    await vi.advanceTimersByTimeAsync(29_749);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it("a late ack (after 250 ms, before 30 s) releases without forcing", async () => {
    void client.analyze(input());
    const c = client.cancel(key());
    await vi.advanceTimersByTimeAsync(5_000);
    port.deliver(msg("cancel-ack", "req-00000001"), FROM_OFFSCREEN);
    await expect(c).resolves.toBe("ack-timeout");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release).not.toHaveBeenCalled();
  });
  it("a result arriving after cancel counts as released and does not answer anything", async () => {
    const p = client.analyze(input());
    void client.cancel(key());
    await p;
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release).not.toHaveBeenCalled();
  });
  it("forces release at once when the cancel cannot be sent", async () => {
    void client.analyze(input());
    port.failNextSend();
    void client.cancel(key());
    await vi.advanceTimersByTimeAsync(0);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it("a cancelled key can be analysed again with a new id; the old id stays dead", async () => {
    void client.analyze(input());
    const cancelled = client.cancel(key());
    port.deliver(msg("cancel-ack", "req-00000001"), FROM_OFFSCREEN);
    await cancelled;
    const again = client.analyze(input());
    expect(sentIds("analyze")).toEqual(["req-00000001", "req-00000002"]);
    port.deliver(result("req-00000001", complete), FROM_OFFSCREEN);
    let settled = false;
    void again.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(false);
  });
  it("cancel of an unknown key is not-running", async () => {
    await expect(client.cancel(key())).resolves.toBe("not-running");
  });
  it("a timed-out job forces release at 30 s when the offscreen side stays silent", async () => {
    void client.analyze(input());
    await vi.advanceTimersByTimeAsync(120_000 + 30_000);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
