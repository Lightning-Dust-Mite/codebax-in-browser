import { describe, expect, it } from "vitest";
import {
  BUDGET_GZ_BYTES,
  evaluateOffscreenSize,
  OFFSCREEN_BUDGET_GZ_BYTES,
  OFFSCREEN_BUDGET_RAW_BYTES,
} from "./size-gate.ts";

const script = (raw: number, gz: number, path = "chunks/offscreen-x.js") => ({ path, raw, gz });

describe("evaluateOffscreenSize", () => {
  it("accepts the measured bundle (3,986,456 B raw, 1,326,964 B gzip) with headroom", () => {
    const r = evaluateOffscreenSize([script(3_986_456, 1_326_964)]);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.lines.at(-1)).toContain("1326964 B gzip");
  });

  it("fails when either the gzip or the raw size is over its budget, naming the budget", () => {
    expect(evaluateOffscreenSize([script(1, OFFSCREEN_BUDGET_GZ_BYTES + 1)]).errors).toEqual([
      `offscreen scripts ${OFFSCREEN_BUDGET_GZ_BYTES + 1} B gzip exceed the ${OFFSCREEN_BUDGET_GZ_BYTES} B budget`,
    ]);
    expect(evaluateOffscreenSize([script(OFFSCREEN_BUDGET_RAW_BYTES + 1, 1)]).errors).toEqual([
      `offscreen scripts ${OFFSCREEN_BUDGET_RAW_BYTES + 1} B raw exceed the ${OFFSCREEN_BUDGET_RAW_BYTES} B budget`,
    ]);
  });

  it("sums every script the document loads", () => {
    const half = OFFSCREEN_BUDGET_GZ_BYTES / 2 + 1;
    expect(evaluateOffscreenSize([script(1, half, "a.js"), script(1, half, "b.js")]).ok).toBe(false);
  });

  it("fails closed when there is nothing to measure", () => {
    expect(evaluateOffscreenSize([]).ok).toBe(false);
  });

  it("does not touch the content-script budget (5 KiB bootstrap)", () => {
    expect(BUDGET_GZ_BYTES).toBe(5 * 1024);
  });
});
