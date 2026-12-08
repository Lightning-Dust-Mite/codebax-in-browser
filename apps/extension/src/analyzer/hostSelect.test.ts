import { describe, expect, it, vi } from "vitest";
import { selectAnalyzerHost } from "./hostSelect";

const fn = (): (() => Promise<void>) => vi.fn(async () => undefined);

describe("selectAnalyzerHost", () => {
  it("picks offscreen when createDocument and getContexts are both functions, and calls neither", async () => {
    const createDocument = vi.fn(async () => undefined);
    const getContexts = vi.fn(async () => [] as unknown[]);
    const choice = selectAnalyzerHost({ offscreen: { createDocument }, runtime: { getContexts } });
    expect(choice.kind).toBe("offscreen");
    expect(createDocument).not.toHaveBeenCalled();
    expect(getContexts).not.toHaveBeenCalled();
    if (choice.kind === "offscreen") expect(await choice.api.hasDocument()).toBe(false);
    expect(getContexts).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no offscreen namespace", { runtime: { getContexts: fn() } }],
    ["offscreen without getContexts", { offscreen: { createDocument: fn() }, runtime: {} }],
    ["offscreen with no runtime", { offscreen: { createDocument: fn() } }],
    ["getContexts without createDocument", { offscreen: {}, runtime: { getContexts: fn() } }],
    ["createDocument is not a function", { offscreen: { createDocument: 1 }, runtime: { getContexts: fn() } }],
    ["getContexts is not a function", { offscreen: { createDocument: fn() }, runtime: { getContexts: "yes" } }],
    ["offscreen is not an object", { offscreen: "yes", runtime: { getContexts: fn() } }],
    ["nothing at all", {}],
  ])("is none for %s", (_name, g) => {
    expect(selectAnalyzerHost(g)).toEqual({ kind: "none" });
  });
});
