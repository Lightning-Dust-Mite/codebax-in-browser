// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { loadFixture, textNodeWith } from "../tests/github-fixtures";
import { isCodeRegionTarget } from "./githubDom";

describe("isCodeRegionTarget", () => {
  it("is true inside the code lines and for the hidden cursor textarea", () => {
    const d = loadFixture("blob-python.html");
    expect(isCodeRegionTarget(d.querySelector("#LC2"))).toBe(true);
    expect(isCodeRegionTarget(d.querySelector(".pl-en"))).toBe(true);
    expect(isCodeRegionTarget(d.querySelector("#read-only-cursor-text-area"))).toBe(true);
  });
  it("is false outside the code lines", () => {
    const d = loadFixture("blob-python.html");
    expect(isCodeRegionTarget(d.querySelector("#header-link"))).toBe(false);
    expect(isCodeRegionTarget(d.body)).toBe(false);
  });
  it("is false for non-elements and null", () => {
    const d = loadFixture("blob-python.html");
    expect(isCodeRegionTarget(textNodeWith(d.body, "total"))).toBe(false);
    expect(isCodeRegionTarget(null)).toBe(false);
    expect(isCodeRegionTarget(undefined)).toBe(false);
    expect(isCodeRegionTarget("div")).toBe(false);
    expect(isCodeRegionTarget({})).toBe(false);
  });
  it("is false on a drifted page where the region is renamed", () => {
    const d = loadFixture("drift-renamed-classes.html");
    expect(isCodeRegionTarget(d.querySelector("#LC2"))).toBe(false);
  });
});
