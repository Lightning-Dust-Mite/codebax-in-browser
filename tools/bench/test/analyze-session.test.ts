import { describe, expect, it, vi } from "vitest";
import { runAnalyze } from "../src/analyze-session.js";
import { parseSampleOnceArgs } from "../src/sample-once.js";
import { sessionOf } from "./helpers-session.js";

describe("runAnalyze", () => {
  const good = JSON.stringify(sessionOf(100, (n) => 50 + (n % 2)));
  it("writes the report and exits 0, whatever the verdict", () => {
    const write = vi.fn();
    expect(runAnalyze(["s.json", "--out", "g.json"], () => good, write)).toBe(0);
    const [path, body] = write.mock.calls[0] as [string, string];
    expect(path).toBe("g.json");
    expect(JSON.parse(body)).toMatchObject({
      parametersRatified: false,
      verdict: "PASS",
      primarySeries: ["tree@pre", "ext@post_+0s"],
    });
  });
  it("exits 2 on an invalid file, an unknown series or a missing argument", () => {
    const write = vi.fn();
    expect(runAnalyze(["s.json"], () => "{}", write)).toBe(2);
    expect(runAnalyze(["s.json", "--series", "nope"], () => good, write)).toBe(2);
    expect(runAnalyze([], () => good, write)).toBe(2);
    expect(runAnalyze(["s.json"], () => "not json", write)).toBe(2);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("parseSampleOnceArgs", () => {
  it("parses a valid command line", () => {
    expect(parseSampleOnceArgs(["--pid", "1234", "--name", "pre", "--cycle", "3"])).toEqual({
      pid: 1234,
      name: "pre",
      cycle: 3,
    });
  });
  it("rejects bad pids, missing names and negative cycles", () => {
    expect(() => parseSampleOnceArgs(["--pid", "1", "--name", "x"])).toThrow();
    expect(() => parseSampleOnceArgs(["--pid", "abc", "--name", "x"])).toThrow();
    expect(() => parseSampleOnceArgs(["--pid", "20"])).toThrow();
    expect(() => parseSampleOnceArgs(["--pid", "20", "--name", "x", "--cycle", "-1"])).toThrow();
  });
});
