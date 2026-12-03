import { describe, expect, it } from "vitest";
import {
  classifyLocation,
  type NavLocation,
  type RawLocation,
  toNavReferences,
  toNavTarget,
  toPyrightPosition,
} from "../overlay/paths.ts";

const KEYS = new Set(["a.py", "pkg/mod.py", "hed/stdlib/string/templatelib.pyi"]);
const has = (k: string) => KEYS.has(k);
const raw = (p: string, line = 0, character = 0, extra: Partial<RawLocation> = {}): RawLocation => ({
  scheme: "file",
  path: p,
  line,
  character,
  ...extra,
});

describe("classifyLocation", () => {
  it("returns a repository location with a repo-relative path, a 1-based line and the column", () => {
    expect(classifyLocation(raw("/repo/pkg/mod.py", 4, 6, { isClass: true }), has)).toEqual({
      classification: "repo",
      at: { path: "pkg/mod.py", line: 5, col: 6 },
      isClass: true,
    });
  });
  it("keeps a percent sequence literal in the repository key (no decoding)", () => {
    expect(classifyLocation(raw("/repo/%2e%2e/x.py"), (k) => k === "%2e%2e/x.py")).toMatchObject({
      classification: "repo",
      at: { path: "%2e%2e/x.py" },
    });
  });
  it("keeps a repository directory named hed/stdlib distinct from a typeshed file", () => {
    expect(classifyLocation(raw("/repo/hed/stdlib/string/templatelib.pyi"), has).classification).toBe("repo");
    expect(classifyLocation(raw("/typeshed/stdlib/string/templatelib.pyi"), has)).toEqual({
      classification: "external",
      marker: "stdlib",
    });
  });
  it("treats third-party stubs, which the overlay does not serve, as unavailable and not as a target", () => {
    expect(classifyLocation(raw("/typeshed/stubs/x/y.pyi"), has)).toMatchObject({
      classification: "unavailable",
      reason: "outside-snapshot",
    });
  });
  it("an external location carries no path", () => {
    const l = classifyLocation(raw("/typeshed/stdlib/os.pyi"), has);
    expect(l).toEqual({ classification: "external", marker: "stdlib" });
    expect(Object.keys(l)).not.toContain("at");
  });
  it.each([
    ["/repo/../etc/passwd", "malformed-path"],
    ["/repo//a.py", "malformed-path"],
    ["/repo/a.py/", "malformed-path"],
    ["/repo\\a.py", "malformed-path"],
    ["/repo/a\u0301.py", "malformed-path"],
    ["/repo/a\u0000.py", "malformed-path"],
    ["/repo", "malformed-path"],
    ["/repository/a.py", "outside-snapshot"],
    ["/typeshed/stdlibx/os.pyi", "outside-snapshot"],
    ["/etc/passwd", "outside-snapshot"],
    ["/repo/missing.py", "not-in-snapshot"],
    ["/repo/A.py", "not-in-snapshot"],
  ])("%s is unavailable (%s)", (p, reason) => {
    expect(classifyLocation(raw(p), has)).toMatchObject({ classification: "unavailable", reason });
  });
  it("refuses a non-file scheme even for a repository-shaped path", () => {
    expect(classifyLocation({ ...raw("/repo/a.py"), scheme: "untitled" }, has)).toMatchObject({
      classification: "unavailable",
    });
  });
  it.each([
    [-1, 0],
    [0, -1],
    [1.5, 0],
    [0, Number.NaN],
    [Number.POSITIVE_INFINITY, 0],
  ])("rejects the position %j,%j", (line, character) => {
    expect(classifyLocation(raw("/repo/a.py", line, character), has)).toMatchObject({ reason: "bad-position" });
  });
});

const repo = (p: string, line: number, isClass = false): NavLocation => ({
  classification: "repo",
  at: { path: p, line, col: 0 },
  isClass,
});
const ext: NavLocation = { classification: "external", marker: "stdlib" };
const bad: NavLocation = { classification: "unavailable", reason: "malformed-path" };
const plain = { constructorCall: false, unresolvedImport: false };

describe("toNavTarget", () => {
  it("one repository location is a definition", () => {
    expect(toNavTarget([repo("a.py", 3)], plain)).toEqual({
      kind: "definition",
      at: { path: "a.py", line: 3, col: 0 },
    });
  });
  it("several repository locations set multi and keep the first", () => {
    expect(toNavTarget([repo("a.py", 3), repo("a.py", 9)], plain)).toEqual({
      kind: "definition",
      at: { path: "a.py", line: 3, col: 0 },
      multi: true,
    });
  });
  it("a constructor call whose targets are all classes maps to the class", () => {
    expect(toNavTarget([repo("a.py", 3, true)], { ...plain, constructorCall: true })).toEqual({
      kind: "constructor",
      cls: { path: "a.py", line: 3, col: 0 },
    });
  });
  it("a constructor call that reaches a non-class stays a definition (negative control)", () => {
    expect(toNavTarget([repo("a.py", 3, true), repo("a.py", 5, false)], { ...plain, constructorCall: true }).kind).toBe(
      "definition",
    );
    expect(toNavTarget([repo("a.py", 3, true)], plain).kind).toBe("definition");
  });
  it("an external location is external with a marker and never a repository target", () => {
    expect(toNavTarget([ext], plain)).toEqual({ kind: "external", marker: "stdlib" });
    expect(toNavTarget([ext], { ...plain, constructorCall: true })).toEqual({ kind: "external", marker: "stdlib" });
  });
  it("a repository location wins over an external one", () => {
    expect(toNavTarget([ext, repo("a.py", 1)], plain).kind).toBe("definition");
  });
  it("an unavailable location abstains as outside the snapshot, never as a repository target", () => {
    expect(toNavTarget([bad], plain)).toEqual({ kind: "abstain", reason: "target-outside-snapshot" });
    expect(toNavTarget([bad, ext], plain).kind).toBe("external");
  });
  it("no location abstains: import-unresolved when the import did not resolve, else no-declaration", () => {
    expect(toNavTarget([], { ...plain, unresolvedImport: true })).toEqual({
      kind: "abstain",
      reason: "import-unresolved",
    });
    expect(toNavTarget([], plain)).toEqual({ kind: "abstain", reason: "no-declaration" });
  });
});

describe("toPyrightPosition", () => {
  it("converts 1-based line and 0-based column", () => {
    expect(toPyrightPosition(1, 0)).toEqual({ line: 0, character: 0 });
    expect(toPyrightPosition(10, 7)).toEqual({ line: 9, character: 7 });
  });
  it.each([
    [0, 0],
    [-1, 0],
    [1, -1],
    [1.2, 0],
    ["1", 0],
    [undefined, 0],
    [1, null],
  ])("rejects %j,%j", (l, c) => {
    expect(toPyrightPosition(l, c)).toBeUndefined();
  });
});

describe("toNavReferences", () => {
  const r = (p: string, line: number, a: number, b: number, scheme = "file") => ({
    scheme,
    path: p,
    start: { line, character: a },
    end: { line, character: b },
  });
  it("keeps repository references, converts lines, deduplicates and sorts", () => {
    const out = toNavReferences(
      [r("/repo/pkg/mod.py", 4, 2, 5), r("/repo/a.py", 1, 0, 3), r("/repo/a.py", 1, 0, 3)],
      has,
    );
    expect(out.references).toEqual([
      { path: "a.py", line: 2, start: 0, end: 3 },
      { path: "pkg/mod.py", line: 5, start: 2, end: 5 },
    ]);
    expect(out.dropped).toBe(0);
  });
  it("drops external, malformed, missing, non-file and multi-line or empty ranges and counts them", () => {
    const multi = { ...r("/repo/a.py", 1, 0, 3), end: { line: 2, character: 1 } };
    const out = toNavReferences(
      [
        r("/typeshed/stdlib/os.pyi", 1, 0, 2),
        r("/repo/../x.py", 1, 0, 2),
        r("/repo/missing.py", 1, 0, 2),
        r("/repo/a.py", 1, 0, 2, "untitled"),
        r("/repo/a.py", 1, 3, 3),
        multi,
        r("/repo/a.py", 0, 1, 2),
      ],
      has,
    );
    expect(out.references).toEqual([{ path: "a.py", line: 1, start: 1, end: 2 }]);
    expect(out.dropped).toBe(6);
  });
});
