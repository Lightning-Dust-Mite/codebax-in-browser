import { describe, expect, it, vi } from "vitest";
import { type HintRoot, MAX_EMBEDDED_CHARS, readPageHint } from "./pageHint";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const BRANCH = "https://github.com/o/r/blob/main/src/a.py#L3";
const NESTED = "https://github.com/o/r/blob/feature/x/src/a.py";
const BY_SHA = `https://github.com/o/r/blob/${SHA}/src/a.py`;

function embedded(currentOid: unknown, name: unknown, path: unknown): string {
  return JSON.stringify({ payload: { path, refInfo: { currentOid, name } } });
}
const root = (...texts: Array<string | null>): HintRoot => ({
  querySelectorAll: () => texts.map((textContent) => ({ textContent })),
});

describe("readPageHint", () => {
  it("reads currentOid and path from the one embeddedData script, branch and SHA routes", () => {
    expect(readPageHint(root(embedded(SHA, "main", "src/a.py")), BRANCH)).toEqual({ sha: SHA, path: "src/a.py" });
    expect(readPageHint(root(embedded(SHA, "feature/x", "src/a.py")), NESTED)).toEqual({ sha: SHA, path: "src/a.py" });
    expect(readPageHint(root(embedded(SHA, SHA, "src/a.py")), BY_SHA)).toEqual({ sha: SHA, path: "src/a.py" });
  });

  it("asks only for the react-app embeddedData script", () => {
    let selector = "";
    readPageHint(
      {
        querySelectorAll: (s) => {
          selector = s;
          return [];
        },
      },
      BRANCH,
    );
    expect(selector).toBe('script[type="application/json"][data-target="react-app.embeddedData"]');
  });

  it("no script, a duplicated script, or a null text is no hint", () => {
    const good = embedded(SHA, "main", "src/a.py");
    expect(readPageHint(root(), BRANCH)).toBeNull();
    expect(readPageHint(root(good, good), BRANCH)).toBeNull();
    expect(readPageHint(root(null), BRANCH)).toBeNull();
    expect(readPageHint(root(""), BRANCH)).toBeNull();
  });

  it("an oversized text is no hint and is not parsed", () => {
    const pad = " ".repeat(MAX_EMBEDDED_CHARS);
    expect(readPageHint(root(`${embedded(SHA, "main", "src/a.py")}${pad}`), BRANCH)).toBeNull();
    const atCap = embedded(SHA, "main", "src/a.py");
    expect(readPageHint(root(atCap + " ".repeat(MAX_EMBEDDED_CHARS - atCap.length)), BRANCH)).not.toBeNull();
  });

  it("an unchanged text is parsed once, and a changed text is parsed again", () => {
    const spy = vi.spyOn(JSON, "parse");
    const a = embedded(SHA, "main", "src/a.py");
    readPageHint(root(a), BRANCH);
    const afterFirst = spy.mock.calls.length;
    readPageHint(root(a), BRANCH);
    expect(spy.mock.calls.length).toBe(afterFirst); // memoized: no second parse of the same text
    readPageHint(root(embedded("f".repeat(40), "main", "src/a.py")), BRANCH);
    expect(spy.mock.calls.length).toBe(afterFirst + 1);
    spy.mockRestore();
  });

  it.each([
    ["not JSON", "{not json"],
    ["JSON null", "null"],
    ["an array", "[]"],
    ["a string", '"x"'],
    ["no payload", "{}"],
    ["payload is an array", '{"payload":[]}'],
    ["no refInfo", '{"payload":{"path":"src/a.py"}}'],
    ["refInfo is a string", '{"payload":{"path":"src/a.py","refInfo":"x"}}'],
    ["currentOid missing", embedded(undefined, "main", "src/a.py")],
    ["currentOid is a number", embedded(7, "main", "src/a.py")],
    ["currentOid upper case", embedded(SHA.toUpperCase(), "main", "src/a.py")],
    ["currentOid 39 chars", embedded(SHA.slice(1), "main", "src/a.py")],
    ["currentOid 41 chars", embedded(`${SHA}0`, "main", "src/a.py")],
    ["currentOid padded", embedded(` ${SHA}`, "main", "src/a.py")],
    ["currentOid not hex", embedded(`${SHA.slice(1)}g`, "main", "src/a.py")],
    ["name missing", embedded(SHA, undefined, "src/a.py")],
    ["name empty", embedded(SHA, "", "src/a.py")],
    ["path missing", embedded(SHA, "main", undefined)],
    ["path empty", embedded(SHA, "main", "")],
  ])("a %s payload is no hint", (_label, text) => {
    expect(readPageHint(root(text), BRANCH)).toBeNull();
  });

  it("a missing or non-string refInfo.name is no hint, even on a branch literally named like its rendering", () => {
    for (const [branch, name] of [
      ["undefined", undefined],
      ["null", null],
      ["7", 7],
      ["true", true],
    ] as const) {
      const href = `https://github.com/o/r/blob/${branch}/src/a.py`;
      expect(readPageHint(root(embedded(SHA, name, "src/a.py")), href)).toBeNull();
    }
    // the same pages with a real string name are fine
    expect(
      readPageHint(root(embedded(SHA, "undefined", "src/a.py")), "https://github.com/o/r/blob/undefined/src/a.py"),
    ).toEqual({
      sha: SHA,
      path: "src/a.py",
    });
  });

  it("a hint that disagrees with the URL route is no hint", () => {
    // branch route: name + path must be the URL's ref-and-path
    expect(readPageHint(root(embedded(SHA, "other", "src/a.py")), BRANCH)).toBeNull();
    expect(readPageHint(root(embedded(SHA, "main", "src/b.py")), BRANCH)).toBeNull();
    expect(readPageHint(root(embedded(SHA, "main", "a.py")), BRANCH)).toBeNull();
    // a different split of the same text is still consistent here: the SW and the exact path check catch a rename at the same tip
    expect(readPageHint(root(embedded(SHA, "feature", "x/src/a.py")), NESTED)).toEqual({
      sha: SHA,
      path: "x/src/a.py",
    });
    // SHA route: the oid must be the URL's sha and the path the URL's path
    const other = "f".repeat(40);
    expect(readPageHint(root(embedded(other, SHA, "src/a.py")), BY_SHA)).toBeNull();
    expect(readPageHint(root(embedded(SHA, SHA, "src/b.py")), BY_SHA)).toBeNull();
  });

  it("a page that is not a blob route has no hint", () => {
    expect(readPageHint(root(embedded(SHA, "main", "src/a.py")), "https://github.com/o/r")).toBeNull();
    expect(readPageHint(root(embedded(SHA, "main", "src/a.py")), "not a url")).toBeNull();
  });

  it("never throws: a throwing query, a throwing text getter or a parse failure is no hint", () => {
    expect(
      readPageHint(
        {
          querySelectorAll: () => {
            throw new Error("detached");
          },
        },
        BRANCH,
      ),
    ).toBeNull();
    const hostile = {
      querySelectorAll: () => [
        {
          get textContent(): string {
            throw new Error("getter");
          },
        },
      ],
    };
    expect(readPageHint(hostile, BRANCH)).toBeNull();
    expect(readPageHint(root('{"payload":{"refInfo":'), BRANCH)).toBeNull();
  });
});
