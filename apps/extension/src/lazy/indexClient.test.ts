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
// Replies in the REAL wire shapes of the service worker (sw/indexMessages.ts); sw/indexClientContract.test.ts checks them against it.
const SHA = "a".repeat(40);
const J1 = "00000000-0000-4000-8000-000000000001";
const UPPER = "AAAAAAAA-0000-4000-8000-000000000001";
const J2 = "00000000-0000-4000-8000-000000000002";
const ARGS = { href: `https://github.com/o/r/blob/${SHA}/a.py`, observed: SHA };
const started = (jobId = J1, over: Record<string, unknown> = {}) => ({
  ok: true,
  status: "started",
  jobId,
  sha: SHA,
  path: "a.py",
  ...over,
});
const STARTED = started();
const run = (extra: Record<string, unknown>) => ({ ok: true, status: "job", jobId: J1, ...extra });
const ended = (phase: string, extra: Record<string, unknown> = {}) => run({ phase, unit: "none", ...extra });
const unknown = (jobId = J1) => ({ ok: true, status: "unknown", jobId });
const ack = (outcome: string, jobId = J1) => ({ ok: true, status: "cancel", jobId, outcome });
const refuse = (reason: string) => ({ ok: false, reason });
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
    expect(port.calls.map((x) => x.m)).toEqual([{ kind: "index", href: ARGS.href, observed: SHA }]);
    port.last().resolve(STARTED);
    expect((await p).status).toBe("running");
  });

  it.each([
    ["busy", "busy"],
    ["stale", "stale"],
    ["identity-unverifiable", "needs-reload"],
    ["too-many-requests", "unavailable"],
    ["rate-limited", "unavailable"],
    ["bad-href", "unavailable"],
    ["unsupported-language", "unavailable"],
    ["forbidden", "unavailable"],
    ["unavailable", "unavailable"],
  ])("refusal %s => %s", async (reply, status) => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().resolve(refuse(reply));
    expect(await p).toEqual({ status });
  });

  it.each([
    ["foreign status", { ok: true, status: "ok" }],
    ["prototype reason", refuse("toString")],
    ["too-large is not a start refusal", refuse("too-large")],
    ["old envelope", { status: "started", jobId: J1 }],
    ["refusal without ok", { status: "busy" }],
    ["extra key", started(J1, { x: 1 })],
    ["refusal with extra key", { ok: false, reason: "busy", x: 1 }],
    ["jobId not a uuid", started("j1")],
    ["upper-case uuid", started(UPPER)],
    ["jobId number", started(1 as unknown as string)],
    ["no jobId", { ok: true, status: "started", sha: SHA, path: "a.py" }],
    ["no sha", { ok: true, status: "started", jobId: J1, path: "a.py" }],
    ["short sha", started(J1, { sha: "abc" })],
    ["empty path", started(J1, { path: "" })],
    ["rooted path", started(J1, { path: "/a.py" })],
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

  it.each([
    ["another sha", started(J1, { sha: "b".repeat(40) })],
    ["another path", started(J1, { path: "b.py" })],
  ])("a start that does not echo the page (%s) is unavailable and its job is cancelled", async (_n, r) => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().resolve(r);
    expect((await p).status).toBe("unavailable");
    expect(port.calls.map((x) => x.m)).toEqual([
      { kind: "index", href: ARGS.href, observed: SHA },
      { kind: "indexCancel", jobId: J1 },
    ]);
  });

  const SHA_BASE = `https://github.com/o/r/blob/${SHA}/`;
  it.each([
    ["a SHA page needs the exact path, not a tail", `${SHA_BASE}d/a.py`, "a.py"],
    ["a SHA page, a longer path", `${SHA_BASE}a.py`, "d/a.py"],
    ["a branch page, the ref segment kept as path", "https://github.com/o/r/blob/main/a.py", "main/a.py"],
    ["a branch page, another file", "https://github.com/o/r/blob/main/a.py", "b.py"],
    ["an encoded separator in the page", `${SHA_BASE}d%2Fa.py`, "d/a.py"],
    ["a page that is not a file view", "https://github.com/o/r", "a.py"],
  ])("exact echo: %s => unavailable and the started job is cancelled", async (_n, href, path) => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start({ href, observed: SHA });
    port.last().resolve(started(J1, { path }));
    expect((await p).status).toBe("unavailable");
    expect(port.calls.map((x) => x.m)).toEqual([
      { kind: "index", href, observed: SHA },
      { kind: "indexCancel", jobId: J1 },
    ]);
  });

  it.each([
    ["a SHA page", `${SHA_BASE}d/a.py`, "d/a.py"],
    ["a branch page (the worker splits the ref)", "https://github.com/o/r/blob/main/d/a.py", "d/a.py"],
  ])("exact echo: %s => running", async (_n, href, path) => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start({ href, observed: SHA });
    port.last().resolve(started(J1, { path }));
    expect((await p).status).toBe("running");
  });

  it("a percent-encoded page path echoes as its decoded path", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start({ href: `https://github.com/o/r/blob/${SHA}/a%20b/%C3%A9.py?plain=1#L3`, observed: SHA });
    port.last().resolve(started(J1, { path: "a b/\u00e9.py" }));
    expect((await p).status).toBe("running");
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
    p2.last().resolve(refuse("busy"));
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
    expect(port.last().m).toEqual({ kind: "indexStatus", jobId: J1 });
  });

  it("percent floors, and 0 of N is 0, N of N is 100", async () => {
    const { port, c } = await running();
    expect((await pollWith(c, port, IDX(1, 3))).percent).toBe(33);
    expect((await pollWith(c, port, IDX(0, 5))).percent).toBe(0);
    expect((await pollWith(c, port, IDX(5, 5))).percent).toBe(100);
  });

  it("no percent: downloading without total, extracting, unit none, total 0, done only", async () => {
    const { port, c } = await running();
    const dl = await pollWith(c, port, run({ phase: "downloading", unit: "bytes", done: 1200000 }));
    expect(dl).toEqual({ status: "running", phase: "downloading", unit: "bytes", done: 1200000 });
    expect("percent" in dl).toBe(false);
    expect("percent" in (await pollWith(c, port, run({ phase: "extracting", unit: "entries", done: 240 })))).toBe(
      false,
    );
    for (const phase of ["downloading", "extracting", "indexing"]) {
      const none = await pollWith(c, port, run({ phase, unit: "none" })); // no measurable count (Python indexing)
      expect(none).toEqual({ status: "running", phase, unit: "none" });
    }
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
    ["unit none with counts", run({ phase: "indexing", unit: "none", done: 1 })],
    ["python is not a phase", run({ phase: "python", unit: "none" })],
    ["extra key", run({ phase: "indexing", unit: "files", pct: 50 })],
    ["missing unit", run({ phase: "indexing", done: 1, total: 2 })],
    ["old envelope", { state: "running", phase: "indexing", unit: "files" }],
    ["no ok", { status: "job", jobId: J1, phase: "indexing", unit: "files" }],
    ["jobId not a uuid", run({ phase: "indexing", unit: "files", jobId: "j1" })],
    ["upper-case uuid", run({ phase: "indexing", unit: "files", jobId: UPPER })],
    ["extra key on unknown", { ...unknown(), x: 1 }],
    ["indexed on a running phase", run({ phase: "indexing", unit: "files", indexed: 1, skipped: 0 })],
    ["indexed without skipped", ended("complete", { indexed: 1 })],
    ["negative indexed", ended("partial", { indexed: -1, skipped: 0 })],
    ["reason on a complete job", ended("complete", { reason: "x" })],
    ["bad reason", ended("failed", { reason: "Not A Reason" })],
    ["counts on a terminal phase", ended("complete", { done: 1 })],
    ["foreign status", { ok: true, status: "paused", jobId: J1 }],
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
    expect(await pollWith(c, port, unknown())).toEqual({ status: "interrupted" });
    expect(c.state.status).toBe("interrupted");
  });

  it("complete and partial phases keep the partial flag honestly; failed and cancelled map directly", async () => {
    for (const [reply, want] of [
      [ended("complete", { indexed: 3, skipped: 0 }), { status: "completed", partial: false }],
      [ended("complete"), { status: "completed", partial: false }],
      [ended("partial", { indexed: 2, skipped: 1 }), { status: "completed", partial: true }],
      [ended("failed"), { status: "failed" }],
      [ended("failed", { reason: "forbidden" }), { status: "failed" }],
      [ended("cancelled"), { status: "cancelled" }],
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
    expect(port.last().m).toEqual({ kind: "indexCancel", jobId: J1 });
    port.last().resolve(ack("acked"));
    expect((await p).status).toBe("cancelled");
    expect((await again).status).toBe("cancelling"); // an idempotent repeat returns the state at call time
    expect(c.state.status).toBe("cancelled");
    await c.cancel();
    expect(port.calls.filter((x) => x.m.kind === "indexCancel")).toHaveLength(1);
  });

  it("not-running => interrupted (outcome unknown), never cancelled", async () => {
    const { port, c } = await running();
    const p = c.cancel();
    port.last().resolve(ack("not-running"));
    expect((await p).status).toBe("interrupted");
  });

  it.each([
    ack("ack-timeout"),
    ack("weird"),
    ack("acked", J2), // an answer for another job is not this job's ack
    refuse("forbidden"),
    refuse("bad-href"),
    { status: "acked" }, // the old envelope
    { ...ack("acked"), x: 1 },
    null,
  ])("unconfirmed cancel %j stays cancelling, flagged", async (reply) => {
    const { port, c } = await running();
    const p = c.cancel();
    port.last().resolve(reply);
    expect(await p).toEqual({ status: "cancelling", cancelUnconfirmed: true });
  });

  it("a rejected cancel is unconfirmed; a later poll can still finish it, a running poll never reverts it", async () => {
    const { port, c } = await running();
    const p = c.cancel();
    port.last().reject(new Error("x"));
    await p;
    expect(c.state.cancelUnconfirmed).toBe(true);
    expect((await pollWith(c, port, IDX(5, 10))).status).toBe("cancelling");
    expect(c.state.cancelUnconfirmed).toBe(true);
    expect((await pollWith(c, port, ended("cancelled"))).status).toBe("cancelled");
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
    r.port.calls[2]?.resolve(ack("acked"));
    await Promise.all([p, k]);
    expect(r.c.state).toEqual({ status: "idle" });
  });

  it("a poll reply for an older job is dropped after a newer job started", async () => {
    const { port, c } = await running();
    const old = c.poll();
    const oldCall = port.last();
    c.destroy();
    const next = c.start(ARGS);
    port.last().resolve(started(J2));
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
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: J1 }]);
    expect(c.state.status).toBe("cancelling");
    port.last().resolve(ack("acked"));
    expect((await p).status).toBe("cancelled");
    expect(kinds(port, "indexCancel")).toHaveLength(1);
  });

  it("a refusal or failure of the start ends there: no indexCancel", async () => {
    for (const reply of [refuse("busy"), refuse("bogus")]) {
      const port = fakePort();
      const c = createIndexClient({ port });
      const p = c.start(ARGS);
      void c.cancel();
      port.last().resolve(reply);
      expect((await p).status).toBe(reply.reason === "busy" ? "busy" : "unavailable");
      expect(kinds(port, "indexCancel")).toHaveLength(0);
    }
  });
});

describe("destroy sends a best-effort cancel", () => {
  it("destroy with a known jobId sends one indexCancel and ends idle", async () => {
    const { port, c } = await running();
    c.destroy();
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: J1 }]);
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
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: J1 }]);
    expect(c.state).toEqual({ status: "idle" });
  });

  it("a late refusal after destroy sends nothing", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    c.destroy();
    port.last().resolve(refuse("busy"));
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
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: J1 }]);
    expect(c.state.status).toBe("starting");
    bCall.resolve(started(J2));
    expect((await b).status).toBe("running");
  });

  it("pending cancel of A, destroy, start B, then A's ack neither cancels nor alters B", async () => {
    const { port, c } = await running();
    const cancelA = c.cancel();
    const ackA = port.last();
    c.destroy();
    const b = c.start(ARGS);
    port.last().resolve(started(J2));
    await b;
    const before = port.calls.length;
    ackA.resolve(ack("acked"));
    await cancelA;
    expect(c.state).toEqual({ status: "running" });
    expect(port.calls).toHaveLength(before);
    expect(kinds(port, "indexCancel").some((x) => (x.m as { jobId: string }).jobId === J2)).toBe(false);
  });
});

describe("unconfirmed cancel is retryable", () => {
  it("each cancel() re-sends once while cancelling+unconfirmed; none while a request is in flight", async () => {
    const { port, c } = await running();
    const first = c.cancel();
    port.last().resolve(ack("ack-timeout"));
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
    port.last().resolve(ack("acked"));
    expect((await third).status).toBe("cancelled");
  });
});

describe("poll and cancel interleavings", () => {
  it("polling is cleared on destroy: a poll in flight does not swallow the next job's poll", async () => {
    const { port, c } = await running();
    void c.poll();
    c.destroy();
    const b = c.start(ARGS);
    port.last().resolve(started(J2));
    await b;
    void c.poll();
    expect(port.last().m).toEqual({ kind: "indexStatus", jobId: J2 });
  });

  it("a poll in flight during a cancel keeps cancelling", async () => {
    const { port, c } = await running();
    const poll = c.poll();
    const pollCall = port.last();
    const cancel = c.cancel();
    pollCall.resolve(IDX(5, 10));
    expect((await poll).status).toBe("cancelling");
    port.last().resolve(ack("acked"));
    expect((await cancel).status).toBe("cancelled");
  });

  it("a poll that completes during a pending cancel wins; the late ack does not overwrite it", async () => {
    const { port, c } = await running();
    const poll = c.poll();
    const pollCall = port.last();
    const cancel = c.cancel();
    const cancelCall = port.last();
    pollCall.resolve(ended("partial", { indexed: 1, skipped: 1 }));
    await poll;
    cancelCall.resolve(ack("acked"));
    await cancel;
    expect(c.state).toEqual({ status: "completed", partial: true });
  });
});

describe("echo of the job id, recovery and a lost cancel answer", () => {
  it.each([
    ["status for another job", run({ phase: "indexing", unit: "files", jobId: J2 })],
    ["unknown for another job", unknown(J2)],
    ["a refusal", refuse("forbidden")],
  ])("%s is a transient failure: unavailable, id kept", async (_n, reply) => {
    const { port, c } = await running();
    expect(await pollWith(c, port, reply)).toEqual({ status: "unavailable" });
    void c.cancel();
    expect(port.last().m).toEqual({ kind: "indexCancel", jobId: J1 });
  });

  it("poll after a transient failure asks again and recovers; after a start refusal it sends nothing", async () => {
    const { port, c } = await running();
    expect((await pollWith(c, port, null)).status).toBe("unavailable");
    const calls = port.calls.length;
    const p = c.poll();
    expect(port.calls).toHaveLength(calls + 1);
    expect(port.last().m).toEqual({ kind: "indexStatus", jobId: J1 });
    port.last().resolve(IDX(1, 2));
    expect(await p).toEqual({ status: "running", phase: "indexing", unit: "files", done: 1, total: 2, percent: 50 });
    const refused = fakePort();
    const c2 = createIndexClient({ port: refused });
    const s = c2.start(ARGS);
    refused.last().resolve(refuse("unavailable"));
    await s;
    expect(await c2.poll()).toEqual({ status: "unavailable" });
    expect(refused.calls).toHaveLength(1);
  });

  it.each([null, { ok: true, status: "bogus", jobId: J1 }])(
    "a poll that fails during an in-flight cancel (%j) does not lose the cancel's ack",
    async (bad) => {
      const { port, c } = await running();
      const poll = c.poll();
      const pollCall = port.last();
      const cancel = c.cancel();
      const cancelCall = port.last();
      pollCall.resolve(bad);
      expect((await poll).status).toBe("cancelling");
      cancelCall.resolve(ack("acked"));
      expect((await cancel).status).toBe("cancelled");
      expect(c.state).toEqual({ status: "cancelled" });
    },
  );
});

describe("hostile replies", () => {
  it("a reply is read once: a getter that changes its answer cannot pass a check and then differ", async () => {
    const { port, c } = await running();
    let reads = 0;
    const reply = {
      ...ended("failed"),
      get ok() {
        reads++;
        return reads === 1;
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
        get ok() {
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
      port.last().resolve(ack("ack-timeout"));
      await first;
      // A poll failure does not hide the pending cancel.
      expect((await pollWith(c, port, null)).status).toBe("cancelling");
      const before = kinds(port, "indexCancel").length;
      if (viaDestroy) c.destroy();
      else void c.cancel();
      expect(kinds(port, "indexCancel")).toHaveLength(before + 1);
      expect(port.last().m).toEqual({ kind: "indexCancel", jobId: J1 });
      if (!viaDestroy) {
        port.last().resolve(ack("acked"));
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
        expect(c.state.status).toBe("cancelled");
      }
    }
  });

  it("a plain poll failure on a running job keeps the id: cancel() and destroy() still reach it", async () => {
    for (const viaDestroy of [false, true]) {
      const { port, c } = await running();
      expect((await pollWith(c, port, { ok: true, status: "bogus", jobId: J1 })).status).toBe("unavailable");
      expect(kinds(port, "indexCancel")).toHaveLength(0);
      if (viaDestroy) c.destroy();
      else void c.cancel();
      expect(port.last().m).toEqual({ kind: "indexCancel", jobId: J1 });
      expect(c.state.status).toBe(viaDestroy ? "idle" : "cancelling");
    }
  });

  it("a poll port rejection keeps the id too; a new start() cancels the held job best-effort", async () => {
    const { port, c } = await running();
    const p = c.poll();
    port.last().reject(new Error("x"));
    expect((await p).status).toBe("unavailable");
    void c.start(ARGS);
    expect(kinds(port, "indexCancel").map((x) => x.m)).toEqual([{ kind: "indexCancel", jobId: J1 }]);
    expect(port.last().m.kind).toBe("index");
  });

  it("a failed start (no job id) cannot be cancelled and sends nothing", async () => {
    const port = fakePort();
    const c = createIndexClient({ port });
    const p = c.start(ARGS);
    port.last().resolve(refuse("busy"));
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
      observed: SHA,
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
    port.last().resolve(ack("acked"));
    await p;
    expect(c.state).toEqual({ status: "idle" });
  });
});
