import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../../analyzer/protocol";
import type { PyCoverage, PyIndexOutcome } from "./port";
import {
  createPyWorkerRunner,
  type PyWorkerReply,
  type PyWorkerRequest,
  parsePyWorkerReply,
  type WorkerLike,
} from "./workerRunner";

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
  /** Deliver to the handler as it is right now; a terminated worker has had its handlers cleared. */
  emit(data: unknown): void {
    this.onmessage?.({ data });
  }
  get token(): number {
    return this.posted[this.posted.length - 1]?.message.token ?? -1;
  }
}

const coverage = (): PyCoverage => ({
  engine: { id: "fake", version: "1" },
  files: { indexed: 1, skipped: 0, skippedByReason: {}, ignored: 0 },
  occurrences: {
    total: 1,
    answered: 1,
    constructorToClass: 0,
    external: 0,
    abstained: 0,
    abstainedByReason: {},
    multiDeclaration: 0,
  },
  limits: { filesDropped: 0, totalStepsExhausted: false, aborted: false },
  cancelled: false,
});
const outcome = (): Exclude<PyIndexOutcome, { status: "cancelled" }> => ({
  status: "complete",
  shards: new Map([["a.py", new Uint8Array([1])]]),
  coverage: coverage(),
});
const reply = (token: number): PyWorkerReply => ({ type: "outcome", token, outcome: outcome() });
const ok = (w: FakeWorker | undefined): void => w?.emit(reply(w.token));
const files = (): Map<string, Uint8Array> => new Map([["a.py", new Uint8Array([1, 2, 3])]]);

function setup() {
  const workers: FakeWorker[] = [];
  const runner = createPyWorkerRunner({
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
  });
  return { runner, workers };
}

const unavailable = { status: "unavailable", reason: "analyzer-error" };

afterEach(() => vi.useRealTimers());

describe("PyWorkerRunner", () => {
  it("spawns lazily and resolves the worker's outcome", async () => {
    const { runner, workers } = setup();
    expect(workers).toHaveLength(0);
    const p = runner.run({ id: "j1", files: files() });
    expect(workers).toHaveLength(1);
    ok(workers[0]);
    expect((await p).status).toBe("complete");
    expect(workers[0]?.terminated).toBe(false);
  });

  it("reuses the worker for the next job", async () => {
    const { runner, workers } = setup();
    const a = runner.run({ id: "j1", files: files() });
    ok(workers[0]);
    await a;
    const b = runner.run({ id: "j2", files: files() });
    ok(workers[0]);
    await b;
    expect(workers).toHaveLength(1);
  });

  it("sends the files and transfers each distinct buffer once", () => {
    const { runner, workers } = setup();
    const shared = new Uint8Array([1, 2, 3, 4]);
    const f = new Map([
      ["a.py", shared.subarray(0, 2)],
      ["b.py", shared.subarray(2)],
      ["c.py", new Uint8Array(1)],
    ]);
    void runner.run({ id: "j1", files: f });
    const post = workers[0]?.posted[0];
    expect(post?.message.files.map((e) => e.path)).toEqual(["a.py", "b.py", "c.py"]);
    expect(post?.transfer).toHaveLength(2);
    expect(new Set(post?.transfer).size).toBe(2);
  });

  it("refuses a second job while one is in flight with busy, without spawning", async () => {
    const { runner, workers } = setup();
    void runner.run({ id: "j1", files: files() });
    expect(await runner.run({ id: "j2", files: files() })).toEqual({ status: "unavailable", reason: "busy" });
    expect(workers).toHaveLength(1);
    expect(workers[0]?.posted).toHaveLength(1);
  });

  describe("cancel", () => {
    it("terminates and settles as cancelled without advancing any timer", async () => {
      vi.useFakeTimers();
      const { runner, workers } = setup();
      const p = runner.run({ id: "j1", files: files() });
      expect(runner.cancel("j1")).toBe(true);
      expect(workers[0]?.terminated).toBe(true);
      expect(await p).toEqual({ status: "cancelled" });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("publishes no result even if the terminated worker emits one later", async () => {
      const { runner, workers } = setup();
      const w0Result = runner.run({ id: "j1", files: files() });
      const w0 = workers[0] as FakeWorker;
      const handler = w0.onmessage;
      const token = w0.token;
      runner.cancel("j1");
      expect(await w0Result).toEqual({ status: "cancelled" });
      handler?.({ data: reply(token) }); // a handler captured before the terminate still fires
      const next = runner.run({ id: "j2", files: files() });
      handler?.({ data: reply(token) }); // and again while the next job is in flight
      let settled = false;
      void next.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      ok(workers[1]);
      expect((await next).status).toBe("complete");
    });

    it("returns false for an unknown or already settled job", async () => {
      const { runner, workers } = setup();
      expect(runner.cancel("none")).toBe(false);
      const p = runner.run({ id: "j1", files: files() });
      expect(runner.cancel("other")).toBe(false);
      ok(workers[0]);
      await p;
      expect(runner.cancel("j1")).toBe(false);
      expect(workers[0]?.terminated).toBe(false);
    });

    it("respawns a fresh worker for the next job", async () => {
      const { runner, workers } = setup();
      void runner.run({ id: "j1", files: files() });
      runner.cancel("j1");
      const p = runner.run({ id: "j2", files: files() });
      expect(workers).toHaveLength(2);
      ok(workers[1]);
      expect((await p).status).toBe("complete");
    });

    it("an aborted signal cancels the same way", async () => {
      const { runner, workers } = setup();
      const ctl = new AbortController();
      const p = runner.run({ id: "j1", files: files() }, ctl.signal);
      ctl.abort();
      expect(await p).toEqual({ status: "cancelled" });
      expect(workers[0]?.terminated).toBe(true);
    });

    it("a signal already aborted never spawns a worker", async () => {
      const { runner, workers } = setup();
      const ctl = new AbortController();
      ctl.abort();
      expect(await runner.run({ id: "j1", files: files() }, ctl.signal)).toEqual({ status: "cancelled" });
      expect(workers).toHaveLength(0);
    });

    it("a signal aborted after the job finished does nothing", async () => {
      const { runner, workers } = setup();
      const ctl = new AbortController();
      const p = runner.run({ id: "j1", files: files() }, ctl.signal);
      ok(workers[0]);
      await p;
      ctl.abort();
      expect(workers[0]?.terminated).toBe(false);
    });
  });

  describe("failure maps to unavailable", () => {
    it.each([
      ["onerror", (w: FakeWorker) => w.onerror?.(new Error("boom"))],
      ["onmessageerror", (w: FakeWorker) => w.onmessageerror?.({})],
      ["a malformed reply", (w: FakeWorker) => w.emit({ type: "outcome" })],
      ["a reply for another token", (w: FakeWorker) => w.emit(reply(w.token + 1))],
      [
        "a cancelled outcome",
        (w: FakeWorker) => w.emit({ type: "outcome", token: w.token, outcome: { status: "cancelled" } }),
      ],
      [
        "a non-Uint8Array shard",
        (w: FakeWorker) =>
          w.emit({ type: "outcome", token: w.token, outcome: { ...outcome(), shards: new Map([["a.py", "x"]]) } }),
      ],
    ])("%s", async (_name, trigger) => {
      const { runner, workers } = setup();
      const p = runner.run({ id: "j1", files: files() });
      trigger(workers[0] as FakeWorker);
      expect(await p).toEqual(unavailable);
      expect(workers[0]?.terminated).toBe(true);
    });

    it("a postMessage that throws", async () => {
      const w = new FakeWorker();
      w.throwOnPost = true;
      const runner = createPyWorkerRunner({ createWorker: () => w });
      expect(await runner.run({ id: "j1", files: files() })).toEqual(unavailable);
      expect(w.terminated).toBe(true);
    });

    it("a factory that throws, then recovers on the next job", async () => {
      let fail = true;
      const made: FakeWorker[] = [];
      const runner = createPyWorkerRunner({
        createWorker: () => {
          if (fail) throw new Error("no worker");
          const w = new FakeWorker();
          made.push(w);
          return w;
        },
      });
      expect(await runner.run({ id: "j1", files: files() })).toEqual(unavailable);
      fail = false;
      const p = runner.run({ id: "j2", files: files() });
      ok(made[0]);
      expect((await p).status).toBe("complete");
    });

    it("recovers with a fresh worker after an error", async () => {
      const { runner, workers } = setup();
      const a = runner.run({ id: "j1", files: files() });
      workers[0]?.onerror?.(new Error("boom"));
      await a;
      const b = runner.run({ id: "j2", files: files() });
      expect(workers).toHaveLength(2);
      ok(workers[1]);
      expect((await b).status).toBe("complete");
    });

    it("ignores a stray message when no job is in flight", async () => {
      const { runner, workers } = setup();
      const a = runner.run({ id: "j1", files: files() });
      ok(workers[0]);
      await a;
      workers[0]?.emit({ garbage: true });
      expect(workers[0]?.terminated).toBe(false);
    });

    it.each(["onerror", "onmessageerror"] as const)(
      "%s while idle drops the worker and the next job respawns",
      async (h) => {
        const { runner, workers } = setup();
        const a = runner.run({ id: "j1", files: files() });
        ok(workers[0]);
        await a;
        workers[0]?.[h]?.(new Error("idle"));
        expect(workers[0]?.terminated).toBe(true);
        const b = runner.run({ id: "j2", files: files() });
        expect(workers).toHaveLength(2);
        ok(workers[1]);
        expect((await b).status).toBe("complete");
      },
    );

    it("refuses a SharedArrayBuffer-backed input without spawning", async () => {
      const { runner, workers } = setup();
      const sab = new Uint8Array(new SharedArrayBuffer(4));
      expect(await runner.run({ id: "j1", files: new Map([["a.py", sab]]) })).toEqual(unavailable);
      expect(workers).toHaveLength(0);
      // and the runner is not stuck busy
      const p = runner.run({ id: "j2", files: files() });
      ok(workers[0]);
      expect((await p).status).toBe("complete");
    });

    it("a throwing getter in the reply settles unavailable instead of hanging", async () => {
      const { runner, workers } = setup();
      const p = runner.run({ id: "j1", files: files() });
      const evil = { type: "outcome", token: workers[0]?.token };
      Object.defineProperty(evil, "outcome", {
        enumerable: true,
        get() {
          throw new Error("getter");
        },
      });
      workers[0]?.emit(evil);
      expect(await p).toEqual(unavailable);
      expect(workers[0]?.terminated).toBe(true);
    });
  });

  describe("dispose", () => {
    it("settles the in-flight job as cancelled and terminates the worker", async () => {
      const { runner, workers } = setup();
      const p = runner.run({ id: "j1", files: files() });
      runner.dispose();
      expect(await p).toEqual({ status: "cancelled" });
      expect(workers[0]?.terminated).toBe(true);
    });

    it("terminates an idle worker and refuses later jobs", async () => {
      const { runner, workers } = setup();
      const a = runner.run({ id: "j1", files: files() });
      ok(workers[0]);
      await a;
      runner.dispose();
      expect(workers[0]?.terminated).toBe(true);
      expect(await runner.run({ id: "j2", files: files() })).toEqual({
        status: "unavailable",
        reason: "analyzer-error",
      });
      expect(workers).toHaveLength(1);
    });

    it("is safe before any job and when repeated", () => {
      const { runner } = setup();
      runner.dispose();
      runner.dispose();
    });
  });

  it("uses no timers while idle or running", async () => {
    vi.useFakeTimers();
    const { runner, workers } = setup();
    const p = runner.run({ id: "j1", files: files() });
    expect(vi.getTimerCount()).toBe(0);
    ok(workers[0]);
    await p;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("parsePyWorkerReply", () => {
  const withOutcome = (patch: Record<string, unknown>) => ({ ...reply(1), outcome: { ...outcome(), ...patch } });
  it("accepts complete and partial outcomes", () => {
    expect(parsePyWorkerReply(reply(1))).not.toBeNull();
    expect(parsePyWorkerReply(withOutcome({ status: "partial" }))).not.toBeNull();
  });
  it("rejects non-objects, arrays and wrong shapes", () => {
    const bad = [
      null,
      1,
      "x",
      [],
      {},
      { type: "outcome", token: "1", outcome: outcome() },
      { type: "outcome", token: 1, outcome: null },
      { type: "outcome", token: -1, outcome: outcome() },
      { type: "outcome", token: 1.5, outcome: outcome() },
      { ...reply(1), extra: 1 },
      { ...reply(1), outcome: [] },
      withOutcome({ extra: 1 }),
      withOutcome({ status: "cancelled" }),
      withOutcome({ shards: [] }),
      withOutcome({ shards: new Map([["a.py", "x"]]) }),
      withOutcome({ shards: new Map([[1, new Uint8Array(1)]]) }),
      withOutcome({ shards: new Map([["../a.py", new Uint8Array(1)]]) }),
      withOutcome({ shards: new Map([["a.py", new Uint8Array(new SharedArrayBuffer(1))]]) }),
      Object.create({ type: "outcome" }),
    ];
    for (const x of bad) expect(parsePyWorkerReply(x)).toBeNull();
  });
  it("caps the shard count and the total shard bytes", () => {
    const many = new Map<string, Uint8Array>();
    for (let i = 0; i <= LIMITS.maxFiles; i++) many.set(`f${i}.py`, new Uint8Array(0));
    expect(parsePyWorkerReply(withOutcome({ shards: many }))).toBeNull();
    const big = { byteLength: LIMITS.maxTotalBytes + 1 };
    const huge = Object.assign(new Uint8Array(1), {});
    Object.defineProperty(huge, "byteLength", { value: big.byteLength });
    expect(parsePyWorkerReply(withOutcome({ shards: new Map([["a.py", huge]]) }))).toBeNull();
  });
  it("validates the coverage shape", () => {
    const cov = coverage();
    const bad: unknown[] = [
      null,
      [],
      {},
      { ...cov, extra: 1 },
      { ...cov, cancelled: "no" },
      { ...cov, engine: { id: "x" } },
      { ...cov, engine: { id: 1, version: "1" } },
      { ...cov, files: { ...cov.files, indexed: -1 } },
      { ...cov, files: { ...cov.files, skippedByReason: { "too-large": "1" } } },
      { ...cov, occurrences: { ...cov.occurrences, total: 1.5 } },
      { ...cov, limits: { ...cov.limits, aborted: 0 } },
    ];
    for (const c of bad) expect(parsePyWorkerReply(withOutcome({ coverage: c }))).toBeNull();
  });
});
