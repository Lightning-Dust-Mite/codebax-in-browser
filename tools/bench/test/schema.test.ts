import { describe, expect, it } from "vitest";
import { type MeasurementV1, unreliableSamples, validateMeasurement } from "../src/schema.js";

const sample = {
  name: "pre",
  cycle: 1,
  tStartMs: 0,
  durMs: 5,
  mb: 20,
  okCount: 1,
  exitedCount: 0,
  failedCount: 0,
  procs: [{ pid: 1, kind: "browser", status: "ok", mb: 20 }],
};
const prov = { harness: "h", gitCommit: "c", chromeVersion: "v", pyrightBuild: "p", nodeVersion: "n" };
const good = {
  schemaVersion: 1,
  mode: "normal",
  cycles: 2,
  headed: false,
  outcome: "complete",
  provenance: prov,
  settle: { settled: true, unreliableSamples: 0 },
  events: [{ tMs: 1, name: "finished", cycle: 0, params: {} }],
  samples: [sample],
  cleanupFailures: [],
};

describe("validateMeasurement", () => {
  it("accepts a well-formed file", () => {
    expect(validateMeasurement(good)).toEqual([]);
  });
  it("rejects wrong versions, modes and shapes", () => {
    expect(validateMeasurement({ ...good, schemaVersion: 2 })).toContain("schemaVersion must be 1");
    expect(validateMeasurement({ ...good, mode: "x" })).toContain("unknown mode");
    expect(validateMeasurement(null)).toEqual(["not an object"]);
    expect(validateMeasurement({ ...good, samples: [{}] })).toContain("samples[0] malformed");
  });
  it("rejects provenance gaps, bad settle, and a complete outcome without a finished event", () => {
    expect(validateMeasurement({ ...good, provenance: {} }).join()).toContain("provenance.harness");
    expect(validateMeasurement({ ...good, settle: {} })).toContain("settle malformed");
    expect(validateMeasurement({ ...good, events: [] })).toContain("outcome complete requires a finished event");
    expect(validateMeasurement({ ...good, outcome: "error" })).toContain("outcome error requires an error message");
  });
  it("cross-checks counts, sums, ranges and duplicate pids", () => {
    expect(validateMeasurement({ ...good, samples: [{ ...sample, mb: 99 }] }).join()).toContain(
      "does not equal the sum",
    );
    expect(validateMeasurement({ ...good, samples: [{ ...sample, okCount: 2 }] }).join()).toContain(
      "okCount does not match",
    );
    expect(validateMeasurement({ ...good, samples: [{ ...sample, exitedCount: 1 }] }).join()).toContain(
      "exitedCount does not match",
    );
    expect(validateMeasurement({ ...good, samples: [{ ...sample, cycle: 9 }] }).join()).toContain("cycle out of range");
    const dup = { ...sample, mb: 40, okCount: 2, procs: [sample.procs[0], sample.procs[0]] };
    expect(validateMeasurement({ ...good, samples: [dup] }).join()).toContain("duplicate pids");
    expect(validateMeasurement({ ...good, cycles: 1.5 })).toContain("cycles must be an integer >= 1");
  });
  it("rejects malformed events", () => {
    expect(validateMeasurement({ ...good, events: [{ name: "finished" }] }).join()).toContain("events[0] malformed");
  });
  it("rejects an unknown outcome", () => {
    expect(validateMeasurement({ ...good, outcome: "ok" })).toContain("unknown outcome");
  });
  it("rejects a failedCount that disagrees with the process rows", () => {
    const bad = { ...sample, failedCount: 1 };
    expect(validateMeasurement({ ...good, samples: [bad] })).toContain("samples[0].failedCount does not match procs");
  });
  it("rejects process rows with unknown status", () => {
    const bad = { ...sample, procs: [{ pid: 1, kind: "x", status: "zero" }] };
    expect(validateMeasurement({ ...good, samples: [bad] })).toContain("samples[0].procs malformed");
  });
});

describe("unreliableSamples", () => {
  it("returns samples that had measurement failures", () => {
    const m = { samples: [sample as never, { ...sample, failedCount: 1 } as never] } as Pick<MeasurementV1, "samples">;
    expect(unreliableSamples(m)).toHaveLength(1);
  });
});
