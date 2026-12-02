import { describe, expect, it } from "vitest";
import { Disposer } from "../src/disposer.js";

describe("Disposer", () => {
  it("runs in LIFO order and continues after a failure, returning it", async () => {
    const log: string[] = [];
    const d = new Disposer();
    d.add("first", () => void log.push("first"));
    d.add("bad", () => {
      throw new Error("x");
    });
    d.add("last", async () => void log.push("last"));
    const failures = await d.disposeAll();
    expect(log).toEqual(["last", "first"]);
    expect(failures.map((f) => f.label)).toEqual(["bad"]);
  });
  it("runs each disposer at most once", async () => {
    const d = new Disposer();
    let n = 0;
    d.add("a", () => {
      n += 1;
    });
    await d.disposeAll();
    await d.disposeAll();
    expect(n).toBe(1);
  });
});
