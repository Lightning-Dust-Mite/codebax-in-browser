// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { loadFixture } from "../../tests/github-fixtures";
import { scrollToLine } from "./scroll";

// MOCK/UNIT ONLY (happy-dom): says nothing about real scrolling in GitHub's virtualised view.

function page() {
  const d = loadFixture("blob-python.html");
  const calls: [string, unknown][] = [];
  for (const el of Array.from(d.querySelectorAll("[data-line-number]")))
    el.scrollIntoView = vi.fn((arg) => {
      calls.push([el.getAttribute("data-line-number") ?? "", arg]);
    });
  return { d, calls };
}

describe("scrollToLine", () => {
  it("scrolls exactly the rendered line to the centre and reports it", () => {
    const { d, calls } = page();
    expect(scrollToLine(d, 2)).toBe(true);
    expect(calls).toEqual([["2", { block: "center" }]]);
  });

  it("does nothing for a line that is not rendered or not a positive safe integer", () => {
    const { d, calls } = page();
    for (const line of [9999, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])
      expect(scrollToLine(d, line)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("never builds a selector from anything but a validated integer", () => {
    const { d } = page();
    expect(scrollToLine(d, '2"] , body[x="' as unknown as number)).toBe(false);
  });

  it("changes neither the address nor the history", () => {
    const { d } = page();
    const before = [location.href, history.length];
    scrollToLine(d, 2);
    expect([location.href, history.length]).toEqual(before);
  });
});
