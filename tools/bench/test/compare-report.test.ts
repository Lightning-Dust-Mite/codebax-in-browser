import { describe, expect, it } from "vitest";
import { compareCli } from "../src/compare-report.js";
import type { ProcOutcome, Sample } from "../src/sampler.js";
import type { MeasurementV1, Mode } from "../src/schema.js";

const OFFS = ["post_+0s", "post_+10s", "post_+20s", "post_+30s", "post_+45s"];
function run(mode: Mode, mb: number): MeasurementV1 {
  const samples: Sample[] = [];
  const procs: ProcOutcome[] = [{ pid: 1, kind: "renderer+ext", status: "ok", mb }];
  for (let c = 1; c <= 10; c++)
    for (const name of OFFS)
      samples.push({ name, cycle: c, tStartMs: c, durMs: 1, mb, okCount: 1, exitedCount: 0, failedCount: 0, procs });
  return {
    schemaVersion: 1,
    mode,
    cycles: 10,
    headed: false,
    provenance: {
      harness: "h",
      gitCommit: "abc",
      chromeVersion: "143",
      pyrightBuild: "p",
      nodeVersion: "n",
      host: { arch: "x", cpu: "x", cores: 1, memGb: 1, os: "x" },
    },
    outcome: "complete",
    settle: { settled: true, unreliableSamples: 0 },
    events: [{ tMs: 1, name: "finished", cycle: 0, params: {} }],
    samples,
    cleanupFailures: [],
  };
}
const files: Record<string, unknown> = {
  "t.json": run("keepalive", 25),
  "bad.json": run("keepalive", 60),
  "c.json": run("control_keepalive", 21),
  "wrong.json": run("control", 21),
  "junk.json": { nope: true },
};
const go = (args: string[]) => {
  const out: string[] = [];
  const code = compareCli(
    args,
    (f) => {
      if (!(f in files)) throw new Error("ENOENT");
      return files[f];
    },
    (l) => out.push(l),
  );
  return { code, out: out.join("\n") };
};

describe("compareCli exit codes", () => {
  it("0 on PASS", () => {
    const r = go(["t.json", "c.json"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("verdict PASS");
  });
  it("1 on FAIL", () => {
    const r = go(["bad.json", "c.json"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("verdict FAIL");
  });
  it("1 on NOT_VERIFIED (control is not a matched control)", () => {
    const r = go(["t.json", "wrong.json"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("NOT_VERIFIED");
  });
  it("2 on usage, unreadable and invalid files", () => {
    expect(go(["t.json"]).code).toBe(2);
    expect(go([]).code).toBe(2);
    expect(go(["missing.json", "c.json"]).code).toBe(2);
    expect(go(["junk.json", "c.json"]).code).toBe(2);
  });
});
