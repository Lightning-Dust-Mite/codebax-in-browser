import { describe, expect, it } from "vitest";
import { computeOutcome, type OutcomeInputs } from "../src/outcome.js";

const ok: OutcomeInputs = {
  finished: true,
  abortReason: undefined,
  handlerErrors: [],
  sampleErrors: [],
  cleanupFailures: 0,
};

describe("computeOutcome", () => {
  it("is complete and exits 0 only for a finished, clean run", () => {
    expect(computeOutcome(ok)).toEqual({ outcome: "complete", exitCode: 0 });
  });
  it("is complete but exits 1 when cleanup failed", () => {
    expect(computeOutcome({ ...ok, cleanupFailures: 1 })).toEqual({ outcome: "complete", exitCode: 1 });
  });
  it("is a timeout when never finished", () => {
    expect(computeOutcome({ ...ok, finished: false })).toEqual({ outcome: "timeout", exitCode: 1 });
  });
  it("an abort wins over finished (an interrupt can never be reported as complete)", () => {
    expect(computeOutcome({ ...ok, abortReason: "interrupted by SIGINT" })).toMatchObject({
      outcome: "error",
      error: "interrupted by SIGINT",
      exitCode: 1,
    });
  });
  it("handler and sampling errors win over finished", () => {
    expect(computeOutcome({ ...ok, handlerErrors: [{ name: "x", error: new Error("boom") }] }).outcome).toBe("error");
    expect(computeOutcome({ ...ok, sampleErrors: ["pre: ps failed"] }).outcome).toBe("error");
  });
});
