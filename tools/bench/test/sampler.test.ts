import { describe, expect, it } from "vitest";
import { type Runner, takeSample } from "../src/sampler.js";

const PS = "100 1 /chrome\n101 100 /h --type=renderer --extension-process\n102 100 /h --type=gpu-process\n";

function runner(over: Partial<Runner> & { fp?: (pid: number) => string }): Runner {
  let t = 1000;
  return {
    ps: () => PS,
    footprint: over.fp ?? (() => "Footprint: 10 MB"),
    alive: () => true,
    now: () => (t += 5),
    ...over,
  };
}

describe("takeSample", () => {
  it("sums ok readings and records timing", () => {
    const s = takeSample(runner({}), 100, "pre", 2, 1000);
    expect(s).toMatchObject({ name: "pre", cycle: 2, mb: 30, okCount: 3, exitedCount: 0, failedCount: 0 });
    expect(s.durMs).toBeGreaterThan(0);
  });

  it("classifies a vanished process as exited, not as a failure or a zero reading", () => {
    const s = takeSample(
      runner({
        fp: (pid) => {
          if (pid === 101) throw new Error("gone");
          return "Footprint: 10 MB";
        },
        alive: (pid) => pid !== 101,
      }),
      100,
      "post",
      1,
      0,
    );
    expect(s.exitedCount).toBe(1);
    expect(s.failedCount).toBe(0);
    expect(s.mb).toBe(20);
  });

  it("flags a live process that cannot be measured as failed (sample unreliable)", () => {
    const s = takeSample(
      runner({
        fp: (pid) => {
          if (pid === 102) throw new Error("timeout");
          return "Footprint: 10 MB";
        },
      }),
      100,
      "peak",
      1,
      0,
    );
    expect(s.failedCount).toBe(1);
    expect(s.procs.find((p) => p.pid === 102)).toMatchObject({ status: "failed", reason: "timeout" });
  });

  it("flags unparseable output as failed", () => {
    const s = takeSample(runner({ fp: () => "no such line" }), 100, "x", 0, 0);
    expect(s.failedCount).toBe(3);
    expect(s.okCount).toBe(0);
  });
});
