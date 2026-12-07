// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { FIXTURES, type FixtureName, loadFixture, readReadme, textNodeWith } from "../../tests/github-fixtures";
import { SEL } from "../githubDom";
import { type CaretResolver, hitTestCaret, hitTestPoint } from "./domHit";
import { scrollToLine } from "./scroll";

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
  ];
  it.each(cases)("%s", (fixture, needle, reason) => {
    const d = loadFixture(fixture);
    const node = textNodeWith(d.body, needle);
    expect(hitTestCaret(d, { node, offset: 2 })).toEqual({ kind: "unsupported-dom", reason });
  });
  it("a non-numeric data-line-number is refused, and so is a row with neither a number nor an id", () => {
    for (const value of ["", "abc", "0", "-1", "1.5", "007"]) {
      const d = loadFixture("blob-python.html");
      const l = d.querySelector('[data-line-number="2"].react-file-line') as Element;
      const node = textNodeWith(l, "total");
      l.setAttribute("data-line-number", value);
      expect(hitTestCaret(d, { node, offset: 1 })).toEqual({ kind: "unsupported-dom", reason: "bad-line-number" });
    }
    const d = loadFixture("blob-python.html");
    const l = d.querySelector('[data-line-number="2"].react-file-line') as Element;
    const node = textNodeWith(l, "total");
    l.removeAttribute("data-line-number");
    l.removeAttribute("id");
    expect(hitTestCaret(d, { node, offset: 1 })).toEqual({ kind: "unsupported-dom", reason: "bad-line-number" });
  });
  it("a data-line-number that disagrees with the row's own id is refused, never resolved to either", () => {
    const d = loadFixture("blob-python.html");
    const l = d.querySelector("#LC2") as Element;
    l.setAttribute("data-line-number", "3");
    expect(hitTestCaret(d, { node: textNodeWith(l, "total"), offset: 1 })).toEqual({
      kind: "unsupported-dom",
      reason: "bad-line-number",
    });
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

describe("live github.com markup (CIB-27: hydrated rows carry no data-line-number and no wrapper)", () => {
  it("the hydrated fixture matches the row selector, has no data-line-number on any row, and keeps it only on the gutter", () => {
    const d = loadFixture("blob-live-hydrated.html");
    expect(d.querySelectorAll(SEL.row).length).toBe(4);
    expect(d.querySelectorAll(`${SEL.row}[data-line-number]`).length).toBe(0);
    expect(d.querySelectorAll(".react-code-line-contents").length).toBe(0);
    expect(d.querySelectorAll(".react-line-number[data-line-number]").length).toBe(4);
  });
  it("resolves a token on a hydrated row from its id, with the right line and column", () => {
    const d = loadFixture("blob-live-hydrated.html");
    const row = d.querySelector("#LC4") as Element;
    const node = textNodeWith(row, "supportsRequestStreams");
    const col = (node.textContent ?? "").indexOf("supports");
    expect(hitTestCaret(d, { node, offset: col + 3 })).toEqual({
      kind: "token",
      line: 4,
      start: (row.textContent ?? "").indexOf("supportsRequestStreams"),
      end: (row.textContent ?? "").indexOf("supportsRequestStreams") + "supportsRequestStreams".length,
      text: "supportsRequestStreams",
    });
  });
  it("never takes the line number from the gutter: a hydrated row with a bad id is refused", () => {
    const d = loadFixture("blob-live-hydrated.html");
    const row = d.querySelector("#LC4") as Element;
    const node = textNodeWith(row, "supportsRequestStreams");
    for (const id of ["LC0", "LCx", "lc4", "LC04", ""]) {
      row.setAttribute("id", id);
      expect(hitTestCaret(d, { node, offset: 3 })).toEqual({ kind: "unsupported-dom", reason: "bad-line-number" });
    }
  });
  it("a row nested in another row is ambiguous and refused", () => {
    const d = loadFixture("blob-live-hydrated.html");
    const outer = d.querySelector("#LC1") as Element;
    const inner = d.querySelector("#LC2") as Element;
    outer.appendChild(inner);
    expect(hitTestCaret(d, { node: textNodeWith(inner, "import"), offset: 1 })).toEqual({
      kind: "unsupported-dom",
      reason: "bad-line-number",
    });
  });
  it("the captured server-rendered shape (data-line-number inside a wrapper) still resolves once the cursor area exists", () => {
    const d = loadFixture("blob-live-ssr.html");
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "supportsRequestStreams"), offset: 2 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view", // the server HTML has no #read-only-cursor-text-area: the client adds it
    });
    const ta = d.createElement("textarea");
    ta.id = "read-only-cursor-text-area";
    d.body.prepend(ta);
    const hit = hitTestCaret(d, { node: textNodeWith(d.body, "supportsRequestStreams"), offset: 2 });
    expect(hit).toMatchObject({ kind: "token", line: 4, text: "supportsRequestStreams" });
  });
  it("the old wrapper-renamed fixture is no longer drift: rows do not need the wrapper", () => {
    const d = loadFixture("drift-renamed-line-wrapper.html");
    expect(
      hitTestCaret(d, { node: textNodeWith(d.querySelector("#LC2") as Element, "total"), offset: 2 }),
    ).toMatchObject({
      kind: "token",
      line: 2,
    });
  });
  it("scrollToLine finds a hydrated row by its id (never the gutter) and says false for a line that is not rendered", () => {
    const d = loadFixture("blob-live-hydrated.html");
    const scrolled: string[] = [];
    for (const el of Array.from(d.querySelectorAll(".react-file-line, .react-line-number")))
      el.scrollIntoView = () => scrolled.push(el.id || `gutter${el.getAttribute("data-line-number")}`);
    expect(scrollToLine(d, 3)).toBe(true);
    expect(scrolled).toEqual(["LC3"]);
    expect(scrollToLine(d, 5)).toBe(false);
    expect(scrollToLine(d, 0)).toBe(false);
  });

  it("M2: a second .react-code-lines region (another file's snippet) makes the page ambiguous: nothing resolves, nothing scrolls", () => {
    const d = loadFixture("blob-live-hydrated.html");
    const other = d.createElement("div");
    other.className = "react-code-lines";
    other.innerHTML = '<div id="LC2" class="react-code-text react-file-line html-div">other file line</div>';
    d.body.appendChild(other);
    const row = d.querySelector("#LC4") as Element;
    expect(hitTestCaret(d, { node: textNodeWith(row, "supportsRequestStreams"), offset: 3 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view",
    });
    expect(hitTestCaret(d, { node: textNodeWith(other, "other"), offset: 1 })).toEqual({
      kind: "unsupported-dom",
      reason: "no-code-view",
    });
    expect(scrollToLine(d, 2)).toBe(false);
    expect(scrollToLine(d, 4)).toBe(false);
  });
  it("M1: a row holding hidden or aria-hidden content is refused as a text mismatch", () => {
    for (const attr of ["hidden", 'aria-hidden="true"']) {
      const d = loadFixture("blob-live-hydrated.html");
      const row = d.querySelector("#LC4") as Element;
      row.insertAdjacentHTML("beforeend", `<span ${attr}>decoy</span>`);
      expect(hitTestCaret(d, { node: textNodeWith(row, "supportsRequestStreams"), offset: 3 })).toEqual({
        kind: "unsupported-dom",
        reason: "text-mismatch",
      });
    }
  });
  it("L2: ids that are not exactly LC<digits> never resolve (whitespace, 10 digits, huge, case)", () => {
    for (const id of ["LC4 ", " LC4", "LC4\n", "LC1234567890", "LC999999999999", "Lc4", "LC-4", "LC4x"]) {
      const d = loadFixture("blob-live-hydrated.html");
      const row = d.querySelector("#LC4") as Element;
      row.setAttribute("id", id);
      expect(hitTestCaret(d, { node: textNodeWith(row, "supportsRequestStreams"), offset: 3 })).toEqual({
        kind: "unsupported-dom",
        reason: "bad-line-number",
      });
    }
    const d = loadFixture("blob-live-hydrated.html");
    const row = d.querySelector("#LC4") as Element;
    row.setAttribute("id", "LC999999999"); // nine digits is the largest accepted shape
    expect(hitTestCaret(d, { node: textNodeWith(row, "supportsRequestStreams"), offset: 3 })).toMatchObject({
      kind: "token",
      line: 999999999,
    });
  });
  it("L2: scrollToLine refuses duplicate rows for one number, a mismatched row and a row nested in another row", () => {
    const dup = loadFixture("blob-live-hydrated.html");
    const clone = (dup.querySelector("#LC3") as Element).cloneNode(true) as Element;
    (dup.querySelector(".react-code-lines") as Element).appendChild(clone);
    expect(scrollToLine(dup, 3)).toBe(false);
    const mismatch = loadFixture("blob-live-hydrated.html");
    (mismatch.querySelector("#LC3") as Element).setAttribute("data-line-number", "4");
    expect(scrollToLine(mismatch, 3)).toBe(false);
    expect(scrollToLine(mismatch, 4)).toBe(true); // LC4 itself is still the only well-formed row for 4
    const nested = loadFixture("blob-live-hydrated.html");
    (nested.querySelector("#LC1") as Element).appendChild(nested.querySelector("#LC2") as Element);
    expect(scrollToLine(nested, 2)).toBe(false);
  });
});

// CIB-85: on live github.com a TEXTAREA#read-only-cursor-text-area overlays the code and is what caretPositionFromPoint returns
// (LIVE-REPORT.md: [TEXTAREA, 177]). Its value is the file text, so the caret offset names a (line, column) of the file.
describe("hitTestCaret through the overlay textarea (live github.com)", () => {
  function overlayDoc(): { d: Document; area: HTMLTextAreaElement; rows: string[] } {
    const d = loadFixture("blob-live-hydrated.html");
    const area = d.querySelector(SEL.cursorArea) as HTMLTextAreaElement;
    // a blank row renders as a lone "\n" on live github.com; the textarea line is empty
    const rows = [...d.querySelectorAll(SEL.row)].map((r) => (r.textContent === "\n" ? "" : (r.textContent ?? "")));
    area.value = rows.join("\n");
    return { d, area, rows };
  }
  const offsetOf = (rows: string[], line: number, col: number): number =>
    rows.slice(0, line - 1).reduce((s, r) => s + r.length + 1, 0) + col;

  it("resolves a token from a textarea caret offset", () => {
    const { d, area, rows } = overlayDoc();
    const col = rows[3]?.indexOf("supportsRequestStreams") ?? -1;
    expect(col).toBeGreaterThan(-1);
    for (const inside of [0, 5, 22]) {
      expect(hitTestCaret(d, { node: area, offset: offsetOf(rows, 4, col + inside) })).toEqual({
        kind: "token",
        line: 4,
        start: col,
        end: col + "supportsRequestStreams".length,
        text: "supportsRequestStreams",
      });
    }
  });
  it("agrees with the text-node path for the same character", () => {
    const { d, area, rows } = overlayDoc();
    const col = (rows[3] ?? "").indexOf("supportsRequestStreams") + 3;
    const viaNode = hitTestCaret(d, {
      node: textNodeWith(d.querySelector("#LC4") as Element, "supportsRequestStreams"),
      offset: 3,
    });
    expect(hitTestCaret(d, { node: area, offset: offsetOf(rows, 4, col) })).toEqual(viaNode);
  });
  it("still refuses punctuation and an offset outside the file", () => {
    const { d, area, rows } = overlayDoc();
    const eq = (rows[3] ?? "").indexOf("=");
    expect(eq).toBeGreaterThan(-1);
    expect(hitTestCaret(d, { node: area, offset: offsetOf(rows, 4, eq) })).toEqual({ kind: "no-token" });
    // CIB-88: an offset outside the file is a genuinely unreadable gesture, not "no name here": it must not look like a plain miss.
    expect(hitTestCaret(d, { node: area, offset: 10_000 })).toEqual({ kind: "unsupported-dom", reason: "no-line" });
  });
  it("fails closed when the textarea text and the rendered row disagree", () => {
    const { d, area, rows } = overlayDoc();
    area.value = area.value.replace("supportsRequestStreams", "somethingElseEntirely");
    const col = (rows[3] ?? "").indexOf("supportsRequestStreams") + 2;
    expect(hitTestCaret(d, { node: area, offset: offsetOf(rows, 4, col) })).toEqual({
      kind: "unsupported-dom",
      reason: "text-mismatch",
    });
  });
  it("ignores any other textarea", () => {
    const { d, rows } = overlayDoc();
    const other = d.createElement("textarea");
    other.value = rows.join("\n");
    d.body.appendChild(other);
    expect(hitTestCaret(d, { node: other, offset: offsetOf(rows, 4, 14) })).toEqual({ kind: "no-token" });
  });
});

// CIB-88 (review follow-ups of CIB-85 and the string rule of ADR-0004: keywords, strings and comments never navigate).
function miniDoc(lines: string[], value: string = lines.join("\n"), rowHtml?: (line: string, n: number) => string) {
  const html = lines
    .map(
      (l, i) =>
        `<div id="LC${i + 1}" class="react-code-text react-file-line html-div">${rowHtml ? rowHtml(l, i + 1) : l === "" ? "\n" : l}</div>`,
    )
    .join("");
  document.body.innerHTML = `<textarea id="read-only-cursor-text-area"></textarea><div class="react-code-lines">${html}</div>`;
  const area = document.querySelector(SEL.cursorArea) as HTMLTextAreaElement;
  area.value = value;
  return { d: document, area };
}
const offsetIn = (lines: string[], line: number, col: number): number =>
  lines.slice(0, line - 1).reduce((s, r) => s + r.length + 1, 0) + col;

describe("overlay caret: identity and line-count guards (CIB-88)", () => {
  it("only a TEXTAREA is the overlay: another element with that id is never read through its .value", () => {
    const lines = ["alpha beta", "gamma delta"];
    const { d } = miniDoc(lines);
    const fake = d.createElement("div");
    fake.id = "decoy";
    (fake as unknown as { value: string }).value = lines.join("\n");
    d.body.append(fake);
    d.querySelector(SEL.cursorArea)?.remove();
    fake.id = "read-only-cursor-text-area";
    expect(hitTestCaret(d, { node: fake, offset: offsetIn(lines, 2, 2) })).toEqual({ kind: "no-token" });
  });
  it("a windowed textarea (fewer lines than the highest rendered row) fails closed instead of naming the wrong line", () => {
    // Rows 2..4 are rendered (row 1 is virtualised away) and the textarea holds only that window, so its line 2 is really line 3.
    const rows = ["", "foo", "foo", "tail"];
    const { d, area } = miniDoc(rows, "foo\nfoo\ntail");
    d.querySelector("#LC1")?.remove();
    expect(area.value.split("\n")).toHaveLength(3);
    expect(hitTestCaret(d, { node: area, offset: 5 })).toEqual({ kind: "unsupported-dom", reason: "text-mismatch" });
  });
  it("when every row is rendered the textarea must have exactly that many lines (one trailing newline allowed)", () => {
    const lines = ["alpha beta", "gamma delta"];
    const ok = miniDoc(lines, `${lines.join("\n")}\n`);
    expect(hitTestCaret(ok.d, { node: ok.area, offset: offsetIn(lines, 2, 2) })).toMatchObject({
      kind: "token",
      line: 2,
      text: "gamma",
    });
    const extra = miniDoc(lines, `${lines.join("\n")}\nmore\nlines`);
    expect(hitTestCaret(extra.d, { node: extra.area, offset: offsetIn(lines, 2, 2) })).toEqual({
      kind: "unsupported-dom",
      reason: "text-mismatch",
    });
  });
});

describe("overlay caret: offsets the live view can produce (CIB-88 missing coverage)", () => {
  it("a caret at the very end of a line resolves the word before it", () => {
    const lines = ["let value", "next"];
    const { d, area } = miniDoc(lines);
    expect(hitTestCaret(d, { node: area, offset: offsetIn(lines, 1, 9) })).toEqual({
      kind: "token",
      line: 1,
      start: 4,
      end: 9,
      text: "value",
    });
  });
  it("tabs count as one column and a CRLF value (which a real textarea never holds) fails closed", () => {
    const lines = ["\tfoo\tbar"];
    const { d, area } = miniDoc(lines);
    expect(hitTestCaret(d, { node: area, offset: 6 })).toEqual({
      kind: "token",
      line: 1,
      start: 5,
      end: 8,
      text: "bar",
    });
    const crlf = miniDoc(["foo", "bar"], "foo\r\nbar");
    expect(hitTestCaret(crlf.d, { node: crlf.area, offset: 1 })).toEqual({
      kind: "unsupported-dom",
      reason: "text-mismatch",
    });
  });
  it("a non-BMP character before the word shifts the UTF-16 column by two", () => {
    const lines = ["\u{1F600} word"];
    const { d, area } = miniDoc(lines);
    const col = lines[0]?.indexOf("word") ?? -1;
    expect(col).toBe(3);
    expect(hitTestCaret(d, { node: area, offset: col + 1 })).toEqual({
      kind: "token",
      line: 1,
      start: 3,
      end: 7,
      text: "word",
    });
  });
  it("a blank row (rendered as a lone newline) is a miss, and the rows around it still resolve", () => {
    const lines = ["first", "", "third"];
    const { d, area } = miniDoc(lines);
    expect(hitTestCaret(d, { node: area, offset: offsetIn(lines, 2, 0) })).toEqual({ kind: "no-token" });
    expect(hitTestCaret(d, { node: area, offset: offsetIn(lines, 3, 1) })).toMatchObject({ line: 3, text: "third" });
  });
});

describe("string literals are not lookup targets (ADR-0004; CIB-88)", () => {
  it("a word inside a highlighted string is refused, through the overlay and through a text node", () => {
    const lines = ["name = 'HTTPError'"];
    const { d, area } = miniDoc(lines, lines[0], () => `name = <span class="pl-s">'HTTPError'</span>`);
    expect(hitTestCaret(d, { node: area, offset: 10 })).toEqual({ kind: "unsupported-dom", reason: "string" });
    expect(hitTestCaret(d, { node: textNodeWith(d.body, "'HTTPError'"), offset: 3 })).toEqual({
      kind: "unsupported-dom",
      reason: "string",
    });
  });
  it("an identifier inside a template substitution is code (the nearest highlighted ancestor decides)", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the template literal source is the text under test
    const line = "msg = `a ${userName} b`";
    const { d, area } = miniDoc(
      [line],
      line,
      () =>
        `msg = <span class="pl-s">\`a <span class="pl-pse">\${</span><span class="pl-s1">userName</span><span class="pl-pse">}</span> b\`</span>`,
    );
    expect(hitTestCaret(d, { node: area, offset: line.indexOf("userName") + 2 })).toMatchObject({
      kind: "token",
      text: "userName",
    });
    expect(hitTestCaret(d, { node: area, offset: line.indexOf("a ") })).toEqual({
      kind: "unsupported-dom",
      reason: "string",
    });
  });
  it("code next to a string on the same line still resolves", () => {
    const line = "name = 'x'";
    const { d, area } = miniDoc([line], line, () => `<span class="pl-s1">name</span> = <span class="pl-s">'x'</span>`);
    expect(hitTestCaret(d, { node: area, offset: 2 })).toMatchObject({ kind: "token", text: "name" });
  });
});
