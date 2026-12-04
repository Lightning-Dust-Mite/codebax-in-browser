import { describe, expect, it, vi } from "vitest";
import { type HintRoot, MAX_EMBEDDED_CHARS, readPageHint } from "./pageHint";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const BRANCH = "https://github.com/o/r/blob/main/src/a.py#L3";
const NESTED = "https://github.com/o/r/blob/feature/x/src/a.py";
const BY_SHA = `https://github.com/o/r/blob/${SHA}/src/a.py`;

// Sanitized minimal copies of the real route-keyed structure (spike 2026-12-04): fields only, no page content. A real page also
// carries codeViewBlobRoute, codeViewFileTreeLayoutRoute and a very large StyledBlob; none of them is read.
const layout = (currentOid: unknown, name: unknown, path: unknown) => ({
  path,
  refInfo: { name, listCacheKey: "v0:1", canEdit: false, currentOid },
});
const blobLayout = (currentOid: unknown, name: unknown, path: unknown, refType = "branch") => ({
  path,
  refInfo: { name, listCacheKey: "v0:1", canEdit: false, refType, currentOid, canEditOnDefaultBranch: false },
});
function embedded(currentOid: unknown, name: unknown, path: unknown): string {
  return JSON.stringify({
    payload: {
      codeViewLayoutRoute: layout(currentOid, name, path),
      codeViewBlobLayoutRoute: blobLayout(currentOid, name, path),
    },
    title: "t",
    meta: {},
  });
}
const wrap = (payload: object) => JSON.stringify({ payload });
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

  it("the old assumed top-level shape (payload.refInfo, payload.path) is no hint", () => {
    const legacy = JSON.stringify({ payload: { path: "src/a.py", refInfo: { currentOid: SHA, name: "main" } } });
    expect(readPageHint(root(legacy), BRANCH)).toBeNull();
  });

  it("prefers the layout route and falls back to the blob layout route when it is the only one", () => {
    const only = wrap({ codeViewBlobLayoutRoute: blobLayout(SHA, "main", "src/a.py") });
    expect(readPageHint(root(only), BRANCH)).toEqual({ sha: SHA, path: "src/a.py" });
    const layoutOnly = wrap({ codeViewLayoutRoute: layout(SHA, "main", "src/a.py") });
    expect(readPageHint(root(layoutOnly), BRANCH)).toEqual({ sha: SHA, path: "src/a.py" });
    expect(readPageHint(root(wrap({})), BRANCH)).toBeNull();
  });

  it("the two route copies must agree on oid, name and path when both are present", () => {
    const other = "f".repeat(40);
    for (const blob of [
      blobLayout(other, "main", "src/a.py"),
      blobLayout(SHA, "dev", "src/a.py"),
      blobLayout(SHA, "main", "src/b.py"),
    ])
      expect(
        readPageHint(
          root(wrap({ codeViewLayoutRoute: layout(SHA, "main", "src/a.py"), codeViewBlobLayoutRoute: blob })),
          BRANCH,
        ),
      ).toBeNull();
  });

  it("branch, tag and SHA URL variants (the URL text decides, never refType)", () => {
    const tag = "https://github.com/o/r/blob/v1.2.3/package.json";
    const tagPage = wrap({
      codeViewLayoutRoute: layout(SHA, "v1.2.3", "package.json"),
      codeViewBlobLayoutRoute: blobLayout(SHA, "v1.2.3", "package.json", "tag"),
    });
    expect(readPageHint(root(tagPage), tag)).toEqual({ sha: SHA, path: "package.json" });
    const shaPage = wrap({
      codeViewLayoutRoute: layout(SHA, SHA, "package.json"),
      codeViewBlobLayoutRoute: blobLayout(SHA, SHA, "package.json", "tree"),
    });
    expect(readPageHint(root(shaPage), `https://github.com/o/r/blob/${SHA}/package.json`)).toEqual({
      sha: SHA,
      path: "package.json",
    });
    // a SHA URL whose name is not the SHA (a branch page, refType branch) is no hint
    const notSha = wrap({ codeViewLayoutRoute: layout(SHA, "main", "package.json") });
    expect(readPageHint(root(notSha), `https://github.com/o/r/blob/${SHA}/package.json`)).toBeNull();
    // a tag page read under a branch URL of the same text path is fine only when the ref text equals
    expect(readPageHint(root(tagPage), "https://github.com/o/r/blob/v1.2.4/package.json")).toBeNull();
  });

  it("a stale payload after an in-app soft navigation (URL moved to another file) is no hint", () => {
    const readme = embedded(SHA, "main", "README.md"); // the document-load payload never changes in a soft navigation
    expect(readPageHint(root(readme), "https://github.com/o/r/blob/main/README.md")).toEqual({
      sha: SHA,
      path: "README.md",
    });
    expect(readPageHint(root(readme), "https://github.com/o/r/blob/main/package.json")).toBeNull();
    expect(readPageHint(root(readme), "https://github.com/o/r/blob/dev/README.md")).toBeNull();
  });

  it("unicode and percent-encoded path segments compare by their decoded text", () => {
    const href = "https://github.com/o/r/blob/main/%E6%97%A5%E6%9C%AC/caf%C3%A9%20x.py";
    expect(readPageHint(root(embedded(SHA, "main", "日本/café x.py")), href)).toEqual({
      sha: SHA,
      path: "日本/café x.py",
    });
    expect(readPageHint(root(embedded(SHA, "main", "%E6%97%A5%E6%9C%AC/caf%C3%A9%20x.py")), href)).toBeNull();
    expect(readPageHint(root(embedded(SHA, "main", "日本/cafe x.py")), href)).toBeNull();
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
