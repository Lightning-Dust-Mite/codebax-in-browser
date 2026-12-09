import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ChunkRunner, runChunked } from "../src/chunk-runner.js";
import { measurement } from "./helpers-chunked.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "chunked-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const argv = (extra: string[] = []) => [
  "--dir",
  dir,
  "--chrome",
  "c",
  "--pyright",
  "p",
  "--total",
  "30",
  "--chunk-size",
  "10",
  ...extra,
];
const arg = (a: readonly string[], f: string): string => a[a.indexOf(f) + 1] ?? "";
/** Fake run-v2: writes a valid flat chunk file for the requested cycles and records the calls. */
const fake =
  (calls: string[][], status = 0, write = true): ChunkRunner =>
  (a) => {
    calls.push([...a]);
    if (write)
      fs.writeFileSync(arg(a, "--out"), JSON.stringify(measurement(Number(arg(a, "--cycles")), (c) => 25 + (c % 2))));
    return status;
  };
const state = () =>
  JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")) as { chunks: { index: number }[] };

describe("runChunked", () => {
  it("runs one chunk per invocation and resumes the next, writing growth.json when complete", () => {
    const calls: string[][] = [];
    expect(runChunked(argv(), {}, fake(calls))).toBe(0);
    expect(calls).toHaveLength(1);
    expect(state().chunks.map((c) => c.index)).toEqual([1]);
    expect(runChunked(argv(), {}, fake(calls))).toBe(0);
    expect(runChunked(argv(), {}, fake(calls))).toBe(0);
    expect(state().chunks.map((c) => c.index)).toEqual([1, 2, 3]);
    const g = JSON.parse(fs.readFileSync(path.join(dir, "growth.json"), "utf8")) as { verdict: string };
    expect(g.verdict).toBe("PASS");
    expect(runChunked(argv(), {}, fake(calls))).toBe(0);
    expect(calls).toHaveLength(3); // nothing left to run
  });
  it("honours --max-chunks", () => {
    const calls: string[][] = [];
    runChunked(argv(["--max-chunks", "2"]), {}, fake(calls));
    expect(calls).toHaveLength(2);
    expect(state().chunks).toHaveLength(2);
  });
  it("passes the plan through to the measurement process", () => {
    const calls: string[][] = [];
    runChunked(argv(["--mode", "keepalive", "--headed"]), {}, fake(calls));
    const a = calls[0] ?? [];
    expect(arg(a, "--mode")).toBe("keepalive");
    expect(arg(a, "--cycles")).toBe("10");
    expect(a).toContain("--headed");
  });
  it("records nothing and returns 1 when the chunk fails, then retries the same chunk", () => {
    const calls: string[][] = [];
    expect(runChunked(argv(), {}, fake(calls, 1, false))).toBe(1);
    expect(fs.existsSync(path.join(dir, "state.json"))).toBe(false);
    expect(runChunked(argv(), {}, fake(calls))).toBe(0);
    expect(state().chunks.map((c) => c.index)).toEqual([1]);
  });
  it("returns 1 and records nothing when the process exits non-zero even though it wrote a valid file", () => {
    expect(runChunked(argv(), {}, fake([], 3, true))).toBe(1);
    expect(fs.existsSync(path.join(dir, "state.json"))).toBe(false);
  });
  it("rejects an invalid chunk file even when the process exited 0, keeping the bad file", () => {
    const bad: ChunkRunner = (a) => {
      fs.writeFileSync(arg(a, "--out"), JSON.stringify(measurement(10, () => 25, { outcome: "timeout" })));
      return 0;
    };
    expect(runChunked(argv(), {}, bad)).toBe(1);
    expect(fs.existsSync(path.join(dir, "state.json"))).toBe(false);
  });
  it("adopts an existing valid chunk file instead of re-running it (crash recovery)", () => {
    const calls: string[][] = [];
    fs.writeFileSync(path.join(dir, "chunk-001.json"), JSON.stringify(measurement(10, (c) => 25 + (c % 2))));
    runChunked(argv(), {}, fake(calls));
    expect(calls).toHaveLength(1);
    expect(arg(calls[0] ?? [], "--out")).toContain("chunk-002.json");
    expect(state().chunks.map((c) => c.index)).toEqual([1, 2]);
  });
  it("moves a rejected leftover chunk aside rather than overwriting it", () => {
    const calls: string[][] = [];
    fs.writeFileSync(path.join(dir, "chunk-001.json"), "not json");
    runChunked(argv(), {}, fake(calls));
    expect(fs.readdirSync(dir).some((f) => f.startsWith("chunk-001.json.rejected-"))).toBe(true);
  });
  it("refuses to resume with a different plan", () => {
    runChunked(argv(), {}, fake([]));
    const other = ["--dir", dir, "--chrome", "c", "--pyright", "p", "--total", "30", "--chunk-size", "5"];
    expect(() => runChunked(other, {}, fake([]))).toThrow(/differs/);
  });
});
