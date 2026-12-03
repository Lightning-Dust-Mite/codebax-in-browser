// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { FIXTURES, type FixtureName, loadFixture, readReadme, textNodeWith } from "../../tests/github-fixtures";
import { SEL } from "../githubDom";
import { type CaretResolver, hitTestCaret, hitTestPoint } from "./domHit";

/** Selectors the fixtures must still match. The message is what a maintainer reads when GitHub-shaped markup drifts. */
function missingSelectors(doc: Document): string[] {
  return Object.entries(SEL)
    .filter(([, selector]) => doc.querySelector(selector) === null)
    .map(([name, selector]) => `${name} (${selector})`);
}

describe("fixture/selector consistency (not a live-GitHub contract: V4 NOT_VERIFIED)", () => {
  it("the healthy fixture still matches every selector the code depends on", () => {
    const missing = missingSelectors(loadFixture("blob-python.html"));
    expect(
      missing,
      `Fixture/selector mismatch: fixture blob-python.html no longer matches required selector(s): ${missing.join(", ")}. ` +
        "Update src/githubDom.ts and tests/fixtures/github/README.md together, then re-verify against a real page.",
    ).toEqual([]);
  });
  it.each([
    ["drift-renamed-classes.html", "region"],
    ["drift-missing-cursor-area.html", "cursorArea"],
    ["drift-renamed-line-wrapper.html", "lineContents"],
  ] as const)("negative control: %s is reported as missing %s", (fixture, name) => {
    expect(missingSelectors(loadFixture(fixture)).join()).toContain(name);
  });
  it("the README lists every selector and attribute the code depends on", () => {
    const readme = readReadme();
    for (const selector of Object.values(SEL)) expect(readme, selector).toContain(selector);
    for (const needle of ["data-line-number", "data-code-text", "pl-c", "NOT captured from github.com"])
      expect(readme).toContain(needle);
  });
  it("every fixture is listed in the README", () => {
    const readme = readReadme();
    for (const f of FIXTURES) expect(readme).toContain(f);
  });
});

describe("hitTestCaret on the healthy fixture", () => {
  const doc = () => loadFixture("blob-python.html");
  const line = (d: Document, n: number): Element =>
    d.querySelector(`[data-line-number="${n}"].react-file-line`) as Element;

  it("finds the token inside a token span", () => {
    const d = doc();
    const node = textNodeWith(line(d, 2), "total");
    expect(hitTestCaret(d, { node, offset: 2 })).toEqual({ kind: "token", line: 2, start: 4, end: 9, text: "total" });
  });
  it("finds a plain (unwrapped) identifier, with the caret at the start, middle and end of the word", () => {
    const d = doc();
    const node = textNodeWith(line(d, 3), " helper(items) + "); // text node between spans
    const base = (node.textContent ?? "").indexOf("helper");
    for (const offset of [base, base + 3, base + 6])
      expect(hitTestCaret(d, { node, offset })).toEqual({ kind: "token", line: 3, start: 11, end: 17, text: "helper" });
  });
  it("accepts an element caret (child index) too", () => {
    const d = doc();
    const l = line(d, 2);
    // children: span(def), " ", span(total), "(", span(items), "):" -> offset 3 is just before "(": end of "total"
    expect(hitTestCaret(d, { node: l, offset: 3 })).toEqual({
      kind: "token",
      line: 2,
      start: 4,
      end: 9,
      text: "total",
    });
  });
  it("returns no-token for punctuation, whitespace and numeric literals", () => {
    const d = doc();
    expect(hitTestCaret(d, { node: textNodeWith(line(d, 2), "):"), offset: 1 })).toEqual({ kind: "no-token" });
    expect(hitTestCaret(d, { node: textNodeWith(line(d, 3), "    "), offset: 2 })).toEqual({ kind: "no-token" });
    expect(hitTestCaret(d, { node: textNodeWith(line(d, 3), "42"), offset: 1 })).toEqual({ kind: "no-token" });
  });
  it("refuses a token inside a comment with a typed unsupported-dom result", () => {
    const d = doc();
    expect(hitTestCaret(d, { node: textNodeWith(line(d, 1), "compute"), offset: 3 })).toEqual({
      kind: "unsupported-dom",
      reason: "comment",
    });
    expect(hitTestCaret(d, { node: textNodeWith(line(d, 3), "# see helper"), offset: 8 })).toEqual({
      kind: "unsupported-dom",
      reason: "comment",
    });
  });
  it("treats a caret outside the code lines as an ordinary page, not as drift", () => {
    const d = doc();
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "o/r"), offset: 0 })).toEqual({ kind: "no-token" });
  });
  it("the planted SHA in an href/data attribute is never part of any result", () => {
    const d = doc();
    const hit = hitTestCaret(d, { node: textNodeWith(line(d, 3), " helper(items) + "), offset: 3 });
    expect(JSON.stringify(hit)).not.toMatch(/[0-9a-f]{40}/);
  });
});

describe("hitTestCaret degrades to unsupported-dom on drift (no throw, no guess)", () => {
  const cases: [FixtureName, string, string][] = [
    ["drift-renamed-classes.html", "total", "no-code-view"],
    ["drift-missing-cursor-area.html", "total", "no-code-view"],
    ["drift-renamed-line-wrapper.html", "total", "no-line"],
  ];
  it.each(cases)("%s", (fixture, needle, reason) => {
    const d = loadFixture(fixture);
    const node = textNodeWith(d.body, needle);
    expect(hitTestCaret(d, { node, offset: 2 })).toEqual({ kind: "unsupported-dom", reason });
  });
  it("a missing or non-numeric data-line-number is refused", () => {
    for (const value of [null, "", "abc", "0", "-1", "1.5"]) {
      const d = loadFixture("blob-python.html");
      const l = d.querySelector('[data-line-number="2"].react-file-line') as Element;
      const node = textNodeWith(l, "total");
      if (value === null) l.removeAttribute("data-line-number");
      else l.setAttribute("data-line-number", value);
      const hit = hitTestCaret(d, { node, offset: 1 });
      // a removed attribute no longer matches the line selector at all; any other bad value is a bad number
      expect(hit).toEqual({ kind: "unsupported-dom", reason: value === null ? "no-line" : "bad-line-number" });
    }
  });
  it("a data-code-text that disagrees with the rendered text is refused (text-mismatch)", () => {
    const d = loadFixture("blob-python.html");
    const l = d.querySelector('[data-line-number="2"].react-file-line') as Element;
    l.setAttribute("data-code-text", "def something_else(items):");
    expect(hitTestCaret(d, { node: textNodeWith(l, "total"), offset: 1 })).toEqual({
      kind: "unsupported-dom",
      reason: "text-mismatch",
    });
  });
  it("a caret in a detached node never throws", () => {
    const d = loadFixture("blob-python.html");
    const orphan = d.createTextNode("floating");
    expect(hitTestCaret(d, { node: orphan, offset: 0 })).toEqual({ kind: "no-token" });
  });
});

describe("hitTestPoint (layout behind CaretResolver)", () => {
  it("asks the resolver for the point and tests the caret it returns", () => {
    const d = loadFixture("blob-python.html");
    const node = textNodeWith(d.querySelector("#LC2") as Element, "total");
    const calls: [number, number][] = [];
    const resolver: CaretResolver = {
      caretAt: (x, y) => {
        calls.push([x, y]);
        return { node, offset: 1 };
      },
    };
    expect(hitTestPoint(d, resolver, 10, 20)).toMatchObject({ kind: "token", text: "total", line: 2 });
    expect(calls).toEqual([[10, 20]]);
  });
  it("no caret or a throwing resolver is no-token", () => {
    const d = loadFixture("blob-python.html");
    expect(hitTestPoint(d, { caretAt: () => null }, 0, 0)).toEqual({ kind: "no-token" });
    expect(
      hitTestPoint(
        d,
        {
          caretAt: () => {
            throw new Error("boom");
          },
        },
        0,
        0,
      ),
    ).toEqual({ kind: "no-token" });
  });
});
