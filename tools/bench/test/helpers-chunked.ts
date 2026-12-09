import type { ProcOutcome, Sample } from "../src/sampler.js";
import type { MeasurementV1, Mode } from "../src/schema.js";

const ok = (mb: number): ProcOutcome => ({ pid: 1, kind: "renderer+ext", status: "ok", mb });

/** A valid keep-alive style measurement whose +45 s extension footprint for cycle c is `ext(c)` (null = process exited). */
export function measurement(
  cycles: number,
  ext: (c: number) => number | null,
  over: Partial<MeasurementV1> = {},
  mode: Mode = "keepalive",
): MeasurementV1 {
  const samples: Sample[] = [];
  for (let c = 1; c <= cycles; c++) {
    const v = ext(c);
    const procs: ProcOutcome[] = v === null ? [{ pid: 1, kind: "renderer+ext", status: "exited" }] : [ok(v)];
    samples.push({
      name: "post_+45s",
      cycle: c,
      tStartMs: c,
      durMs: 1,
      mb: v ?? 0,
      okCount: v === null ? 0 : 1,
      exitedCount: v === null ? 1 : 0,
      failedCount: 0,
      procs,
    });
  }
  return {
    schemaVersion: 1,
    mode,
    cycles,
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
    ...over,
  };
}
