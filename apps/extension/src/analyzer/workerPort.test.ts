import { describe, expect, it } from "vitest";
import { key, RUNTIME_ID } from "../../tests/support/analyzerPort";
import { type FakeWorker, fakeKeepAlive, fakeWorker } from "../../tests/support/fakeWorker";
import { CHANNEL, type MessageSender, wrap } from "./protocol";
import { createWorkerLifecycle, type WorkerLifecycle } from "./workerLifecycle";
import { ANALYZER_WORKER_PATH, createWorkerPort } from "./workerPort";
import { createWorkerScopePort, PARENT_SENDER } from "./workerScopePort";

const WORKER_URL = `moz-extension://uuid/${ANALYZER_WORKER_PATH}`;
const analyzeMsg = (id = "job-0001") =>
  wrap({
    type: "analyze",
    id,
    key: key(),
    language: "typescript",
    files: { kind: "bytes", entries: [{ path: "src/a.ts", bytes: Uint8Array.of(1, 2) }] },
    inputComplete: true,
  });
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const workers: FakeWorker[] = [];
  const lifecycle = createWorkerLifecycle({
    spawn: () => {
      const w = fakeWorker();
      workers.push(w);
      return w;
    },
    keepAlive: fakeKeepAlive().keepAlive,
  });
  const port = createWorkerPort({ lifecycle, runtimeId: RUNTIME_ID, workerUrl: WORKER_URL });
  return { lifecycle, port, workers };
}

describe("createWorkerPort (event-page side)", () => {
  it("takes a lease, spawns the Worker and posts the validated copy of an analyze", async () => {
    const { lifecycle, port, workers } = setup();
    const msg = analyzeMsg();
    await port.send(msg);
    expect(workers).toHaveLength(1);
    expect(lifecycle.active).toBe(1);
    expect(workers[0]?.posted).toEqual([msg]);
  });

  it("refuses an invalid message without spawning anything", async () => {
    const { port, workers } = setup();
    await expect(port.send({ channel: CHANNEL, v: 1, type: "analyze", id: "x" })).rejects.toThrow(/invalid/);
    await expect(port.send({ type: "cancel", id: "x" })).rejects.toThrow(/invalid/);
    expect(workers).toHaveLength(0);
  });

  it("refuses a message with a field the protocol does not define", async () => {
    const { port, workers } = setup();
    await expect(port.send({ ...analyzeMsg(), extra: "smuggled" })).rejects.toThrow(/invalid/);
    expect(workers).toHaveLength(0);
  });

  it("releases the lease on a terminal reply and terminates the Worker", async () => {
    const { lifecycle, port, workers } = setup();
    const seen: [unknown, MessageSender][] = [];
    port.subscribe((m, s) => seen.push([m, s]));
    await port.send(analyzeMsg());
    workers[0]?.emit(wrap({ type: "progress", id: "job-0001", phase: "queued" }));
    expect(lifecycle.active).toBe(1);
    workers[0]?.emit(wrap({ type: "error", id: "job-0001", code: "internal" }));
    expect(lifecycle.active).toBe(0);
    expect(workers[0]?.terminated).toBe(true);
    expect(seen.map(([, s]) => s)).toEqual([
      { id: RUNTIME_ID, url: WORKER_URL },
      { id: RUNTIME_ID, url: WORKER_URL },
    ]);
  });

  it("drops non-protocol traffic from the Worker", async () => {
    const { port, workers } = setup();
    const seen: unknown[] = [];
    port.subscribe((m) => seen.push(m));
    await port.send(analyzeMsg());
    workers[0]?.emit({ hello: 1 });
    workers[0]?.emit(null);
    workers[0]?.emit("x");
    expect(seen).toEqual([]);
  });

  it("a cancel takes no lease and fails while no Worker runs", async () => {
    const { lifecycle, port, workers } = setup();
    await expect(port.send(wrap({ type: "cancel", id: "job-0001" }))).rejects.toThrow(/no analyzer worker/);
    await port.send(analyzeMsg());
    await port.send(wrap({ type: "cancel", id: "job-0001" }));
    expect(lifecycle.active).toBe(1);
    expect(workers[0]?.posted.at(-1)).toEqual(wrap({ type: "cancel", id: "job-0001" }));
  });

  it("a failed post releases the lease and rejects", async () => {
    const { lifecycle, workers } = setup();
    const failing: WorkerLifecycle = {
      acquire: () => lifecycle.acquire(),
      recycle: () => lifecycle.recycle(),
      subscribe: (h) => lifecycle.subscribe(h),
      post: () => {
        throw new Error("DataCloneError");
      },
      get active() {
        return lifecycle.active;
      },
      get keepingAlive() {
        return lifecycle.keepingAlive;
      },
    };
    const p = createWorkerPort({ lifecycle: failing, runtimeId: RUNTIME_ID, workerUrl: WORKER_URL });
    await expect(p.send(analyzeMsg())).rejects.toThrow(/DataCloneError/);
    expect(lifecycle.active).toBe(0);
    expect(lifecycle.keepingAlive).toBe(false);
    expect(workers[0]?.terminated).toBe(true);
  });
});

describe("createWorkerScopePort (Worker side)", () => {
  it("attributes every inbound protocol message to the owning event page and ignores other traffic", async () => {
    const w = fakeWorker();
    const port = createWorkerScopePort({ scope: w.scope });
    const seen: [unknown, MessageSender][] = [];
    const off = port.subscribe((m, s) => seen.push([m, s]));
    w.postMessage(analyzeMsg());
    w.postMessage({ not: "protocol" });
    await flush();
    expect(seen).toEqual([[analyzeMsg(), { id: PARENT_SENDER.id, url: PARENT_SENDER.url }]]);
    off();
    w.postMessage(analyzeMsg("job-0002"));
    await flush();
    expect(seen).toHaveLength(1);
  });

  it("posts only validated replies", async () => {
    const w = fakeWorker();
    const got: unknown[] = [];
    w.addEventListener("message", (e) => got.push(e.data));
    const port = createWorkerScopePort({ scope: w.scope });
    await port.send(wrap({ type: "cancel-ack", id: "job-0001" }));
    await expect(
      port.send(wrap({ type: "result", id: "job-0001", verdict: { status: "nope" } } as never)),
    ).rejects.toThrow(/invalid/);
    await flush();
    expect(got).toEqual([wrap({ type: "cancel-ack", id: "job-0001" })]);
  });

  it("the parent sender is non-empty, so the handler's sender check can pass", () => {
    expect(PARENT_SENDER.id.length).toBeGreaterThan(0);
    expect(PARENT_SENDER.url.length).toBeGreaterThan(0);
  });
});
