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
const good = {
  schemaVersion: 1,
  mode: "normal",
  cycles: 2,
  headed: false,
  outcome: "complete",
  provenance: {},
  settle: { settled: true, unreliableSamples: 0 },
  events: [],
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
