import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type FakePort,
  FROM_OFFSCREEN,
  FROM_SW,
  fakePort,
  key,
  OFFSCREEN_URL,
  RUNTIME_ID,
  SW_URL,
} from "../../../tests/support/analyzerPort";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createAnalyzerClient } from "../../analyzer/client";
import { CHANNEL, type FilesPayload, PROTOCOL_VERSION } from "../../analyzer/protocol";
import type { PyAnalyzeRequest, PyAnalyzeVerdict } from "../py/wirePyVerdict";
import { type AnalyzeRequest, type AnalyzeVerdict, analyze as realAnalyze } from "./analyzerHost";
import { PROGRESS_MIN_INTERVAL_MS, startOffscreenHandler } from "./offscreenHandler";

const ID = "req-00000001";
const files = (): FilesPayload => ({
  kind: "bytes",
  entries: [{ path: "a.ts", bytes: new TextEncoder().encode("export const x = 1;\nexport const y = x;\n") }],
});
const analyzeMsg = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: CHANNEL,
  v: PROTOCOL_VERSION,
  type: "analyze",
  id: ID,
  key: key(),
  language: "typescript",
  files: files(),
  inputComplete: true,
  ...over,
});
const cancelMsg = (id = ID): Record<string, unknown> => ({ channel: CHANNEL, v: PROTOCOL_VERSION, type: "cancel", id });
const types = (port: FakePort): string[] => port.sent.map((m) => (m as Record<string, string>)["type"] as string);
const last = (port: FakePort): Record<string, unknown> => port.sent[port.sent.length - 1] as Record<string, unknown>;

let port: FakePort;
let queue: (() => void)[];
let rejected: string[];
let analyzeSpy: ReturnType<typeof vi.fn<(r: AnalyzeRequest) => AnalyzeVerdict>>;
const libs = new Map([["lib.d.ts", ""]]);
const emptyCov = {
  files: { indexed: 1, skipped: 0, skippedByReason: {}, inferred: 0 },
} as unknown as Extract<AnalyzeVerdict, { status: "complete" }>["coverage"];

function start(over: Partial<Parameters<typeof startOffscreenHandler>[0]> = {}): () => void {
  return startOffscreenHandler({
    port,
    runtimeId: RUNTIME_ID,
    swUrl: SW_URL,
    getLibFiles: () => libs,
    resolveRef: () => null,
    analyze: analyzeSpy,
    schedule: (fn) => void queue.push(fn),
    onReject: (r) => void rejected.push(r),
    ...over,
  });
}
const flush = (): void => {
  for (const fn of queue.splice(0)) fn();
};

beforeEach(() => {
  port = fakePort();
  queue = [];
  rejected = [];
  analyzeSpy = vi.fn<(r: AnalyzeRequest) => AnalyzeVerdict>(() => ({
    status: "complete",
    cacheable: true,
    shards: new Map([["a.ts", new Uint8Array(1)]]),
    coverage: emptyCov,
  }));
});

describe("request handling", () => {
  it("queues, reports progress and answers a complete verdict for a valid request", () => {
    start();
    port.deliver(analyzeMsg(), FROM_SW);
    expect(types(port)).toEqual(["progress"]);
    flush();
    expect(types(port)).toEqual(["progress", "progress", "result"]);
    expect(last(port)).toMatchObject({ id: ID, verdict: { status: "complete", coverage: { indexed: 1, skipped: 0 } } });
  });
  it("sends the refs and refCoverage of a complete verdict, and none for a partial one", () => {
    const refCoverage = {
      shardsComplete: 1,
      shardsPartial: 0,
      shardsOmittedCap: 0,
      shardsOmittedCodec: 0,
      symbols: 0,
      symbolsPartial: 0,
      abstained: 0,
      multi: 0,
    };
    analyzeSpy.mockImplementationOnce(() => ({
      status: "complete",
      cacheable: true,
      shards: new Map([["a.ts", new Uint8Array(1)]]),
      refs: new Map([["a.ts", new Uint8Array(2)]]),
      refCoverage,
      coverage: emptyCov,
    }));
    start();
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    const sent = (last(port)["verdict"] as Record<string, unknown>) ?? {};
    expect(sent["refs"]).toEqual([{ path: "a.ts", bytes: new Uint8Array(2) }]);
    expect(sent["refCoverage"]).toEqual(refCoverage);
  });
  describe("counted progress", () => {
    const counted = (): Record<string, unknown>[] =>
      port.sent.filter((m) => (m as Record<string, unknown>)["done"] !== undefined) as Record<string, unknown>[];
    const reporting = (steps: number): void => {
      analyzeSpy.mockImplementation((r) => {
        for (let i = 0; i <= steps; i++) r.onProgress?.(i, steps);
        return { status: "complete", cacheable: true, shards: new Map(), coverage: emptyCov };
      });
    };
    it("sends the first and the final count and throttles the ones in between", () => {
      reporting(5);
      start({ now: () => 1000 });
      port.deliver(analyzeMsg(), FROM_SW);
      flush();
      expect(counted().map((m) => [m["done"], m["total"]])).toEqual([
        [0, 5],
        [5, 5],
      ]);
      expect(counted()[0]).toMatchObject({ type: "progress", id: ID, phase: "indexing" });
    });
    it("sends a count again once the interval has passed", () => {
      let t = 0;
      analyzeSpy.mockImplementation((r) => {
        r.onProgress?.(0, 3);
        t += PROGRESS_MIN_INTERVAL_MS;
        r.onProgress?.(1, 3);
        t += PROGRESS_MIN_INTERVAL_MS - 1;
        r.onProgress?.(2, 3);
        return { status: "complete", cacheable: true, shards: new Map(), coverage: emptyCov };
      });
      start({ now: () => t });
      port.deliver(analyzeMsg(), FROM_SW);
      flush();
      expect(counted().map((m) => m["done"])).toEqual([0, 1]);
    });
    it("still sends the final count when the clock runs backwards", () => {
      let t = 5000;
      analyzeSpy.mockImplementation((r) => {
        r.onProgress?.(0, 3);
        t = 100;
        r.onProgress?.(1, 3);
        r.onProgress?.(3, 3);
        return { status: "complete", cacheable: true, shards: new Map(), coverage: emptyCov };
      });
      start({ now: () => t });
      port.deliver(analyzeMsg(), FROM_SW);
      flush();
      expect(counted().map((m) => m["done"])).toEqual([0, 3]);
    });
    it("sends no count once the job is cancelled", () => {
      analyzeSpy.mockImplementation((r) => {
        port.deliver(cancelMsg(), FROM_SW);
        r.onProgress?.(1, 2);
        return { status: "cancelled" };
      });
      start();
      port.deliver(analyzeMsg(), FROM_SW);
      flush();
      expect(counted()).toEqual([]);
      expect(last(port)).toMatchObject({ type: "cancel-ack" });
    });
  });
  it("passes inputComplete from the request to the analyzer (the gate is not hard-coded)", () => {
    start();
    port.deliver(analyzeMsg({ inputComplete: false }), FROM_SW);
    flush();
    expect(analyzeSpy.mock.calls[0]?.[0].inputComplete).toBe(false);
  });
  it("a real analysis with incomplete input is partial, never complete", () => {
    start({ analyze: realAnalyze, getLibFiles: loadLibFiles });
    const real = snapshotOf({ "a.ts": "export const x = 1;\n" });
    port.deliver(
      analyzeMsg({
        inputComplete: false,
        files: { kind: "bytes", entries: [...real].map(([path, bytes]) => ({ path, bytes })) },
      }),
      FROM_SW,
    );
    flush();
    expect(last(port)).toMatchObject({ type: "result", verdict: { status: "partial", reasons: ["input-incomplete"] } });
  }, 60_000); // loads the compiler and its lib files: slow under parallel load
  it("answers an unsupported language as unavailable, not as an empty result", () => {
    start({ analyze: () => ({ status: "unavailable", reason: "unsupported-language" }) });
    port.deliver(analyzeMsg({ language: "cobol" }), FROM_SW);
    flush();
    expect(last(port)).toMatchObject({ verdict: { status: "unavailable", reason: "unsupported-language" } });
  });
  it("resolves a file reference, and answers files-unavailable for an unknown one", () => {
    const resolveRef = vi.fn((r: string) => (r === "ok" ? new Map([["a.ts", new Uint8Array(1)]]) : null));
    start({ resolveRef });
    port.deliver(analyzeMsg({ files: { kind: "ref", ref: "ok" } }), FROM_SW);
    port.deliver(analyzeMsg({ id: "req-00000002", files: { kind: "ref", ref: "nope" } }), FROM_SW);
    flush();
    expect(analyzeSpy).toHaveBeenCalledTimes(1);
    expect(last(port)).toMatchObject({
      id: "req-00000002",
      verdict: { status: "unavailable", reason: "files-unavailable" },
    });
  });
  it("answers libs-unavailable (not an empty result) while compiler libs are missing", () => {
    start({ getLibFiles: () => null });
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(last(port)).toMatchObject({ verdict: { status: "unavailable", reason: "libs-unavailable" } });
  });
  it("answers an internal error when the analyzer throws", () => {
    start({
      analyze: () => {
        throw new Error("boom");
      },
    });
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    expect(last(port)).toEqual({ channel: CHANNEL, v: 1, type: "error", id: ID, code: "internal" });
  });
});

describe("rejection", () => {
  it.each([
    ["a content script", { id: RUNTIME_ID, url: "https://github.com/o/r", tab: { id: 1 }, frameId: 0 }],
    ["another extension", { id: "otherextensionid", url: SW_URL }],
    ["the offscreen document itself", FROM_OFFSCREEN],
    ["no sender identity", {}],
  ])("ignores a valid request from %s", (_n, sender) => {
    start();
    port.deliver(analyzeMsg(), sender);
    flush();
    expect(port.sent).toHaveLength(0);
    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(rejected).toEqual(["sender"]);
  });
  it("answers bad-request once for a malformed message with a fresh id, and nothing for non-channel junk", () => {
    start();
    port.deliver(analyzeMsg({ language: "" }), FROM_SW);
    port.deliver({ hello: "world" }, FROM_SW);
    flush();
    expect(port.sent).toEqual([{ channel: CHANNEL, v: 1, type: "error", id: ID, code: "bad-request" }]);
    expect(analyzeSpy).not.toHaveBeenCalled();
  });
  it("drops a reused id while the job is queued, and after it finished (replay)", () => {
    start();
    port.deliver(analyzeMsg(), FROM_SW);
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    expect(analyzeSpy).toHaveBeenCalledTimes(1);
    expect(rejected).toEqual(["id-reuse", "id-reuse"]);
  });
  it("does not answer a malformed request that reuses a live id (cannot kill the real job)", () => {
    start();
    port.deliver(analyzeMsg(), FROM_SW);
    port.deliver(analyzeMsg({ language: "" }), FROM_SW);
    expect(types(port)).toEqual(["progress"]);
  });
  it("ignores a cancel for an unknown id", () => {
    start();
    port.deliver(cancelMsg("req-99999999"), FROM_SW);
    expect(port.sent).toHaveLength(0);
    expect(rejected).toEqual(["cancel-unknown"]);
  });
  it("ignores a request from the right id and url when it carries a tab", () => {
    start();
    port.deliver(analyzeMsg(), { id: RUNTIME_ID, url: SW_URL, tab: { id: 1 } });
    flush();
    expect(port.sent).toHaveLength(0);
    expect(rejected).toEqual(["sender"]);
  });
  it("survives a port whose send throws synchronously", () => {
    start();
    port.send = () => {
      throw new Error("sync boom");
    };
    expect(() => {
      port.deliver(analyzeMsg(), FROM_SW);
      flush();
    }).not.toThrow();
  });
  it("stops listening once the returned unsubscribe is called", () => {
    const stop = start();
    stop();
    port.deliver(analyzeMsg(), FROM_SW);
    expect(port.sent).toHaveLength(0);
  });
});

describe("cancellation", () => {
  it("acknowledges a cancel that lands before the job starts, and never runs the analyzer", () => {
    start();
    port.deliver(analyzeMsg(), FROM_SW);
    port.deliver(cancelMsg(), FROM_SW);
    flush();
    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(types(port)).toEqual(["progress", "cancel-ack"]);
  });
  it("acknowledges (and sends no result) when the analyzer reports cancelled", () => {
    start({
      analyze: (r) => {
        port.deliver(cancelMsg(), FROM_SW);
        return r.cancel?.isCancellationRequested()
          ? { status: "cancelled" }
          : { status: "unavailable", reason: "analyzer-error" };
      },
    });
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    expect(types(port)).toEqual(["progress", "progress", "cancel-ack"]);
  });
  it("prefers the ack over a result computed after the cancel arrived", () => {
    start({
      analyze: () => {
        port.deliver(cancelMsg(), FROM_SW);
        return { status: "complete", cacheable: true, shards: new Map(), coverage: emptyCov };
      },
    });
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    expect(types(port).filter((t) => t === "result")).toEqual([]);
    expect(last(port)).toMatchObject({ type: "cancel-ack" });
  });
});

describe("python branch", () => {
  const PID = "req-00000002";
  const pyFiles = (): FilesPayload => ({
    kind: "bytes",
    entries: [{ path: "a.py", bytes: new TextEncoder().encode("def f(): pass\n") }],
  });
  const pyMsg = (over: Record<string, unknown> = {}): Record<string, unknown> =>
    analyzeMsg({ language: "python", files: pyFiles(), ...over });
  const pyComplete: PyAnalyzeVerdict = {
    status: "complete",
    cacheable: true,
    shards: new Map([["a.py", new Uint8Array(1)]]),
    coverage: { files: { indexed: 1, skipped: 0 } } as unknown as Extract<
      PyAnalyzeVerdict,
      { status: "complete" }
    >["coverage"],
  };
  const settleAll = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  type Fake = {
    analyze: ReturnType<typeof vi.fn<(id: string, r: PyAnalyzeRequest) => Promise<PyAnalyzeVerdict>>>;
    cancel: ReturnType<typeof vi.fn<(id: string) => boolean>>;
    resolve: (v: PyAnalyzeVerdict) => void;
    reject: (e: unknown) => void;
  };
  /** A fake whose `analyze` stays pending until resolved; like the real runner, `cancel` settles the job as cancelled at once. */
  function fakePy(): Fake {
    let resolve: (v: PyAnalyzeVerdict) => void = () => undefined;
    let reject: (e: unknown) => void = () => undefined;
    const analyze = vi.fn<(id: string, r: PyAnalyzeRequest) => Promise<PyAnalyzeVerdict>>(
      () =>
        new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        }),
    );
    const cancel = vi.fn<(id: string) => boolean>(() => {
      resolve({ status: "cancelled" });
      return true;
    });
    return { analyze, cancel, resolve: (v) => resolve(v), reject: (e) => reject(e) };
  }
  const terminal = (): string[] => types(port).filter((t) => t === "result" || t === "cancel-ack" || t === "error");

  it("runs a python job even when the TS libs are null, passing files and inputComplete", async () => {
    const py = fakePy();
    start({ python: py, getLibFiles: () => null });
    port.deliver(pyMsg({ inputComplete: false }), FROM_SW);
    flush();
    expect(types(port)).toEqual(["progress", "progress"]);
    expect(py.analyze).toHaveBeenCalledTimes(1);
    const [id, req] = py.analyze.mock.calls[0] as [string, PyAnalyzeRequest];
    expect(id).toBe(ID);
    expect(req.inputComplete).toBe(false);
    expect([...req.files.keys()]).toEqual(["a.py"]);
    py.resolve(pyComplete);
    await settleAll();
    expect(last(port)).toMatchObject({ type: "result", id: ID, verdict: { status: "complete" } });
    expect(analyzeSpy).not.toHaveBeenCalled();
  });
  it("sends queued then indexing progress before the single result", async () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    py.resolve(pyComplete);
    await settleAll();
    expect(
      port.sent.map((m) => [(m as Record<string, string>)["type"], (m as Record<string, string>)["phase"]]),
    ).toEqual([
      ["progress", "queued"],
      ["progress", "indexing"],
      ["result", undefined],
    ]);
  });
  it("maps a busy verdict to analyzer-error", async () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    py.resolve({ status: "unavailable", reason: "busy" });
    await settleAll();
    expect(last(port)).toMatchObject({ type: "result", verdict: { status: "unavailable", reason: "analyzer-error" } });
  });
  it("answers an internal error, once, when the analyzer rejects", async () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    py.reject(new Error("boom"));
    await settleAll();
    expect(last(port)).toEqual({ channel: CHANNEL, v: 1, type: "error", id: ID, code: "internal" });
    expect(terminal()).toEqual(["error"]);
  });
  it("answers an internal error when the analyzer throws synchronously", () => {
    start({
      python: {
        analyze: () => {
          throw new Error("sync");
        },
        cancel: () => false,
      },
    });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    expect(terminal()).toEqual(["error"]);
  });
  it("answers unsupported-language for python when no python analyzer is injected", () => {
    start({ analyze: realAnalyze });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    expect(last(port)).toMatchObject({ verdict: { status: "unavailable", reason: "unsupported-language" } });
  });
  it("does not use the python analyzer for a typescript job", () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(analyzeMsg(), FROM_SW);
    flush();
    expect(py.analyze).not.toHaveBeenCalled();
    expect(analyzeSpy).toHaveBeenCalledTimes(1);
    expect(last(port)).toMatchObject({ type: "result" });
  });
  it("answers files-unavailable before the python branch, without calling the analyzer", () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg({ files: { kind: "ref", ref: "nope" } }), FROM_SW);
    flush();
    expect(py.analyze).not.toHaveBeenCalled();
    expect(last(port)).toMatchObject({ verdict: { status: "unavailable", reason: "files-unavailable" } });
  });
  it("acknowledges a cancel that lands before the scheduled run and never starts the analyzer", () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    port.deliver(cancelMsg(), FROM_SW);
    flush();
    expect(py.analyze).not.toHaveBeenCalled();
    expect(py.cancel).not.toHaveBeenCalled();
    expect(types(port)).toEqual(["progress", "cancel-ack"]);
  });
  it("a cancel during analysis terminates the job and yields exactly one cancel-ack", async () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    port.deliver(cancelMsg(), FROM_SW);
    expect(py.cancel).toHaveBeenCalledWith(ID);
    expect(terminal()).toEqual([]); // the ack goes out a microtask later
    await settleAll();
    expect(terminal()).toEqual(["cancel-ack"]);
  });
  it("a python.cancel that throws does not escape the listener, and the job still ends with one cancel-ack", async () => {
    const py = fakePy();
    py.cancel.mockImplementation(() => {
      throw new Error("cancel boom");
    });
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    expect(() => port.deliver(cancelMsg(), FROM_SW)).not.toThrow();
    py.resolve({ status: "cancelled" });
    await settleAll();
    expect(terminal()).toEqual(["cancel-ack"]);
  });
  it("prefers the ack over a result that settles after the cancel arrived", async () => {
    const py = fakePy();
    py.cancel.mockImplementation(() => true); // cancel does not settle: the analyzer still reports a result
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    port.deliver(cancelMsg(), FROM_SW);
    py.resolve(pyComplete);
    await settleAll();
    expect(terminal()).toEqual(["cancel-ack"]);
  });
  it("a cancel after the result is ignored and sends no second terminal message", async () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    py.resolve(pyComplete);
    await settleAll();
    port.deliver(cancelMsg(), FROM_SW);
    await settleAll();
    expect(py.cancel).not.toHaveBeenCalled();
    expect(terminal()).toEqual(["result"]);
    expect(rejected).toEqual(["cancel-unknown"]);
  });
  it("keeps the id active until the analyzer settles, so a duplicate id is dropped meanwhile and after", async () => {
    const py = fakePy();
    start({ python: py });
    port.deliver(pyMsg(), FROM_SW);
    flush();
    port.deliver(pyMsg(), FROM_SW);
    py.resolve(pyComplete);
    await settleAll();
    port.deliver(pyMsg(), FROM_SW);
    flush();
    expect(py.analyze).toHaveBeenCalledTimes(1);
    expect(rejected).toEqual(["id-reuse", "id-reuse"]);
  });
  it("hands a second concurrent job to the analyzer, whose busy verdict is answered as analyzer-error", async () => {
    const calls: string[] = [];
    start({
      python: {
        analyze: (id) => {
          calls.push(id);
          return Promise.resolve(
            calls.length === 1 ? pyComplete : ({ status: "unavailable", reason: "busy" } as PyAnalyzeVerdict),
          );
        },
        cancel: () => false,
      },
    });
    port.deliver(pyMsg(), FROM_SW);
    port.deliver(pyMsg({ id: PID }), FROM_SW);
    flush();
    await settleAll();
    expect(calls).toEqual([ID, PID]);
    expect(port.sent.filter((m) => (m as Record<string, string>)["type"] === "result")).toMatchObject([
      { id: ID, verdict: { status: "complete" } },
      { id: PID, verdict: { status: "unavailable", reason: "analyzer-error" } },
    ]);
  });
});

/** What one side sends is delivered to the other (structured-cloned, as the runtime does) with that side's identity. */
function loopback(sw: FakePort, off: FakePort): void {
  sw.send = (m) => {
    queueMicrotask(() => off.deliver(structuredClone(m), FROM_SW));
    return Promise.resolve();
  };
  off.send = (m) => {
    queueMicrotask(() => sw.deliver(structuredClone(m), FROM_OFFSCREEN));
    return Promise.resolve();
  };
}

describe("client and handler together", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("round-trips a request through both validators over a loopback", async () => {
    const sw = fakePort();
    const off = fakePort();
    // Loopback: what one side sends is delivered to the other with that side's identity.
    loopback(sw, off);
    port = off;
    start({ schedule: (fn) => void setTimeout(fn, 0) });
    const client = createAnalyzerClient({
      port: sw,
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: () => undefined,
    });
    const p = client.analyze({ key: key(), language: "typescript", files: files(), inputComplete: true });
    await vi.advanceTimersByTimeAsync(10);
    await expect(p).resolves.toMatchObject({ status: "complete", coverage: { indexed: 1, skipped: 0 } });
    client.dispose();
  });
  it("a cancel that lands before the job starts round-trips to an ack well inside 250 ms", async () => {
    const sw = fakePort();
    const off = fakePort();
    loopback(sw, off);
    port = off;
    start({ schedule: (fn) => void setTimeout(fn, 50) });
    const client = createAnalyzerClient({
      port: sw,
      runtimeId: RUNTIME_ID,
      offscreenUrl: OFFSCREEN_URL,
      forceRelease: () => undefined,
    });
    void client.analyze({ key: key(), language: "typescript", files: files(), inputComplete: true });
    await vi.advanceTimersByTimeAsync(1);
    const c = client.cancel(key());
    await vi.advanceTimersByTimeAsync(60);
    await expect(c).resolves.toBe("acked");
    client.dispose();
  });
});
