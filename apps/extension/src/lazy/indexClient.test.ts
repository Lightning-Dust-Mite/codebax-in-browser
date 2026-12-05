import { describe, expect, it } from "vitest";
import { createIndexClient, type IndexRequest, type IndexState, parseStatusReply } from "./indexClient";

type Call = { m: IndexRequest; resolve: (v: unknown) => void; reject: (e: unknown) => void };
function fakePort() {
  const calls: Call[] = [];
  return {
    calls,
    sendMessage(m: IndexRequest) {
      return new Promise<unknown>((resolve, reject) => calls.push({ m, resolve, reject }));
    },
    last: () => calls[calls.length - 1] as Call,
  };
}
const ARGS = { href: "https://github.com/o/r/blob/abc/a.py", observed: "abc" };
const STARTED = { status: "started", jobId: "j1" };
const run = (extra: Record<string, unknown>) => ({ state: "running", ...extra });
const IDX = (done: number, total: number) => run({ phase: "indexing", unit: "files", done, total });

async function running() {
  const port = fakePort();
  const c = createIndexClient({ port });
  const p = c.start(ARGS);
  port.last().resolve(STARTED);
  await p;
  return { port, c };
}
async function pollWith(c: ReturnType<typeof createIndexClient>, port: ReturnType<typeof fakePort>, reply: unknown) {
  const p = c.poll();
  port.last().resolve(reply);
  return p;
}

describe("start", () => {
  it("goes idle -> starting (sync) -> running and sends exactly the index request", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    expect(c.state).toEqual({ status: "idle" });
    const p = c.start(ARGS);
    expect(c.state.status).toBe("starting");
    expect(port.calls.map((x) => x.m)).toEqual([{ kind: "index", href: ARGS.href, observed: "abc" }]);
    port.last().resolve(STARTED);
    expect((await p).status).toBe("running");
  });

  it.each([
    ["busy", "busy"],
    ["stale", "stale"],
    ["identity-unverifiable", "needs-reload"],
    ["too-many-requests", "unavailable"],
    ["forbidden", "unavailable"],
    ["unavailable", "unavailable"],
  ])("refusal %s => %s", async (reply, status) => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().resolve({ status: reply });
    expect(await p).toEqual({ status });
  });

  it.each([
    ["foreign status", { status: "ok" }],
    ["prototype key", { status: "toString" }],
    ["extra key", { status: "started", jobId: "j", x: 1 }],
    ["refusal with extra key", { status: "busy", x: 1 }],
    ["empty jobId", { status: "started", jobId: "" }],
    ["jobId too long", { status: "started", jobId: "x".repeat(129) }],
    ["jobId number", { status: "started", jobId: 1 }],
    ["no jobId", { status: "started" }],
    ["array", []],
    ["null", null],
    ["string", "started"],
  ])("malformed start reply (%s) => unavailable, never running", async (_n, reply) => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().resolve(reply);
    expect((await p).status).toBe("unavailable");
  });

  it("port rejection => unavailable", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().reject(new Error("boom"));
    expect((await p).status).toBe("unavailable");
  });

  it("start while starting or running sends nothing more; start after a refusal sends again", async () => {
    const { port, c } = await running();
    await c.start(ARGS);
    expect(port.calls).toHaveLength(1);
    const p2 = fakePort();
    const c2 = createIndexClient({ port: p2 });
    const a = c2.start(ARGS);
    void c2.start(ARGS);
    expect(p2.calls).toHaveLength(1);
    p2.last().resolve({ status: "busy" });
    await a;
    const b = c2.start(ARGS);
    expect(p2.calls).toHaveLength(2);
    p2.last().resolve(STARTED);
    expect((await b).status).toBe("running");
  });
});

describe("poll and percent", () => {
  it("indexing 120 of 800 is the only real percentage (15)", async () => {
    const { port, c } = await running();
    expect(await pollWith(c, port, IDX(120, 800))).toEqual({
      status: "running",
      phase: "indexing",
      unit: "files",
      done: 120,
      total: 800,
      percent: 15,
    });
    expect(port.last().m).toEqual({ kind: "indexStatus", jobId: "j1" });
  });

  it("percent floors, and 0 of N is 0, N of N is 100", async () => {
    const { port, c } = await running();
    expect((await pollWith(c, port, IDX(1, 3))).percent).toBe(33);
    expect((await pollWith(c, port, IDX(0, 5))).percent).toBe(0);
    expect((await pollWith(c, port, IDX(5, 5))).percent).toBe(100);
  });

  it("no percent: downloading without total, extracting, python, total 0, done only", async () => {
    const { port, c } = await running();
    const dl = await pollWith(c, port, run({ phase: "downloading", unit: "bytes", done: 1200000 }));
    expect(dl).toEqual({ status: "running", phase: "downloading", unit: "bytes", done: 1200000 });
    expect("percent" in dl).toBe(false);
    expect("percent" in (await pollWith(c, port, run({ phase: "extracting", unit: "entries", done: 240 })))).toBe(
      false,
    );
    expect("percent" in (await pollWith(c, port, run({ phase: "python", unit: "none" })))).toBe(false);
    expect("percent" in (await pollWith(c, port, IDX(0, 0)))).toBe(false);
  });

  it("downloading with a known total derives a percent from real bytes only", async () => {
    const { port, c } = await running();
    expect((await pollWith(c, port, run({ phase: "downloading", unit: "bytes", done: 1, total: 4 }))).percent).toBe(25);
  });

  it.each([
    ["done > total", IDX(9, 8)],
    ["negative", IDX(-1, 8)],
    ["fraction", IDX(1.5, 8)],
    ["NaN", IDX(Number.NaN, 8)],
    ["Infinity", IDX(1, Number.POSITIVE_INFINITY)],
    ["string number", run({ phase: "indexing", unit: "files", done: "1", total: 8 })],
    ["too large", IDX(1, 2 ** 41)],
    ["unknown phase", run({ phase: "compiling", unit: "files" })],
    ["prototype phase", run({ phase: "toString", unit: "files" })],
    ["unknown unit", run({ phase: "indexing", unit: "furlongs", done: 1, total: 2 })],
    ["unit not matching phase", run({ phase: "indexing", unit: "bytes", done: 1, total: 2 })],
    ["python with counts", run({ phase: "python", unit: "none", done: 1 })],
    ["extra key", run({ phase: "indexing", unit: "files", pct: 50 })],
    ["missing unit", run({ phase: "indexing", done: 1, total: 2 })],
    ["extra key on unknown", { state: "unknown", x: 1 }],
    ["non-boolean partial", { state: "completed", partial: "yes" }],
    ["foreign state", { state: "paused" }],
    ["array", []],
    ["null", null],
  ])("malformed status reply (%s) => unavailable, never progress", async (_n, reply) => {
    const { port, c } = await running();
    const s = await pollWith(c, port, reply);
    expect(s).toEqual({ status: "unavailable" });
    expect(parseStatusReply(reply)).toBeNull();
  });

  it("port rejection on poll => unavailable", async () => {
    const { port, c } = await running();
    const p = c.poll();
    port.last().reject(new Error("x"));
    expect((await p).status).toBe("unavailable");
  });

  it("unknown (service worker restarted) => interrupted", async () => {
    const { port, c } = await running();
    expect(await pollWith(c, port, { state: "unknown" })).toEqual({ status: "interrupted" });
    expect(c.state.status).toBe("interrupted");
  });

  it("completed keeps the partial flag honestly; failed and cancelled map directly", async () => {
    for (const [reply, want] of [
      [{ state: "completed" }, { status: "completed", partial: false }],
      [
        { state: "completed", partial: true },
        { status: "completed", partial: true },
      ],
      [{ state: "failed" }, { status: "failed" }],
      [{ state: "cancelled" }, { status: "cancelled" }],
    ] as [unknown, IndexState][]) {
      const { port, c } = await running();
      expect(await pollWith(c, port, reply)).toEqual(want);
    }
  });

  it("a concurrent poll shares the one request; poll when not running sends nothing", async () => {
    const { port, c } = await running();
    const a = c.poll();
    const b = c.poll();
    expect(port.calls).toHaveLength(2);
    port.last().resolve(IDX(1, 2));
    expect(await a).toBe(await b);
    const idle = createIndexClient({ port: fakePort() });
    expect(await idle.poll()).toEqual({ status: "idle" });
  });
});

describe("cancel", () => {
  it("shows cancelling synchronously, sends indexCancel once, acked => cancelled", async () => {
    const { port, c } = await running();
    const p = c.cancel();
    expect(c.state.status).toBe("cancelling");
    const again = c.cancel();
    expect(port.calls.filter((x) => x.m.kind === "indexCancel")).toHaveLength(1);
    expect(port.last().m).toEqual({ kind: "indexCancel", jobId: "j1" });
    port.last().resolve({ status: "acked" });
    expect((await p).status).toBe("cancelled");
    expect((await again).status).toBe("cancelling"); // an idempotent repeat returns the state at call time
    expect(c.state.status).toBe("cancelled");
    await c.cancel();
    expect(port.calls.filter((x) => x.m.kind === "indexCancel")).toHaveLength(1);
  });

  it("not-running => interrupted (outcome unknown), never cancelled", async () => {
    const { port, c } = await running();
    const p = c.cancel();
    port.last().resolve({ status: "not-running" });
    expect((await p).status).toBe("interrupted");
  });

  it.each([{ status: "ack-timeout" }, { status: "weird" }, null])(
    "unconfirmed cancel %j stays cancelling, flagged",
    async (reply) => {
      const { port, c } = await running();
      const p = c.cancel();
      port.last().resolve(reply);
      expect(await p).toEqual({ status: "cancelling", cancelUnconfirmed: true });
    },
  );

  it("a rejected cancel is unconfirmed; a later poll can still finish it, a running poll never reverts it", async () => {
    const { port, c } = await running();
    const p = c.cancel();
    port.last().reject(new Error("x"));
    await p;
    expect(c.state.cancelUnconfirmed).toBe(true);
    expect((await pollWith(c, port, IDX(5, 10))).status).toBe("cancelling");
    expect(c.state.cancelUnconfirmed).toBe(true);
    expect((await pollWith(c, port, { state: "cancelled" })).status).toBe("cancelled");
  });

  it("cancel with no job at all sends nothing", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    await c.cancel();
    expect(port.calls).toHaveLength(0);
    expect(c.state).toEqual({ status: "idle" });
  });
});

describe("late replies and destroy", () => {
  it("reply after destroy is dropped (start, poll, cancel)", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const s = c.start(ARGS);
    c.destroy();
    port.last().resolve(STARTED);
    await s;
    expect(c.state).toEqual({ status: "idle" });
    const r = await running();
    const p = r.c.poll();
    const k = r.c.cancel();
    r.c.destroy();
    r.port.calls[1]?.resolve(IDX(1, 2));
    r.port.calls[2]?.resolve({ status: "acked" });
    await Promise.all([p, k]);
    expect(r.c.state).toEqual({ status: "idle" });
  });

  it("a poll reply for an older job is dropped after a newer job started", async () => {
    const { port, c } = await running();
    const old = c.poll();
    const oldCall = port.last();
    c.destroy();
    const next = c.start(ARGS);
    port.last().resolve({ status: "started", jobId: "j2" });
    await next;
    oldCall.resolve(IDX(7, 8));
    await old;
    expect(c.state).toEqual({ status: "running" });
  });

  it("poll and cancel after destroy send nothing (beyond destroy's own best-effort cancel)", async () => {
    const { port, c } = await running();
    c.destroy();
    await c.poll();
    await c.cancel();
    expect(port.calls.map((x) => x.m.kind)).toEqual(["index", "indexCancel"]);
  });
});

const kinds = (port: ReturnType<typeof fakePort>, kind: string) => port.calls.filter((x) => x.m.kind === kind);

describe("cancel while starting", () => {
  it("shows cancelling synchronously, then sends exactly one indexCancel with the arriving jobId", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    void c.cancel();
    expect(c.state.status).toBe("cancelling");
    void c.cancel();
    expect(kinds(port, "indexCancel")).toHaveLength(0);
    port.last().resolve(STARTED);
    await new Promise((r) => setTimeout(r, 0));
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: "j1" }]);
    expect(c.state.status).toBe("cancelling");
    port.last().resolve({ status: "acked" });
    expect((await p).status).toBe("cancelled");
    expect(kinds(port, "indexCancel")).toHaveLength(1);
  });

  it("a refusal or failure of the start ends there: no indexCancel", async () => {
    for (const reply of [{ status: "busy" }, { status: "bogus" }]) {
      const port = fakePort();
      const c = createIndexClient({ port });
      const p = c.start(ARGS);
      void c.cancel();
      port.last().resolve(reply);
      expect((await p).status).toBe(reply.status === "busy" ? "busy" : "unavailable");
      expect(kinds(port, "indexCancel")).toHaveLength(0);
    }
  });
});

describe("destroy sends a best-effort cancel", () => {
  it("destroy with a known jobId sends one indexCancel and ends idle", async () => {
    const { port, c } = await running();
    c.destroy();
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: "j1" }]);
    expect(c.state).toEqual({ status: "idle" });
    c.destroy();
    expect(kinds(port, "indexCancel")).toHaveLength(1);
  });

  it("destroy on a fresh client sends nothing", () => {
    const port = fakePort();
    createIndexClient({ port }).destroy();
    expect(port.calls).toHaveLength(0);
  });

  it("a late jobId after destroy gets a best-effort cancel and is still dropped from state", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    c.destroy();
    expect(kinds(port, "indexCancel")).toHaveLength(0);
    port.last().resolve(STARTED);
    await p;
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: "j1" }]);
    expect(c.state).toEqual({ status: "idle" });
  });

  it("a late refusal after destroy sends nothing", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    c.destroy();
    port.last().resolve({ status: "busy" });
    await p;
    expect(kinds(port, "indexCancel")).toHaveLength(0);
  });

  it("A abandoned, B started: A's late jobId is cancelled by id and B is untouched", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const a = c.start(ARGS);
    const aCall = port.last();
    c.destroy();
    const b = c.start(ARGS);
    const bCall = port.last();
    aCall.resolve(STARTED);
    await a;
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: "j1" }]);
    expect(c.state.status).toBe("starting");
    bCall.resolve({ status: "started", jobId: "j2" });
    expect((await b).status).toBe("running");
  });

  it("pending cancel of A, destroy, start B, then A's ack neither cancels nor alters B", async () => {
    const { port, c } = await running();
    const cancelA = c.cancel();
    const ackA = port.last();
    c.destroy();
    const b = c.start(ARGS);
    port.last().resolve({ status: "started", jobId: "j2" });
    await b;
    const before = port.calls.length;
    ackA.resolve({ status: "acked" });
    await cancelA;
    expect(c.state).toEqual({ status: "running" });
    expect(port.calls).toHaveLength(before);
    expect(kinds(port, "indexCancel").some((x) => (x.m as { jobId: string }).jobId === "j2")).toBe(false);
  });
});

describe("unconfirmed cancel is retryable", () => {
  it("each cancel() re-sends once while cancelling+unconfirmed; none while a request is in flight", async () => {
    const { port, c } = await running();
    const first = c.cancel();
    port.last().resolve({ status: "ack-timeout" });
    await first;
    expect(c.state).toEqual({ status: "cancelling", cancelUnconfirmed: true });
    const second = c.cancel();
    expect(kinds(port, "indexCancel")).toHaveLength(2);
    expect(c.state).toEqual({ status: "cancelling" });
    void c.cancel();
    expect(kinds(port, "indexCancel")).toHaveLength(2);
    port.last().resolve(null);
    await second;
    expect(c.state.cancelUnconfirmed).toBe(true);
    const third = c.cancel();
    expect(kinds(port, "indexCancel")).toHaveLength(3);
    port.last().resolve({ status: "acked" });
    expect((await third).status).toBe("cancelled");
  });
});

describe("poll and cancel interleavings", () => {
  it("polling is cleared on destroy: a poll in flight does not swallow the next job's poll", async () => {
    const { port, c } = await running();
    void c.poll();
    c.destroy();
    const b = c.start(ARGS);
    port.last().resolve({ status: "started", jobId: "j2" });
    await b;
    void c.poll();
    expect(port.last().m).toEqual({ kind: "indexStatus", jobId: "j2" });
  });

  it("a poll in flight during a cancel keeps cancelling", async () => {
    const { port, c } = await running();
    const poll = c.poll();
    const pollCall = port.last();
    const cancel = c.cancel();
    pollCall.resolve(IDX(5, 10));
    expect((await poll).status).toBe("cancelling");
    port.last().resolve({ status: "acked" });
    expect((await cancel).status).toBe("cancelled");
  });

  it("a poll that completes during a pending cancel wins; the late ack does not overwrite it", async () => {
    const { port, c } = await running();
    const poll = c.poll();
    const pollCall = port.last();
    const cancel = c.cancel();
    const cancelCall = port.last();
    pollCall.resolve({ state: "completed", partial: true });
    await poll;
    cancelCall.resolve({ status: "acked" });
    await cancel;
    expect(c.state).toEqual({ status: "completed", partial: true });
  });
});

describe("hostile replies", () => {
  it("a reply is read once: a getter that changes its answer cannot pass a check and then differ", async () => {
    const { port, c } = await running();
    let reads = 0;
    const reply = {
      get state() {
        reads++;
        return reads === 1 ? "failed" : "running";
      },
    };
    expect(await pollWith(c, port, reply)).toEqual({ status: "failed" });
    expect(reads).toBe(1);
  });

  it("a throwing getter or Proxy is unavailable and never rejects (start, poll, cancel)", async () => {
    const boom = () => {
      throw new Error("x");
    };
    const proxies = [
      new Proxy({}, { getPrototypeOf: boom }),
      new Proxy({}, { ownKeys: boom }),
      {
        get state() {
          return boom();
        },
      },
    ];
    for (const bad of proxies) {
      const { port, c } = await running();
      expect(await pollWith(c, port, bad)).toEqual({ status: "unavailable" });
      const port2 = fakePort();
      const c2 = createIndexClient({ port: port2 });
      const p = c2.start(ARGS);
      port2.last().resolve(bad);
      expect((await p).status).toBe("unavailable");
      const r = await running();
      const k = r.c.cancel();
      r.port.last().resolve(bad);
      expect(await k).toEqual({ status: "cancelling", cancelUnconfirmed: true });
    }
  });

  it("counts: -0 is rejected, the service worker bound 2^31-1 is accepted, 2^31 is not", () => {
    const r = (done: number) => parseStatusReply(run({ phase: "extracting", unit: "entries", done }));
    expect(r(-0)).toBeNull();
    expect(r(0)).not.toBeNull();
    expect(r(2 ** 31 - 1)).not.toBeNull();
    expect(r(2 ** 31)).toBeNull();
  });
});

describe("the job id survives a transient failure", () => {
  it("cancel -> ack-timeout -> poll failure: cancel() resends and destroy() sends", async () => {
    for (const viaDestroy of [false, true]) {
      const { port, c } = await running();
      const first = c.cancel();
      port.last().resolve({ status: "ack-timeout" });
      await first;
      expect((await pollWith(c, port, null)).status).toBe("unavailable");
      const before = kinds(port, "indexCancel").length;
      if (viaDestroy) c.destroy();
      else void c.cancel();
      expect(kinds(port, "indexCancel")).toHaveLength(before + 1);
      expect(port.last().m).toEqual({ kind: "indexCancel", jobId: "j1" });
      if (!viaDestroy) {
        port.last().resolve({ status: "acked" });
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
        expect(c.state.status).toBe("cancelled");
      }
    }
  });

  it("a plain poll failure on a running job keeps the id: cancel() and destroy() still reach it", async () => {
    for (const viaDestroy of [false, true]) {
      const { port, c } = await running();
      expect((await pollWith(c, port, { state: "bogus" })).status).toBe("unavailable");
      expect(kinds(port, "indexCancel")).toHaveLength(0);
      if (viaDestroy) c.destroy();
      else void c.cancel();
      expect(port.last().m).toEqual({ kind: "indexCancel", jobId: "j1" });
      expect(c.state.status).toBe(viaDestroy ? "idle" : "cancelling");
    }
  });

  it("a poll port rejection keeps the id too; a new start() cancels the held job best-effort", async () => {
    const { port, c } = await running();
    const p = c.poll();
    port.last().reject(new Error("x"));
    expect((await p).status).toBe("unavailable");
    void c.start(ARGS);
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: "j1" }]);
    expect(port.last().m.kind).toBe("index");
  });

  it("a failed start (no job id) cannot be cancelled and sends nothing", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().resolve({ status: "busy" });
    await p;
    await c.cancel();
    c.destroy();
    expect(kinds(port, "indexCancel")).toHaveLength(0);
  });
});

describe("start arguments and duplicate cancels", () => {
  it("unreadable args (null, throwing getter) => unavailable, nothing sent, and start works afterwards", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const thrower = {
      get href(): string {
        throw new Error("x");
      },
      observed: "abc",
    };
    for (const bad of [null, thrower]) {
      expect((await c.start(bad as unknown as typeof ARGS)).status).toBe("unavailable");
    }
    expect(port.calls).toHaveLength(0);
    const p = c.start(ARGS);
    expect(c.state.status).toBe("starting");
    port.last().resolve(STARTED);
    expect((await p).status).toBe("running");
  });

  it("destroy() while the start-time cancel is in flight sends no second indexCancel", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    void c.cancel();
    port.last().resolve(STARTED);
    await new Promise((r) => setTimeout(r, 0));
    expect(kinds(port, "indexCancel")).toHaveLength(1);
    c.destroy();
    expect(kinds(port, "indexCancel")).toHaveLength(1);
    port.last().resolve({ status: "acked" });
    await p;
    expect(c.state).toEqual({ status: "idle" });
  });
});
