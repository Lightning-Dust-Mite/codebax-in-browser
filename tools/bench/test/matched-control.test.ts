import { describe, expect, it } from "vitest";
import { compareToMatchedControl, extMb, OFFSETS } from "../src/matched-control.js";
import type { ProcOutcome, Sample } from "../src/sampler.js";
import type { MeasurementV1, Mode } from "../src/schema.js";

const sample = (cycle: number, name: string, procs: ProcOutcome[]): Sample => ({
  name,
  cycle,
  tStartMs: 0,
  durMs: 1,
  mb: 0,
  okCount: 0,
  exitedCount: 0,
  failedCount: 0,
  procs,
});
const ok = (mb: number): ProcOutcome => ({ pid: 1, kind: "renderer+ext", status: "ok", mb });
const gone: ProcOutcome = { pid: 1, kind: "renderer+ext", status: "exited" };

/** `at30` gives the ext procs at +30 s per cycle; every other offset uses `other`. */
function run(
  mode: Mode,
  cycles: number,
  at30: (c: number) => ProcOutcome[],
  other: ProcOutcome[] = [ok(25)],
  over: Partial<MeasurementV1> = {},
): MeasurementV1 {
  const samples: Sample[] = [];
  for (let c = 1; c <= cycles; c++)
    for (const o of OFFSETS) samples.push(sample(c, o, o === "post_+30s" ? at30(c) : other));
  return {
    schemaVersion: 1,
    mode,
    cycles,
    headed: false,
    provenance: {
      harness: "h",
      gitCommit: "c",
      chromeVersion: "143",
      pyrightBuild: "p",
      nodeVersion: "n",
      host: { arch: "x", cpu: "x", cores: 1, memGb: 1, os: "x" },
    },
    outcome: "complete",
    settle: { settled: true, unreliableSamples: 0 },
    events: [],
    samples,
    cleanupFailures: [],
    ...over,
  };
}

describe("extMb", () => {
  it("is null for exited, absent or failed extension processes, never 0", () => {
    expect(extMb(sample(1, "x", [gone]))).toBeNull();
    expect(extMb(sample(1, "x", []))).toBeNull();
    expect(extMb(sample(1, "x", [{ pid: 1, kind: "renderer+ext", status: "failed", reason: "r" }, ok(5)]))).toBeNull();
    expect(extMb(sample(1, "x", [ok(5), ok(7)]))).toBe(12);
  });
});

describe("compareToMatchedControl", () => {
  const control = run("control_keepalive", 10, () => [ok(21)], [ok(21)]);
  it("PASS when the live process stays within control + 10", () => {
    const r = compareToMatchedControl(
      run("keepalive", 10, () => [ok(30)]),
      control,
    );
    expect(r).toMatchObject({ verdict: "PASS", released: 10, required: 9, invalid: [] });
  });
  it("FAIL when the live process exceeds control + 10 in too many cycles", () => {
    const r = compareToMatchedControl(
      run("keepalive", 10, () => [ok(32)]),
      control,
    );
    expect(r).toMatchObject({ verdict: "FAIL", released: 0 });
  });
  it("tolerates one bad cycle of ten (9/10) and fails at two", () => {
    expect(
      compareToMatchedControl(
        run("keepalive", 10, (c) => [ok(c === 1 ? 60 : 25)]),
        control,
      ).verdict,
    ).toBe("PASS");
    expect(
      compareToMatchedControl(
        run("keepalive", 10, (c) => [ok(c <= 2 ? 60 : 25)]),
        control,
      ).verdict,
    ).toBe("FAIL");
  });
  it("counts an exited test process as 0 released", () => {
    const r = compareToMatchedControl(
      run("normal", 10, () => [gone]),
      control,
    );
    expect(r.verdict).toBe("PASS");
    expect(r.cells.get(1)?.get("post_+30s")).toMatchObject({
      status: "measured",
      testExited: true,
      incrementalMb: -21,
    });
  });
  it("an exited control is NOT_VERIFIED at that offset, never 0", () => {
    const exitedControl = run("control_keepalive", 10, () => [gone], [ok(21)]);
    const r = compareToMatchedControl(
      run("keepalive", 10, () => [ok(25)]),
      exitedControl,
    );
    expect(r.cells.get(1)?.get("post_+30s")).toMatchObject({ status: "NOT_VERIFIED" });
    expect(r).toMatchObject({ verdict: "NOT_VERIFIED", released: 0, notVerified: 10 });
  });
  it("rejects a control that is not lifecycle matched", () => {
    const bad = compareToMatchedControl(
      run("keepalive", 10, () => [ok(25)]),
      run("control", 10, () => [ok(21)]),
    );
    expect(bad.verdict).toBe("NOT_VERIFIED");
    expect(bad.invalid.join()).toContain("not control_keepalive");
    expect(
      compareToMatchedControl(
        run("keepalive", 5, () => [ok(25)]),
        control,
      ).invalid.join(),
    ).toContain("cycle counts differ");
    const other = run("control_keepalive", 10, () => [ok(21)], [ok(21)]);
    const diffChrome = { ...other, provenance: { ...other.provenance, chromeVersion: "144" } };
    expect(
      compareToMatchedControl(
        run("keepalive", 10, () => [ok(25)]),
        diffChrome,
      ).invalid.join(),
    ).toContain("chrome versions");
    expect(
      compareToMatchedControl(
        run("keepalive", 10, () => [ok(25)], [ok(25)], { outcome: "timeout" }),
        control,
      ).invalid.join(),
    ).toContain("outcome");
  });
});
