import { describe, expect, it } from "vitest";
import type { JobStatus } from "./indexMessages";
import { createIndexJobs, type JobControl, SETTLED_MEMORY } from "./indexRegistry";

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const done = (phase: "complete" | "failed" = "complete"): JobStatus =>
  phase === "complete" ? { phase, unit: "none" } : { phase, unit: "none", reason: "aborted" };

function make() {
  let n = 0;
  const timers: (() => void)[] = [];
  const cleared: number[] = [];
  const jobs = createIndexJobs({
    newId: () => uuid(++n),
    schedule: (_ms, fire) => {
      timers.push(fire);
      const at = timers.length;
      return () => void cleared.push(at);
    },
  });
  return { jobs, timers, cleared };
}

/** A job body that waits for `finish`. With `onAbort`, it ends (and reports the offscreen cancel outcomes) when its signal aborts. */
function body(onAbort?: (c: JobControl) => JobStatus | undefined) {
  const seen: { control?: JobControl } = {};
  let finish: (s: JobStatus) => void = () => undefined;
  const run = (c: JobControl): Promise<JobStatus> => {
    seen.control = c;
    return new Promise<JobStatus>((resolve) => {
      finish = resolve;
      c.signal.addEventListener("abort", () => {
        const s = onAbort?.(c);
        if (s !== undefined) resolve(s);
      });
    });
  };
  return { run, seen, finish: (s: JobStatus) => finish(s) };
}
const stops = (c: JobControl): JobStatus => (c.signal.aborted ? done("failed") : done());

describe("registry: one job, tab scope", () => {
  it("allows exactly one job in flight and then reports busy", () => {
    const { jobs } = make();
    expect(jobs.start(1, body().run)).toBe(uuid(1));
    expect(jobs.start(2, body().run)).toBeUndefined();
    expect(jobs.busy()).toBe(true);
    expect(jobs.inFlight()).toBe(1);
  });

  it("another tab sees unknown and cannot cancel; the owner can read it", async () => {
    const { jobs } = make();
    const b = body(stops);
    jobs.start(1, b.run);
    b.seen.control?.set({ phase: "indexing", unit: "files", total: 3 });
    expect(jobs.status(1, uuid(1))).toEqual({ phase: "indexing", unit: "files", total: 3 });
    expect(jobs.status(2, uuid(1))).toBeUndefined();
    expect(await jobs.cancel(2, uuid(1))).toBe("not-running");
    expect(b.seen.control?.signal.aborted).toBe(false);
    expect(jobs.inFlight()).toBe(1);
  });

  it("a status copy cannot change the live record, and set after the end changes nothing", async () => {
    const { jobs } = make();
    const b = body();
    jobs.start(1, b.run);
    (jobs.status(1, uuid(1)) as JobStatus).phase = "complete";
    expect(jobs.status(1, uuid(1))?.phase).toBe("downloading");
    b.finish(done());
    await flush();
    b.seen.control?.set({ phase: "indexing", unit: "none" });
    expect(jobs.status(1, uuid(1))).toEqual(done());
  });
});

describe("registry: cancel", () => {
  it("acks when the job stops, ends cancelled, and clears the ack timer", async () => {
    const { jobs, timers, cleared } = make();
    const b = body(stops);
    jobs.start(1, b.run);
    expect(await jobs.cancel(1, uuid(1))).toBe("acked");
    expect(timers).toHaveLength(1);
    expect(cleared).toEqual([1]);
    expect(b.seen.control?.signal.aborted).toBe(true);
    expect(jobs.status(1, uuid(1))).toEqual({ phase: "cancelled", unit: "none" });
    expect(jobs.inFlight()).toBe(0);
    expect(await jobs.cancel(1, uuid(1))).toBe("not-running"); // after the end
  });

  it("answers ack-timeout when the job outlives the bound, keeps the slot until it really ends, then releases", async () => {
    const { jobs, timers } = make();
    const b = body(); // ignores its signal
    jobs.start(1, b.run);
    const pending = jobs.cancel(1, uuid(1));
    timers[0]?.();
    expect(await pending).toBe("ack-timeout");
    expect(jobs.inFlight()).toBe(1);
    b.finish(done("failed"));
    await flush();
    expect(jobs.inFlight()).toBe(0);
    expect(jobs.status(1, uuid(1))).toEqual({ phase: "cancelled", unit: "none" });
  });

  it.each([
    ["acked", "acked"],
    ["not-running", "acked"],
    ["ack-timeout", "ack-timeout"],
  ] as const)("reports the offscreen cancel outcome %s as %s", async (outcome, reply) => {
    const { jobs } = make();
    const b = body((c) => {
      c.onCancel(Promise.resolve(outcome));
      return done("failed");
    });
    jobs.start(1, b.run);
    expect(await jobs.cancel(1, uuid(1))).toBe(reply);
  });

  it("an offscreen cancel that rejects is an ack-timeout", async () => {
    const { jobs } = make();
    const b = body((c) => {
      const rejected = Promise.reject(new Error("port closed"));
      rejected.catch(() => undefined); // silences the unhandled-rejection tracker only; the registry still sees the rejection
      c.onCancel(rejected);
      return done("failed");
    });
    jobs.start(1, b.run);
    expect(await jobs.cancel(1, uuid(1))).toBe("ack-timeout");
  });

  it("an offscreen cancel that rejects while no cancel was requested is not an unhandled rejection", async () => {
    const { jobs } = make();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const b = body();
      jobs.start(1, b.run);
      b.seen.control?.onCancel(Promise.reject(new Error("port closed")));
      b.finish(done());
      await flush();
      await flush();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("a job that finished anyway keeps its real result: complete is never rewritten to cancelled", async () => {
    const { jobs } = make();
    const b = body((c) => {
      c.set({ phase: "indexing", unit: "none" });
      return done();
    });
    jobs.start(1, b.run);
    expect(await jobs.cancel(1, uuid(1))).toBe("acked");
    expect(jobs.status(1, uuid(1))).toEqual(done());
  });
});

describe("registry: resources are released", () => {
  const ends: [string, JobStatus["phase"]][] = [
    ["complete", "complete"],
    ["failure", "failed"],
    ["cancel", "cancelled"],
  ];
  it.each(ends)("%s: signal aborted, slot empty, a new job can start", async (name, phase) => {
    const { jobs } = make();
    const b = body(stops);
    jobs.start(1, b.run);
    if (name === "cancel") await jobs.cancel(1, uuid(1));
    else b.finish(name === "complete" ? done() : { phase: "failed", unit: "none", reason: "http-error" });
    await flush();
    expect(b.seen.control?.signal.aborted).toBe(true);
    expect(jobs.inFlight()).toBe(0);
    expect(jobs.busy()).toBe(false);
    expect(jobs.status(1, uuid(1))?.phase).toBe(phase);
    expect(jobs.start(1, body().run)).toBe(uuid(2));
  });

  it("a body that throws ends failed/internal-error and frees the slot", async () => {
    const { jobs } = make();
    jobs.start(1, async () => {
      throw new Error("boom");
    });
    await flush();
    expect(jobs.status(1, uuid(1))).toEqual({ phase: "failed", unit: "none", reason: "internal-error" });
    expect(jobs.inFlight()).toBe(0);
  });

  it("closing the tab aborts its job, frees the slot and forgets its records; other tabs are untouched", async () => {
    const { jobs } = make();
    const b = body(stops);
    jobs.start(1, b.run);
    jobs.onTabRemoved(2);
    expect(b.seen.control?.signal.aborted).toBe(false);
    jobs.onTabRemoved(1);
    expect(b.seen.control?.signal.aborted).toBe(true);
    await flush();
    expect(jobs.inFlight()).toBe(0);
    expect(jobs.status(1, uuid(1))).toBeUndefined();
  });

  it("closing a tab also forgets its finished records but keeps another tab's", async () => {
    const { jobs } = make();
    jobs.start(1, async () => done());
    await flush();
    jobs.start(2, async () => done());
    await flush();
    jobs.onTabRemoved(1);
    expect(jobs.status(1, uuid(1))).toBeUndefined();
    expect(jobs.status(2, uuid(2))).toEqual(done());
  });
});

describe("registry: memory and restart", () => {
  it("remembers only a bounded number of finished jobs", async () => {
    const { jobs } = make();
    for (let i = 0; i < SETTLED_MEMORY + 1; i++) {
      jobs.start(1, async () => done());
      await flush();
    }
    expect(jobs.status(1, uuid(1))).toBeUndefined();
    expect(jobs.status(1, uuid(2))).toEqual(done());
    expect(jobs.status(1, uuid(SETTLED_MEMORY + 1))).toEqual(done());
  });

  it("after a worker restart (a fresh registry) a running job is unknown: the UI shows 'interrupted'", async () => {
    const before = make();
    before.jobs.start(1, body().run);
    expect(before.jobs.status(1, uuid(1))).toBeDefined();
    const after = make();
    expect(after.jobs.status(1, uuid(1))).toBeUndefined();
    expect(await after.jobs.cancel(1, uuid(1))).toBe("not-running");
    expect(after.jobs.busy()).toBe(false);
  });
});
