import { describe, expect, it } from "vitest";
import {
  analyzeGrowth,
  type ChunkedPlan,
  chunkFile,
  chunkProblems,
  doneCycles,
  GROWTH,
  isComplete,
  newState,
  nextChunk,
  parseState,
  samePlan,
} from "../src/chunked.js";
import { measurement } from "./helpers-chunked.js";

const plan: ChunkedPlan = { total: 30, chunkSize: 10, mode: "keepalive", headed: false };
const flat = (c: number): number => 25 + (c % 2);
const chunks = (f: (global: number) => number | null) => [0, 1, 2].map((i) => measurement(10, (c) => f(i * 10 + c)));

describe("plan and resume", () => {
  it("walks chunks in order and shortens the last one", () => {
    const s = newState({ ...plan, total: 25 });
    expect(nextChunk(s)).toEqual({ index: 1, cycles: 10 });
    const s2 = {
      ...s,
      chunks: [10, 10].map((cycles, i) => ({
        index: i + 1,
        cycles,
        file: chunkFile(i + 1),
        chromeVersion: "c",
        gitCommit: "g",
        pyrightBuild: "p",
      })),
    };
    expect(nextChunk(s2)).toEqual({ index: 3, cycles: 5 });
    expect(doneCycles(s2)).toBe(20);
    expect(isComplete(s2)).toBe(false);
    const s3 = {
      ...s2,
      chunks: [
        ...s2.chunks,
        { index: 3, cycles: 5, file: chunkFile(3), chromeVersion: "c", gitCommit: "g", pyrightBuild: "p" },
      ],
    };
    expect(nextChunk(s3)).toBeNull();
    expect(isComplete(s3)).toBe(true);
  });
  it("rejects bad plans and detects plan changes", () => {
    expect(() => newState({ ...plan, total: 0 })).toThrow();
    expect(() => newState({ ...plan, chunkSize: 1.5 })).toThrow();
    expect(samePlan(plan, { ...plan })).toBe(true);
    expect(samePlan(plan, { ...plan, chunkSize: 5 })).toBe(false);
    expect(samePlan(plan, { ...plan, total: 40 })).toBe(false);
    expect(samePlan(plan, { ...plan, headed: true })).toBe(false);
    expect(samePlan(plan, { ...plan, mode: "normal" })).toBe(false);
    expect(chunkFile(7)).toBe("chunk-007.json");
  });
  it("accepts only complete, settled, reliable chunks of the planned shape", () => {
    expect(chunkProblems(measurement(10, flat), plan, 10)).toEqual([]);
    expect(chunkProblems(measurement(10, flat, { outcome: "timeout" }), plan, 10).join()).toContain("outcome");
    expect(
      chunkProblems(measurement(10, flat, { settle: { settled: false, unreliableSamples: 0 } }), plan, 10).join(),
    ).toContain("not settled");
    expect(
      chunkProblems(measurement(10, flat, { settle: { settled: true, unreliableSamples: 2 } }), plan, 10).join(),
    ).toContain("unreliable");
    expect(
      chunkProblems(measurement(10, flat, { cleanupFailures: [{ label: "l", message: "m" }] }), plan, 10).join(),
    ).toContain("cleanup");
    expect(chunkProblems(measurement(10, flat, { headed: true }), plan, 10).join()).toContain("headed");
    expect(chunkProblems(measurement(10, flat, {}, "normal"), plan, 10).join()).toContain("mode");
    expect(chunkProblems(measurement(5, flat), plan, 10).join()).toContain("cycles");
  });
});

describe("parseState", () => {
  const rec = (i: number, cycles = 10) => ({
    index: i,
    cycles,
    file: chunkFile(i),
    chromeVersion: "c",
    gitCommit: "g",
    pyrightBuild: "p",
  });
  const good = { version: 1, plan, chunks: [rec(1), rec(2)] };
  it("accepts a well-formed state and an empty one", () => {
    expect(parseState(good).chunks).toHaveLength(2);
    expect(parseState({ version: 1, plan, chunks: [] }).chunks).toHaveLength(0);
  });
  it.each([
    ["not an object", null],
    ["wrong version", { ...good, version: 2 }],
    ["missing plan", { version: 1, chunks: [] }],
    ["bad total", { ...good, plan: { ...plan, total: 0 } }],
    ["bad headed", { ...good, plan: { ...plan, headed: "no" } }],
    ["chunks not an array", { ...good, chunks: {} }],
    ["wrong index", { ...good, chunks: [rec(2)] }],
    ["wrong index with right file", { ...good, chunks: [{ ...rec(1), index: 2 }] }],
    ["wrong cycle count", { ...good, chunks: [rec(1, 9)] }],
    ["wrong file", { ...good, chunks: [{ ...rec(1), file: "x.json" }] }],
    ["missing identity", { ...good, chunks: [{ ...rec(1), pyrightBuild: undefined }] }],
    ["chunk not an object", { ...good, chunks: [7] }],
  ])("rejects %s", (_n, raw) => {
    expect(() => parseState(raw)).toThrow();
  });
});

describe("analyzeGrowth", () => {
  it("PASS on a flat live series across chunks, with global cycle numbers", () => {
    const r = analyzeGrowth(plan, chunks(flat));
    expect(r.verdict).toBe("PASS");
    expect(r.series.map((p) => p.cycle)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(r.series[10]?.chunk).toBe(2);
    expect(r.netMb).toBeCloseTo(0, 5);
  });
  it("FAIL when net growth exceeds the bound (11 MB fails, 10 MB passes)", () => {
    const step = (d: number) => (g: number) => 25 + (g > 20 ? d : 0) + (g % 2);
    expect(analyzeGrowth(plan, chunks(step(11))).verdict).toBe("FAIL");
    expect(analyzeGrowth(plan, chunks(step(GROWTH.netBoundMb))).verdict).toBe("PASS");
  });
  it("FAIL on a strictly increasing run of 10 cycles inside one chunk, PASS at 9", () => {
    const ramp = (len: number) => (g: number) => (g > 10 && g <= 10 + len ? 25 + (g - 10) * 0.01 : 25 + (g % 2));
    const r = analyzeGrowth(plan, chunks(ramp(10)));
    expect(r.verdict).toBe("FAIL");
    expect(r.longestIncreasingRun).toBeGreaterThanOrEqual(GROWTH.maxIncreasingRun);
    expect(analyzeGrowth(plan, chunks(ramp(9))).longestIncreasingRun).toBeLessThan(GROWTH.maxIncreasingRun);
  });
  it("a flat run of equal readings is not growth (strictly greater is required)", () => {
    const r = analyzeGrowth(
      plan,
      chunks(() => 25),
    );
    expect(r.verdict).toBe("PASS");
    expect(r.longestIncreasingRun).toBe(1);
  });
  it("every chunk must match the first chunk's Chrome, harness commit and pyright build", () => {
    const mk = (over: Record<string, string>) => {
      const cs = chunks(flat);
      const m = cs[1];
      if (m === undefined) throw new Error("setup");
      cs[1] = { ...m, provenance: { ...m.provenance, ...over } };
      return analyzeGrowth(plan, cs);
    };
    for (const k of ["chromeVersion", "gitCommit", "pyrightBuild"]) {
      const r = mk({ [k]: "other" });
      expect(r.verdict).toBe("NOT_VERIFIED");
      expect(r.reasons.join()).toContain(`chunk 2: ${k}`);
    }
    expect(
      chunkProblems(measurement(10, flat), plan, 10, { chromeVersion: "143", gitCommit: "abc", pyrightBuild: "p" }),
    ).toEqual([]);
  });
  it("carries identity, unratified-parameter label and limitations in the report", () => {
    const r = analyzeGrowth(plan, chunks(flat));
    expect(r.parametersRatified).toBe(false);
    expect(r.label).toContain("founder to ratify");
    expect(r.identity).toEqual({ chromeVersion: "143", gitCommit: "abc", pyrightBuild: "p" });
    expect(r.chunkIdentities).toHaveLength(3);
    expect(r.limitations.join()).toMatch(/restarts at every chunk boundary/);
    expect(r.limitations.join()).toMatch(/within one chunk|inside one chunk/);
    expect(r.limitations.join()).toMatch(/warm-up/);
  });
  it("does not count an increase across a chunk boundary as one run", () => {
    // 5 rising cycles at the end of chunk 1 and 5 rising cycles at the start of chunk 2: runs of 5 each, not 10
    const f = (g: number) => (g >= 6 && g <= 15 ? 20 + g * 0.1 : 25 + (g % 2));
    expect(analyzeGrowth(plan, chunks(f)).longestIncreasingRun).toBeLessThan(10);
  });
  it("NOT_VERIFIED when a point is not a live measurement (never read as 0)", () => {
    const r = analyzeGrowth(
      plan,
      chunks((g) => (g === 15 ? null : flat(g))),
    );
    expect(r.verdict).toBe("NOT_VERIFIED");
    expect(r.reasons.join()).toContain("chunk 2 cycle 5");
  });
  it("NOT_VERIFIED for missing chunks, bad chunks and a mode without a live process", () => {
    expect(analyzeGrowth(plan, chunks(flat).slice(0, 2)).verdict).toBe("NOT_VERIFIED");
    const bad = chunks(flat);
    bad[1] = measurement(10, flat, { outcome: "error", error: "e" });
    expect(analyzeGrowth(plan, bad).verdict).toBe("NOT_VERIFIED");
    const normal = [0, 1, 2].map(() => measurement(10, flat, {}, "normal"));
    const r = analyzeGrowth({ ...plan, mode: "normal" }, normal);
    expect(r.verdict).toBe("NOT_VERIFIED");
    expect(r.reasons.join()).toContain("no live extension process");
  });
  it("NOT_VERIFIED when there are too few cycles for head and tail blocks", () => {
    const small: ChunkedPlan = { ...plan, total: 10 };
    expect(analyzeGrowth(small, [measurement(10, flat)]).verdict).toBe("NOT_VERIFIED");
  });
});
