import { describe, expect, it, vi } from "vitest";

import { LIMITS, parseOffscreenToSw, type WireVerdict, wrap } from "../../analyzer/protocol";
import { usagesState } from "../../analyzer/refCoverage";
import { createAssembler, encodeMessage } from "../../analyzer/wire";
import { decodeShard, encodeShard, FLAG_ABSTAIN } from "../../defShard";
import { decodeRefShard, usagesOf } from "../../refShard";
import { buildRefShards, DEFAULT_REF_CAPS } from "../usages";
import { createPyAnalyzer, firstInvalidSnapshotKey, type PyAnalyzeVerdict, refsOf, toWirePyVerdict } from "./driver";
import type { PyCoverage, PyIndexOutcome } from "./port";
import type { PyWorkerReply, PyWorkerRequest, WorkerLike } from "./workerRunner";

vi.mock("../usages", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../usages")>();
  return { ...actual, buildRefShards: vi.fn(actual.buildRefShards) };
});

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

const coverage = (skipped = 0, indexed = 1): PyCoverage => ({
  engine: { id: "fake", version: "1" },
  files: { indexed, skipped, skippedByReason: {}, ignored: 0 },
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

function fakeTimers() {
  const slots: { fn: () => void; cleared: boolean }[] = [];
  return {
    slots,
    set: (fn: () => void): unknown => {
      slots.push({ fn, cleared: false });
      return slots.length - 1;
    },
    clear: (h: unknown): void => {
      const slot = slots[h as number];
      if (slot !== undefined) slot.cleared = true;
    },
    /** Runs a slot's callback even if it was cleared (a stale timer). Default: the latest. */
    fire: (i = slots.length - 1): void => slots[i]?.fn(),
    pending: (): boolean => slots.length > 0 && slots[slots.length - 1]?.cleared === false,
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
    [
      "skipped files",
      request(snapshot({ "a.py": [1], "b.py": [2] })),
      outcome("partial", undefined, 1),
      ["index-partial", "files-skipped"],
    ],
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
    expect(timers.slots.map((x) => x.cleared)).toEqual([true]);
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

const two = (): Map<string, Uint8Array> => snapshot({ "a.py": [1], "b.py": [2] });
const shardsOf = (...paths: string[]): Map<string, Uint8Array> => new Map(paths.map((p) => [p, goodShard(p)]));
const cov = (indexed: number, skipped: number): PyCoverage => ({
  ...coverage(),
  files: { indexed, skipped, skippedByReason: {}, ignored: 0 },
});
const answer = async (
  status: "complete" | "partial",
  shards: Map<string, Uint8Array>,
  coverageOf: PyCoverage,
): Promise<PyAnalyzeVerdict> => {
  const { analyzer, workers } = setup();
  const p = analyzer.analyze("job-00001", request(two()));
  const w = workers[0] as FakeWorker;
  w.emit(reply(w.token, { status, shards, coverage: coverageOf }));
  return p;
};

describe("PyAnalyzer cross-checks the reply against what it sent", () => {
  it("accepts a reply that accounts for every file", async () => {
    expect(await answer("complete", shardsOf("a.py", "b.py"), cov(2, 0))).toMatchObject({ status: "complete" });
    expect(await answer("partial", shardsOf("a.py"), cov(1, 1))).toMatchObject({ status: "partial" });
  });

  it.each([
    ["a complete reply that accounts for fewer files than were sent", "complete", ["a.py"], cov(1, 0)],
    ["a reply that claims more indexed files than were sent", "complete", ["a.py", "b.py"], cov(3, 0)],
    ["a complete reply that skipped a file", "complete", ["a.py"], cov(1, 1)],
    ["more shards than indexed files", "partial", ["a.py", "b.py"], cov(1, 1)],
    ["a partial reply that over-accounts the skipped files", "partial", ["a.py"], cov(1, 2)],
    ["a partial reply that under-accounts the skipped files", "partial", ["a.py"], cov(1, 0)],
  ] as const)("refuses %s", async (_n, status, paths, coverageOf) => {
    expect(await answer(status, shardsOf(...paths), coverageOf)).toEqual(unavailable("analyzer-error"));
  });

  it("refuses a shard that names a file that was not sent", async () => {
    const evil = encodeShard({
      paths: ["a.py", "evil.py"],
      occ: Uint32Array.from([1, 0, 1]),
      targets: Uint32Array.from([1, 1, 0]),
      flags: Uint8Array.from([0]),
    });
    const shards = new Map([
      ["a.py", evil],
      ["b.py", goodShard("b.py")],
    ]);
    expect(await answer("complete", shards, cov(2, 0))).toEqual(unavailable("analyzer-error"));
  });

  it("refuses a shard that names a snapshot file that is not Python", async () => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request(snapshot({ "a.py": [1], "README.md": [2] })));
    const w = workers[0] as FakeWorker;
    const toReadme = encodeShard({
      paths: ["a.py", "README.md"],
      occ: Uint32Array.from([1, 0, 1]),
      targets: Uint32Array.from([1, 1, 0]),
      flags: Uint8Array.from([0]),
    });
    w.emit(reply(w.token, { status: "complete", shards: new Map([["a.py", toReadme]]), coverage: cov(1, 0) }));
    expect(await p).toEqual(unavailable("analyzer-error"));
  });
});

describe("PyAnalyzer empty and invalid configuration", () => {
  it.each([
    ["no files", new Map<string, Uint8Array>()],
    ["no Python file", snapshot({ "README.md": [1] })],
  ])("answers files-unavailable for %s without spawning a worker", async (_n, files) => {
    const { analyzer, workers } = setup();
    expect(await analyzer.analyze("job-00001", request(files))).toEqual(unavailable("files-unavailable"));
    expect(workers).toHaveLength(0);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    "fails closed as analyzer-error for timeoutMs %s",
    async (timeoutMs) => {
      const { workers } = setup();
      const created: FakeWorker[] = [];
      const analyzer = createPyAnalyzer({
        createWorker: () => {
          const w = new FakeWorker();
          created.push(w);
          return w;
        },
        timeoutMs,
        timers: fakeTimers(),
      });
      expect(await analyzer.analyze("job-00001", request())).toEqual(unavailable("analyzer-error"));
      expect(created).toHaveLength(0);
      expect(workers).toHaveLength(0);
    },
  );

  it("never throws when the timer cannot be set", async () => {
    const analyzer = createPyAnalyzer({
      createWorker: () => new FakeWorker(),
      timeoutMs: 1000,
      timers: {
        set: () => {
          throw new Error("no timers");
        },
        clear: () => undefined,
      },
    });
    expect(await analyzer.analyze("job-00001", request())).toEqual(unavailable("analyzer-error"));
  });

  it("still answers when clearing the timer throws", async () => {
    const workers: FakeWorker[] = [];
    const analyzer = createPyAnalyzer({
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      timeoutMs: 1000,
      timers: {
        set: () => 1,
        clear: () => {
          throw new Error("clear");
        },
      },
    });
    const p = analyzer.analyze("job-00001", request());
    workers[0]?.emit(reply(workers[0].token));
    expect((await p).status).toBe("complete");
  });
});

describe("PyAnalyzer timers and cancel races", () => {
  it("a second cancel of the same job is false", async () => {
    const { analyzer } = setup();
    const p = analyzer.analyze("job-00001", request());
    expect(analyzer.cancel("job-00001")).toBe(true);
    expect(analyzer.cancel("job-00001")).toBe(false);
    await p;
  });

  it("a reply that arrives after the deadline is ignored", async () => {
    const { analyzer, workers, timers } = setup();
    const p = analyzer.analyze("job-00001", request());
    const w = workers[0] as FakeWorker;
    const token = w.token;
    timers.fire();
    w.emit(reply(token));
    expect(await p).toEqual(unavailable("analyzer-error"));
  });

  it("a user cancel that wins is cancelled, and the stale timer cannot cancel a later job with the same id", async () => {
    const { analyzer, workers, timers } = setup();
    const first = analyzer.analyze("job-00001", request());
    analyzer.cancel("job-00001");
    expect(await first).toEqual({ status: "cancelled" });
    const second = analyzer.analyze("job-00001", request());
    timers.fire(0); // the first job's timer, fired late
    expect(workers[1]?.terminated).toBe(false);
    workers[1]?.emit(reply(workers[1].token));
    expect((await second).status).toBe("complete");
  });

  it("each job gets its own timer", async () => {
    const { analyzer, workers, timers } = setup();
    const a = analyzer.analyze("job-00001", request());
    workers[0]?.emit(reply(workers[0].token));
    await a;
    const b = analyzer.analyze("job-00002", request());
    expect(timers.slots).toHaveLength(2);
    expect(timers.slots[0]?.cleared).toBe(true);
    expect(timers.slots[1]?.cleared).toBe(false);
    workers[0]?.emit(reply(workers[0].token));
    await b;
  });
});

describe("PyAnalyzer buffer ownership", () => {
  it("copies Python views that do not own their buffer, so non-Python views over it survive", async () => {
    const { analyzer, workers } = setup();
    const shared = new Uint8Array([1, 2, 3, 4]);
    const readme = shared.subarray(2);
    const p = analyzer.analyze(
      "job-00001",
      request(
        new Map([
          ["a.py", shared.subarray(0, 2)],
          ["README.md", readme],
        ]),
      ),
    );
    const post = workers[0]?.posted[0];
    expect(post?.transfer).not.toContain(shared.buffer);
    expect(post?.message.files[0]?.bytes).toEqual(new Uint8Array([1, 2]));
    expect(post?.message.files[0]?.bytes.buffer).not.toBe(shared.buffer);
    expect(readme.byteLength).toBe(2);
    workers[0]?.emit(reply(workers[0].token));
    await p;
  });

  it("copies a whole-buffer Python view when a non-Python view shares the buffer", async () => {
    const { analyzer, workers } = setup();
    const shared = new Uint8Array([1, 2]);
    void analyzer.analyze(
      "job-00001",
      request(
        new Map([
          ["a.py", shared],
          ["README.md", shared],
        ]),
      ),
    );
    expect(workers[0]?.posted[0]?.transfer).not.toContain(shared.buffer);
  });

  it("transfers a Python view that exclusively owns its buffer", () => {
    const { analyzer, workers } = setup();
    const own = new Uint8Array([9]);
    void analyzer.analyze("job-00001", request(new Map([["a.py", own]])));
    expect(workers[0]?.posted[0]?.transfer).toContain(own.buffer);
  });
});

describe("PyAnalyzer busy precedence and aborted replies", () => {
  it.each([
    ["an invalid key", snapshot({ "../x.py": [1] })],
    ["an empty snapshot", new Map<string, Uint8Array>()],
  ])("answers busy, not files-unavailable, for %s while a job is in flight", async (_n, files) => {
    const { analyzer, workers } = setup();
    const first = analyzer.analyze("job-00001", request());
    expect(await analyzer.analyze("job-00002", request(files))).toEqual(unavailable("busy"));
    workers[0]?.emit(reply(workers[0].token));
    expect((await first).status).toBe("complete");
  });

  it("accepts a new job once the previous one has settled", async () => {
    const { analyzer, workers } = setup();
    const first = analyzer.analyze("job-00001", request());
    workers[0]?.emit(reply(workers[0].token));
    await first;
    expect(await analyzer.analyze("job-00002", request(snapshot({ "../x.py": [1] })))).toEqual(
      unavailable("files-unavailable"),
    );
  });

  it("answers analyzer-error for an aborted partial reply that does not account for every file", async () => {
    const aborted: PyCoverage = {
      ...cov(1, 0),
      limits: { filesDropped: 0, totalStepsExhausted: false, aborted: true },
    };
    expect(await answer("partial", shardsOf("a.py"), aborted)).toEqual(unavailable("analyzer-error"));
  });
});

describe("PyAnalyzer in-flight flag edges", () => {
  it("a timer that throws does not leave the analyzer busy", async () => {
    const workers: FakeWorker[] = [];
    let throwing = true;
    const analyzer = createPyAnalyzer({
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      timeoutMs: 1000,
      timers: {
        set: () => {
          if (throwing) throw new Error("no timers");
          return 1;
        },
        clear: () => undefined,
      },
    });
    expect(await analyzer.analyze("job-00001", request())).toEqual(unavailable("analyzer-error"));
    throwing = false;
    const p = analyzer.analyze("job-00002", request());
    workers[0]?.emit(reply(workers[0].token));
    expect((await p).status).toBe("complete");
  });

  it("analyze right after a synchronous cancel is busy until the first job's continuation has run", async () => {
    const { analyzer, workers } = setup();
    const first = analyzer.analyze("job-00001", request());
    expect(analyzer.cancel("job-00001")).toBe(true);
    expect(await analyzer.analyze("job-00002", request())).toEqual(unavailable("busy"));
    expect(await first).toEqual({ status: "cancelled" });
    const next = analyzer.analyze("job-00003", request());
    workers[1]?.emit(reply(workers[1].token));
    expect((await next).status).toBe("complete");
  });
});

describe("PyAnalyzer derives CBXR from the validated CBXS (additive, nothing stored)", () => {
  // a.py declares a symbol at 1:4; b.py uses it at 2:0-1 and also holds an abstained occurrence.
  const declA = encodeShard({
    paths: ["a.py"],
    occ: Uint32Array.from([1, 4, 5]),
    targets: Uint32Array.from([0, 1, 4]),
    flags: Uint8Array.from([0]),
  });
  const useB = encodeShard({
    paths: ["b.py", "a.py"],
    occ: Uint32Array.from([2, 0, 1, 3, 0, 1]),
    targets: Uint32Array.from([1, 1, 4, 0, 0, 0]),
    flags: Uint8Array.from([0, FLAG_ABSTAIN]),
  });
  const fixtureShards = (): Map<string, Uint8Array> =>
    new Map([
      ["a.py", declA.slice()],
      ["b.py", useB.slice()],
    ]);
  const run = async (inputComplete = true, shards = fixtureShards()): Promise<PyAnalyzeVerdict> => {
    const { analyzer, workers } = setup();
    const p = analyzer.analyze("job-00001", request(two(), inputComplete));
    const w = workers[0] as FakeWorker;
    w.emit(reply(w.token, { status: "complete", shards, coverage: cov(2, 0) }));
    return p;
  };
  const complete = (v: PyAnalyzeVerdict) => {
    if (v.status !== "complete") throw new Error(v.status);
    return v;
  };

  it("adds one CBXR per declaring file that decodes to the usages of its symbols", async () => {
    const v = complete(await run());
    expect([...(v.refs ?? new Map()).keys()]).toEqual(["a.py"]);
    const d = decodeRefShard(v.refs?.get("a.py") as Uint8Array, "a.py");
    if (!d.ok) throw new Error(d.reason);
    const u = usagesOf(d.shard, 1, 4);
    expect(u?.partial).toBe(false);
    expect([...(u?.rows ?? [])]).toEqual([1, 2, 0, 1]); // path index 1 = b.py, line 2, 0-1
    expect(d.shard.paths).toEqual(["a.py", "b.py"]);
  });

  it("leaves the CBXS bytes exactly as the worker produced them", async () => {
    const sent = fixtureShards();
    const v = complete(await run(true, sent));
    expect([...v.shards.keys()]).toEqual(["a.py", "b.py"]);
    for (const [path, bytes] of v.shards)
      expect(Buffer.from(bytes).equals(Buffer.from(path === "a.py" ? declA : useB))).toBe(true);
    const { refs: _refs, ...withoutRefs } = v;
    const wire = toWirePyVerdict(v);
    const wireBare = toWirePyVerdict(withoutRefs);
    expect(wireBare).not.toHaveProperty("refs");
    expect(wire).toMatchObject({ shards: "shards" in wireBare ? wireBare.shards : [] });
  });

  it("is deterministic: the same reply gives byte-identical CBXR, equal to buildRefShards over the decoded CBXS", async () => {
    const a = complete(await run());
    const b = complete(await run());
    const hex = (m: ReadonlyMap<string, Uint8Array> | undefined) =>
      [...(m ?? new Map())].map(([k, x]) => [k, Buffer.from(x).toString("hex")]);
    expect(hex(a.refs)).toEqual(hex(b.refs));
    const defs = new Map(
      [...fixtureShards()].map(([k, x]) => {
        const d = decodeShard(x, k);
        if (!d.ok) throw new Error(d.reason);
        return [k, d.shard] as const;
      }),
    );
    expect(hex(a.refs)).toEqual(hex(buildRefShards(defs, DEFAULT_REF_CAPS).shards));
  });

  it("carries an empty refs map when no symbol is answered (an answer, not a missing producer)", async () => {
    const v = complete(await run(true, shardsOf("a.py", "b.py")));
    expect(v.refs?.size).toBe(0);
  });

  it("produces no refs for a partial verdict", async () => {
    const v = await run(false);
    expect(v.status).toBe("partial");
    expect(v).not.toHaveProperty("refs");
  });

  it("lists shards and refs separately on the wire verdict", async () => {
    const v = complete(await run());
    const wire = toWirePyVerdict(v);
    expect(wire.status === "complete" && wire.shards.map((e) => e.path)).toEqual(["a.py", "b.py"]);
    expect(wire.status === "complete" && wire.refs?.map((e) => e.path)).toEqual(["a.py"]);
  });

  it("round-trips through the wire framing and the verdict parser, shards and refs byte for byte", async () => {
    const v = complete(await run());
    const message = wrap({ type: "result", id: "req-00000001", verdict: toWirePyVerdict(v) });
    const frames = [...encodeMessage(message)].map((f) => JSON.parse(JSON.stringify(f)));
    const got: unknown[] = [];
    const assembler = createAssembler((m) => got.push(m), "result");
    for (const f of frames) assembler.accept(f);
    expect(got).toHaveLength(1);
    expect(parseOffscreenToSw(got[0]).ok).toBe(true);
    const { shards, refs } = (got[0] as { verdict: Extract<WireVerdict, { status: "complete" }> }).verdict;
    expect(shards.map((e) => [e.path, [...e.bytes]])).toEqual([...v.shards].map(([k, x]) => [k, [...x]]));
    expect((refs ?? []).map((e) => [e.path, [...e.bytes]])).toEqual(
      [...(v.refs ?? new Map())].map(([k, x]) => [k, [...x]]),
    );
  });

  it("still answers complete with the CBXS shards and no refs when deriving refs throws", async () => {
    vi.mocked(buildRefShards).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const v = complete(await run());
    expect(v).not.toHaveProperty("refs");
    expect([...v.shards.keys()]).toEqual(["a.py", "b.py"]);
  });

  describe("refCoverage tells apart every way refs can be absent or incomplete (ADR-0012 section 5a)", () => {
    const zero = {
      shardsComplete: 0,
      shardsPartial: 0,
      shardsOmittedCap: 0,
      shardsOmittedCodec: 0,
      symbols: 0,
      symbolsPartial: 0,
      abstained: 0,
    };

    it("counts a delivered, uncapped set as complete with no omission", async () => {
      const v = complete(await run());
      expect(v.refCoverage).toEqual({ ...zero, multi: 0, shardsComplete: 1, symbols: 1, abstained: 1 }); // b.py holds one abstained occurrence
    });

    it("reports an empty but delivered set as all-zero counters with refs present (a genuine empty answer)", async () => {
      const v = complete(await run(true, shardsOf("a.py", "b.py")));
      expect(v.refs?.size).toBe(0);
      expect(v.refCoverage).toEqual({ ...zero, multi: 0, abstained: 2 }); // every occurrence of both shards is abstained
    });

    it("names a derivation failure instead of swallowing it, and keeps refs absent", async () => {
      vi.mocked(buildRefShards).mockImplementationOnce(() => {
        throw new Error("boom");
      });
      const v = complete(await run());
      expect(v).not.toHaveProperty("refs");
      expect(v.refCoverage).toEqual({ ...zero, multi: 0, omitted: "derivation-failed" });
    });

    it("counts a shard the codec refused as a derivation failure, not as a clean absence", async () => {
      vi.mocked(buildRefShards).mockImplementationOnce(() => ({
        shards: new Map(),
        partialSymbols: 1,
        coverage: { ...zero, shardsOmittedCodec: 1 },
      }));
      const v = complete(await run());
      expect(v.refs?.size).toBe(0);
      expect(v.refCoverage).toEqual({ ...zero, multi: 0, shardsOmittedCodec: 1 });
    });

    it("names an over-budget set with zero counters", async () => {
      const defs = new Map(
        [...fixtureShards()].map(([k, x]) => {
          const d = decodeShard(x, k);
          if (!d.ok) throw new Error(d.reason);
          return [k, d.shard] as const;
        }),
      );
      const out = refsOf(defs, fixtureShards(), 0, 1);
      expect(out.refs).toBeUndefined();
      expect(out.coverage).toEqual({ ...zero, multi: 0, omitted: "over-budget" }); // a withheld set carries zero counters
    });

    it("counts abstentions on a complete verdict, and a consumer then cannot read a rowless symbol as no usages", async () => {
      const v = complete(await run());
      expect(v.refCoverage?.abstained).toBeGreaterThan(0);
      const d = decodeRefShard(v.refs?.get("a.py") as Uint8Array, "a.py");
      if (!d.ok) throw new Error(d.reason);
      expect(usagesState(v.refCoverage, { shard: true, symbol: { rowCount: 0, partial: false } })).toBe("unknown");
      expect(usagesState(v.refCoverage, { shard: true, symbol: { rowCount: 1, partial: false } })).toBe("partial");
    });

    it("carries the analyzer's multi-declaration count, and a consumer then cannot read a rowless symbol as no usages", async () => {
      const { analyzer, workers } = setup();
      const p = analyzer.analyze("job-00001", request(two(), true));
      const w = workers[0] as FakeWorker;
      const c = cov(2, 0);
      w.emit(
        reply(w.token, {
          status: "complete",
          shards: fixtureShards(),
          coverage: { ...c, occurrences: { ...c.occurrences, multiDeclaration: 3 } },
        }),
      );
      const v = complete(await p);
      expect(v.refCoverage?.multi).toBe(3);
      expect(usagesState(v.refCoverage, { shard: true, symbol: { rowCount: 0, partial: false } })).toBe("unknown");
      expect(parseOffscreenToSw(wrap({ type: "result", id: "req-00000001", verdict: toWirePyVerdict(v) })).ok).toBe(
        true,
      );
    });

    it("withholds the set with zero counters when the multi count is over the wire cap", () => {
      const defs = new Map(
        [...fixtureShards()].map(([k, x]) => {
          const d = decodeShard(x, k);
          if (!d.ok) throw new Error(d.reason);
          return [k, d.shard] as const;
        }),
      );
      const out = refsOf(defs, fixtureShards(), LIMITS.maxCount + 1);
      expect(out.refs).toBeUndefined();
      expect(out.coverage).toEqual({ ...zero, multi: 0, omitted: "over-budget" });
    });

    it("keeps a verdict parseable when the derivation yields counters over the wire caps (withheld, zero counters)", async () => {
      for (const cov of [
        { ...zero, shardsOmittedCap: LIMITS.maxFiles + 1 },
        { ...zero, symbols: LIMITS.maxCount + 1 },
        { ...zero, abstained: LIMITS.maxCount + 1 },
      ]) {
        vi.mocked(buildRefShards).mockImplementationOnce(() => ({
          shards: new Map(),
          partialSymbols: 0,
          coverage: cov,
        }));
        const v = complete(await run());
        expect(v.refCoverage).toEqual({ ...zero, multi: 0, omitted: "over-budget" });
        expect(v).not.toHaveProperty("refs");
        const wire = toWirePyVerdict(v);
        const parsed = parseOffscreenToSw(wrap({ type: "result", id: "req-00000001", verdict: wire }));
        expect(parsed.ok).toBe(true);
      }
    });

    it("carries no refCoverage on a partial verdict (the status already says the analysis is incomplete)", async () => {
      const v = await run(false);
      expect(v.status).toBe("partial");
      expect(v).not.toHaveProperty("refCoverage");
      expect(toWirePyVerdict(v as Exclude<PyAnalyzeVerdict, { status: "cancelled" }>)).not.toHaveProperty(
        "refCoverage",
      );
    });

    it("is part of the wire verdict and survives framing and the verdict parser", async () => {
      const v = complete(await run());
      const wire = toWirePyVerdict(v);
      expect(wire.status === "complete" && wire.refCoverage).toEqual(v.refCoverage);
      const message = wrap({ type: "result", id: "req-00000001", verdict: wire });
      const frames = [...encodeMessage(message)].map((f) => JSON.parse(JSON.stringify(f)));
      const got: unknown[] = [];
      const assembler = createAssembler((m) => got.push(m), "result");
      for (const f of frames) assembler.accept(f);
      const parsed = parseOffscreenToSw(got[0]);
      expect(parsed.ok && parsed.value.type === "result" && "refCoverage" in parsed.value.verdict).toBe(true);
      expect(
        parsed.ok &&
          parsed.value.type === "result" &&
          "refCoverage" in parsed.value.verdict &&
          parsed.value.verdict.refCoverage,
      ).toEqual(v.refCoverage);
    });

    it("round-trips an omitted verdict (no refs, coverage names why)", async () => {
      vi.mocked(buildRefShards).mockImplementationOnce(() => {
        throw new Error("boom");
      });
      const v = complete(await run());
      const message = wrap({ type: "result", id: "req-00000001", verdict: toWirePyVerdict(v) });
      const frames = [...encodeMessage(message)].map((f) => JSON.parse(JSON.stringify(f)));
      const got: unknown[] = [];
      const assembler = createAssembler((m) => got.push(m), "result");
      for (const f of frames) assembler.accept(f);
      const parsed = parseOffscreenToSw(got[0]);
      expect(parsed.ok).toBe(true);
      expect(parsed.ok && parsed.value.type === "result" && parsed.value.verdict).toMatchObject({
        refCoverage: { omitted: "derivation-failed" },
      });
    });
  });

  describe("refs over the total byte budget are omitted, never truncated", () => {
    const defs = new Map(
      [...fixtureShards()].map(([k, x]) => {
        const d = decodeShard(x, k);
        if (!d.ok) throw new Error(d.reason);
        return [k, d.shard] as const;
      }),
    );
    const shards = fixtureShards();
    const used = [...shards.values()].reduce((n, b) => n + b.byteLength, 0);
    const refBytes = [...buildRefShards(defs, DEFAULT_REF_CAPS).shards.values()].reduce((n, b) => n + b.byteLength, 0);

    it("keeps refs at exactly the budget and omits them one byte under", () => {
      expect(refBytes).toBeGreaterThan(0);
      expect(refsOf(defs, shards, 0, used + refBytes).refs?.size).toBe(1);
      expect(refsOf(defs, shards, 0, used + refBytes - 1).refs).toBeUndefined();
    });
  });
});
