import { describe, expect, it } from "vitest";
import { LIMITS } from "../../analyzer/protocol";
import { encodeShard, FLAG_ABSTAIN } from "../../defShard";
import {
  createPyAnalyzer,
  firstInvalidSnapshotKey,
  type PyAnalyzeVerdict,
  type PyTimers,
  toWirePyVerdict,
} from "./driver";
import type { PyCoverage, PyIndexOutcome } from "./port";
import type { PyWorkerReply, PyWorkerRequest, WorkerLike } from "./workerRunner";

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null;
  onerror: WorkerLike["onerror"] = null;
  onmessageerror: WorkerLike["onmessageerror"] = null;
  terminated = false;
  posted: { message: PyWorkerRequest; transfer: ArrayBuffer[] | undefined }[] = [];
  throwOnPost = false;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void {
    if (this.throwOnPost) throw new Error("DataCloneError");
    this.posted.push({ message: message as PyWorkerRequest, transfer });
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(data: unknown): void {
    this.onmessage?.({ data });
  }
  get token(): number {
    return this.posted[this.posted.length - 1]?.message.token ?? -1;
  }
}

const coverage = (skipped = 0): PyCoverage => ({
  engine: { id: "fake", version: "1" },
  files: { indexed: 1, skipped, skippedByReason: {}, ignored: 0 },
  occurrences: {
    total: 1,
    answered: 0,
    constructorToClass: 0,
    external: 0,
    abstained: 1,
    abstainedByReason: {},
    multiDeclaration: 0,
  },
  limits: { filesDropped: 0, totalStepsExhausted: false, aborted: false },
  cancelled: false,
});
const goodShard = (path: string): Uint8Array =>
  encodeShard({
    paths: [path],
    occ: Uint32Array.from([1, 0, 1]),
    targets: Uint32Array.from([0, 0, 0]),
    flags: Uint8Array.from([FLAG_ABSTAIN]),
  });
const outcome = (
  status: "complete" | "partial" = "complete",
  shards = new Map([["a.py", goodShard("a.py")]]),
  skipped = 0,
): Exclude<PyIndexOutcome, { status: "cancelled" }> => ({ status, shards, coverage: coverage(skipped) });
const reply = (token: number, o = outcome()): PyWorkerReply => ({ type: "outcome", token, outcome: o });
const snapshot = (entries: Record<string, number[]> = { "a.py": [1, 2], "README.md": [3] }): Map<string, Uint8Array> =>
  new Map(Object.entries(entries).map(([k, v]) => [k, new Uint8Array(v)]));

function fakeTimers(): PyTimers & { fire(): void; cleared: unknown[]; pending: () => boolean } {
  let fn: (() => void) | null = null;
  const cleared: unknown[] = [];
  return {
    set: (f) => {
      fn = f;
      return "t1";
    },
    clear: (h) => {
      cleared.push(h);
      fn = null;
    },
    fire: () => fn?.(),
    cleared,
    pending: () => fn !== null,
  };
}

function setup(timeoutMs = 1000) {
  const workers: FakeWorker[] = [];
  const timers = fakeTimers();
  const analyzer = createPyAnalyzer({
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    timeoutMs,
    timers,
  });
  return { analyzer, workers, timers };
}
const request = (files = snapshot(), inputComplete = true) => ({ files, inputComplete });
const unavailable = (reason: string): PyAnalyzeVerdict => ({ status: "unavailable", reason }) as PyAnalyzeVerdict;

describe("PyAnalyzer snapshot validation", () => {
  it.each([
    ["an unsafe key", { "../x.py": [1] }],
    ["a backslash key", { "a\\b.py": [1] }],
    ["an absolute key", { "/a.py": [1] }],
    ["keys that differ only by case", { "A.py": [1], "a.py": [2] }],
  ])("refuses %s with files-unavailable and spawns no worker", async (_n, entries) => {
    const { analyzer, workers } = setup();
    expect(await analyzer.analyze("job-00001", request(snapshot(entries)))).toEqual(unavailable("files-unavailable"));
    expect(workers).toHaveLength(0);
  });

  it("refuses more files than LIMITS.maxFiles", async () => {
    const { analyzer, workers } = setup();
    const many = new Map<string, Uint8Array>();
    for (let i = 0; i <= LIMITS.maxFiles; i++) many.set(`f${i}.py`, new Uint8Array(0));
    expect(await analyzer.analyze("job-00001", request(many))).toEqual(unavailable("files-unavailable"));
    expect(workers).toHaveLength(0);
  });

  it("refuses more bytes than LIMITS.maxTotalBytes", async () => {
    const { analyzer, workers } = setup();
    const big = new Uint8Array(1);
    Object.defineProperty(big, "byteLength", { value: LIMITS.maxTotalBytes + 1 });
    expect(await analyzer.analyze("job-00001", request(new Map([["a.py", big]])))).toEqual(
      unavailable("files-unavailable"),
    );
    expect(workers).toHaveLength(0);
  });

  it("refuses a view over a SharedArrayBuffer", async () => {
    const { analyzer, workers } = setup();
    const shared = new Uint8Array(new SharedArrayBuffer(4));
    expect(await analyzer.analyze("job-00001", request(new Map([["a.py", shared]])))).toEqual(
      unavailable("files-unavailable"),
    );
    expect(workers).toHaveLength(0);
  });

  it("refuses an id outside the protocol pattern", async () => {
    const { analyzer, workers } = setup();
    expect(await analyzer.analyze("x", request())).toEqual(unavailable("files-unavailable"));
    expect(workers).toHaveLength(0);
  });

  it("firstInvalidSnapshotKey reports the offending key", () => {
    expect(firstInvalidSnapshotKey(["ok.py", "dir/ok.py"])).toBeUndefined();
    expect(firstInvalidSnapshotKey(["ok.py", "a/../b.py"])).toBe("a/../b.py");
    expect(firstInvalidSnapshotKey(["Ok.py", "ok.py"])).toBe("ok.py");
  });
});

describe("PyAnalyzer run", () => {
  it("sends only Python files, with structured-clone-safe data and only ArrayBuffer transfers", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    const post = workers[0]?.posted[0];
    expect(post?.message.files.map((f) => f.path)).toEqual(["a.py"]);
    expect(() => structuredClone(post?.message)).not.toThrow();
    expect(post?.transfer?.every((b) => b instanceof ArrayBuffer)).toBe(true);
    workers[0]?.emit(reply(workers[0].token));
    const v = await p;
    expect(v.status).toBe("complete");
  });

  it("answers complete and cacheable only when nothing was skipped and the input was complete", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    workers[0]?.emit(reply(workers[0].token));
    expect(await p).toMatchObject({ status: "complete", cacheable: true });
  });

  it.each([
    ["an incomplete input", request(snapshot(), false), outcome(), ["input-incomplete"]],
    ["a partial index", request(), outcome("partial"), ["index-partial"]],
    ["skipped files", request(), outcome("complete", undefined, 2), ["files-skipped"]],
  ])("answers partial and not cacheable for %s", async (_n, req, out, reasons) => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", req);
    workers[0]?.emit(reply(workers[0].token, out));
    expect(await p).toMatchObject({ status: "partial", cacheable: false, reasons });
  });

  it("refuses a second job while one is in flight, and the first still completes", async () => {
    const { analyzer, workers } = setup();
    const first = analyzer.analyze("job-00001", request());
    expect(await analyzer.analyze("job-00002", request())).toEqual(unavailable("busy"));
    workers[0]?.emit(reply(workers[0].token));
    expect((await first).status).toBe("complete");
  });

  it("reuses the worker for the next job", async () => {
    const { analyzer, workers } = setup();
    const a = analyzer.analyze("job-00001", request());
    workers[0]?.emit(reply(workers[0].token));
    await a;
    const b = analyzer.analyze("job-00002", request());
    workers[0]?.emit(reply(workers[0].token));
    await b;
    expect(workers).toHaveLength(1);
  });
});

describe("PyAnalyzer cancellation and deadline", () => {
  it("terminates the worker synchronously on cancel and publishes nothing, even for a queued reply", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    const w = workers[0] as FakeWorker;
    const token = w.token;
    expect(analyzer.cancel("job-00001")).toBe(true);
    expect(w.terminated).toBe(true); // before any await: the ack deadline is met by terminating inside cancel
    w.emit(reply(token)); // a reply the dead worker had already queued
    expect(await p).toEqual({ status: "cancelled" });
  });

  it("cancel of an unknown id is false and leaves the job running", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    expect(analyzer.cancel("job-99999")).toBe(false);
    expect(workers[0]?.terminated).toBe(false);
    workers[0]?.emit(reply(workers[0].token));
    expect((await p).status).toBe("complete");
  });

  it("respawns a fresh worker after a cancel", async () => {
    const { analyzer, workers } = setup();
    const a = analyzer.analyze("job-00001", request());
    analyzer.cancel("job-00001");
    await a;
    const b = analyzer.analyze("job-00002", request());
    expect(workers).toHaveLength(2);
    workers[1]?.emit(reply(workers[1].token));
    expect((await b).status).toBe("complete");
  });

  it("treats an aborted signal as cancelled", async () => {
    const { analyzer, workers } = setup();
    const ctl = new AbortController();
    const p = analyzer.analyze("job-00001", request(), ctl.signal);
    ctl.abort();
    expect(workers[0]?.terminated).toBe(true);
    expect(await p).toEqual({ status: "cancelled" });
  });

  it("terminates at the deadline and answers analyzer-error, not cancelled", async () => {
    const { analyzer, workers, timers } = setup();
    const p = analyzer.analyze("job-00001", request());
    expect(timers.pending()).toBe(true);
    timers.fire();
    expect(workers[0]?.terminated).toBe(true);
    expect(await p).toEqual(unavailable("analyzer-error"));
  });

  it("clears the deadline when the job settles", async () => {
    const { analyzer, workers, timers } = setup();
    const p = analyzer.analyze("job-00001", request());
    workers[0]?.emit(reply(workers[0].token));
    await p;
    expect(timers.cleared).toEqual(["t1"]);
    expect(timers.pending()).toBe(false);
  });

  it("dispose cancels the job in flight and refuses later jobs", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    analyzer.dispose();
    expect(workers[0]?.terminated).toBe(true);
    expect(await p).toEqual({ status: "cancelled" });
    expect(await analyzer.analyze("job-00002", request())).toEqual(unavailable("analyzer-error"));
  });
});

describe("PyAnalyzer worker failures map to analyzer-error", () => {
  const bigShard = (): Uint8Array => {
    const b = new Uint8Array(1);
    Object.defineProperty(b, "byteLength", { value: LIMITS.maxTotalBytes + 1 });
    return b;
  };
  it.each([
    ["a non-object reply", (_t: number) => "boom"],
    ["a reply with an extra key", (t: number) => ({ ...reply(t), extra: 1 })],
    ["a reply for another token", (t: number) => reply(t + 1)],
    ["a cancelled outcome", (t: number) => ({ type: "outcome", token: t, outcome: { status: "cancelled" } })],
    [
      "more shards than LIMITS.maxFiles",
      (t: number) => {
        const shards = new Map<string, Uint8Array>();
        for (let i = 0; i <= LIMITS.maxFiles; i++) shards.set(`f${i}.py`, new Uint8Array(0));
        return reply(t, outcome("complete", shards));
      },
    ],
    ["shards over LIMITS.maxTotalBytes", (t: number) => reply(t, outcome("complete", new Map([["a.py", bigShard()]])))],
    [
      "a shard for an unsafe path",
      (t: number) => reply(t, outcome("complete", new Map([["../a.py", goodShard("a.py")]]))),
    ],
    [
      "a SharedArrayBuffer shard",
      (t: number) => reply(t, outcome("complete", new Map([["a.py", new Uint8Array(new SharedArrayBuffer(4))]]))),
    ],
    [
      "a shard that does not decode",
      (t: number) => reply(t, outcome("complete", new Map([["a.py", new Uint8Array(8)]]))),
    ],
    [
      "a shard for a file that was not sent",
      (t: number) => reply(t, outcome("complete", new Map([["other.py", goodShard("other.py")]]))),
    ],
    [
      "a shard that decodes under another path",
      (t: number) => reply(t, outcome("complete", new Map([["a.py", goodShard("b.py")]]))),
    ],
  ])("%s", async (_n, make) => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    const w = workers[0] as FakeWorker;
    w.emit(make(w.token));
    expect(await p).toEqual(unavailable("analyzer-error"));
  });

  it("a worker error event", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    workers[0]?.onerror?.({});
    expect(await p).toEqual(unavailable("analyzer-error"));
    expect(workers[0]?.terminated).toBe(true);
  });

  it("a message error event", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request());
    workers[0]?.onmessageerror?.({});
    expect(await p).toEqual(unavailable("analyzer-error"));
  });

  it("a postMessage that throws", async () => {
    const workers: FakeWorker[] = [];
    const analyzer = createPyAnalyzer({
      createWorker: () => {
        const w = new FakeWorker();
        w.throwOnPost = true;
        workers.push(w);
        return w;
      },
      timeoutMs: 1000,
      timers: fakeTimers(),
    });
    expect(await analyzer.analyze("job-00001", request())).toEqual(unavailable("analyzer-error"));
  });

  it("a worker factory that throws", async () => {
    const analyzer = createPyAnalyzer({
      createWorker: () => {
        throw new Error("CSP");
      },
      timeoutMs: 1000,
      timers: fakeTimers(),
    });
    expect(await analyzer.analyze("job-00001", request())).toEqual(unavailable("analyzer-error"));
  });
});

describe("toWirePyVerdict", () => {
  const shards = new Map([["a.py", new Uint8Array([1])]]);
  it("maps complete and partial to the wire shape with the file counts only", () => {
    expect(toWirePyVerdict({ status: "complete", cacheable: true, shards, coverage: coverage() })).toEqual({
      status: "complete",
      shards: [{ path: "a.py", bytes: new Uint8Array([1]) }],
      coverage: { indexed: 1, skipped: 0 },
    });
    expect(
      toWirePyVerdict({
        status: "partial",
        cacheable: false,
        reasons: ["files-skipped"],
        shards,
        coverage: coverage(2),
      }),
    ).toMatchObject({ status: "partial", reasons: ["files-skipped"], coverage: { indexed: 1, skipped: 2 } });
  });

  it("keeps wire reasons and reports busy as analyzer-error (the wire has no busy)", () => {
    expect(toWirePyVerdict({ status: "unavailable", reason: "files-unavailable" })).toEqual({
      status: "unavailable",
      reason: "files-unavailable",
    });
    expect(toWirePyVerdict({ status: "unavailable", reason: "busy" })).toEqual({
      status: "unavailable",
      reason: "analyzer-error",
    });
  });
});
