import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as P from "../overlay/paths.ts";
import { classifyPath, INVALID_REASONS, isSnapshotKey, repoPathOf, snapshotKeyProblem } from "../overlay/paths.ts";
import { REPO_ROOT, STDLIB_ROOT, TYPESHED_ROOT } from "../overlay/snapshotFileSystem.ts";

const invalid = (reason: string) => ({ kind: "invalid", reason });

describe("classifyPath: repository paths", () => {
  it.each([
    ["/repo/a.py", "a.py"],
    ["/repo/pkg/mod.py", "pkg/mod.py"],
    ["/repo/hed/stdlib/string/templatelib.pyi", "hed/stdlib/string/templatelib.pyi"],
    ["/repo/typeshed/stdlib/x.pyi", "typeshed/stdlib/x.pyi"],
    ["/repo/.hidden/__init__.py", ".hidden/__init__.py"],
    ["/repo/a.b/c..d.py", "a.b/c..d.py"], // dots inside a segment are not traversal
  ])("%s is the repository key %s", (p, key) => {
    expect(classifyPath(p)).toEqual({ kind: "repo", key });
  });
});

describe("classifyPath: external paths", () => {
  it.each([
    ["/typeshed/stdlib/builtins.pyi", "stdlib", "builtins.pyi"],
    ["/typeshed/stdlib/string/templatelib.pyi", "stdlib", "string/templatelib.pyi"],
    ["/typeshed/stubs/requests/requests/api.pyi", "third-party", "requests/requests/api.pyi"],
  ])("%s is external (%s)", (p, marker, rel) => {
    expect(classifyPath(p)).toEqual({ kind: "external", marker, rel });
  });
  it("never classifies a typeshed file as a repository file, whatever it is called", () => {
    expect(classifyPath("/typeshed/stdlib/repo/a.py").kind).toBe("external");
  });
});

describe("classifyPath: table of rejected paths", () => {
  it.each([
    ["traversal out of the repo", "/repo/../etc/passwd", "dot-segment"],
    ["traversal that lands back inside the repo", "/repo/a/../b.py", "dot-segment"],
    ["traversal into typeshed", "/repo/../typeshed/stdlib/os.pyi", "dot-segment"],
    ["traversal out of stdlib", "/typeshed/stdlib/../../etc/passwd", "dot-segment"],
    ["current-directory segment", "/repo/./a.py", "dot-segment"],
    ["doubled separator", "/repo//a.py", "empty-segment"],
    ["doubled separator after the root", "//repo/a.py", "empty-segment"],
    ["trailing slash", "/repo/pkg/", "empty-segment"],
    ["trailing slash on the root", "/repo/", "empty-segment"],
    ["case: /Repo", "/Repo/a.py", "outside-roots"],
    ["case: /REPO", "/REPO/a.py", "outside-roots"],
    ["case: /typeshed/STDLIB", "/typeshed/STDLIB/os.pyi", "outside-roots"],
    ["backslash separator", "/repo\\a.py", "backslash"],
    ["backslash traversal", "/repo/..\\a.py", "backslash"],
    ["percent-encoded dot dot", "/repo/%2e%2e/a.py", "percent"],
    ["percent-encoded slash", "/repo/a%2fb.py", "percent"],
    ["literal percent", "/repo/100%.py", "percent"],
    ["NUL byte", "/repo/a\u0000.py", "control-character"],
    ["newline", "/repo/a\n.py", "control-character"],
    ["DEL", "/repo/a\u007f.py", "control-character"],
    ["/repo itself", "/repo", "root-itself"],
    ["/typeshed itself", "/typeshed", "root-itself"],
    ["/typeshed/stdlib itself", "/typeshed/stdlib", "root-itself"],
    ["prefix collision /repository", "/repository/x.py", "outside-roots"],
    ["prefix collision /repo2", "/repo2/x.py", "outside-roots"],
    ["prefix collision /typeshed/stdlibx", "/typeshed/stdlibx/os.pyi", "outside-roots"],
    ["prefix collision /typeshed/stubsx", "/typeshed/stubsx/a.pyi", "outside-roots"],
    ["other typeshed directory", "/typeshed/other/a.pyi", "outside-roots"],
    ["a mangled key (6 characters cut from a typeshed path)", "hed/stdlib/string/templatelib.pyi", "not-absolute"],
    ["relative path", "repo/a.py", "not-absolute"],
    ["empty string", "", "not-absolute"],
    ["windows drive", "C:/repo/a.py", "not-absolute"],
    ["unrelated absolute path", "/etc/passwd", "outside-roots"],
    ["root", "/", "empty-segment"],
  ])("%s: %s", (_name, p, reason) => {
    expect(classifyPath(p)).toEqual(invalid(reason));
  });

  it.each([[undefined], [null], [42], [{}], [["/repo/a.py"]]])("rejects the non-string %j", (v) => {
    expect(classifyPath(v)).toEqual(invalid("not-a-string"));
  });

  it("only ever returns a declared reason", () => {
    for (const p of ["/repo/..", "/x", "x", "/repo/%", "/repo//"]) {
      const c = classifyPath(p);
      expect(c.kind).toBe("invalid");
      if (c.kind === "invalid") expect(INVALID_REASONS).toContain(c.reason);
    }
  });
});

describe("snapshot keys", () => {
  it.each(["a.py", "pkg/mod.py", "hed/stdlib/x.pyi", "a..b/c.py", ".github/x.py"])("%s is a key", (k) => {
    expect(isSnapshotKey(k)).toBe(true);
  });
  it.each([
    ["", "root-itself"],
    ["/a.py", "empty-segment"],
    ["a//b.py", "empty-segment"],
    ["a/", "empty-segment"],
    ["../a.py", "dot-segment"],
    ["a/./b.py", "dot-segment"],
    ["a\\b.py", "backslash"],
    ["a%20b.py", "percent"],
    ["a\u0000b.py", "control-character"],
    [7, "not-a-string"],
  ])("%j is rejected as %s", (k, reason) => {
    expect(snapshotKeyProblem(k)).toBe(reason);
    expect(isSnapshotKey(k)).toBe(false);
  });
  it("repoPathOf maps a valid key under /repo and refuses a hostile one", () => {
    expect(repoPathOf("pkg/a.py")).toBe("/repo/pkg/a.py");
    expect(() => repoPathOf("../etc/passwd")).toThrow(RangeError);
    expect(() => repoPathOf("")).toThrow(RangeError);
  });
  it("round-trips: every key maps to a path that classifies back to the same key", () => {
    for (const k of ["a.py", "hed/stdlib/string/templatelib.pyi", "typeshed/stdlib/x.pyi"]) {
      expect(classifyPath(repoPathOf(k))).toEqual({ kind: "repo", key: k });
    }
  });
});

describe("roots", () => {
  it("equal the snapshot file system constants", () => {
    expect([P.REPO_ROOT, P.TYPESHED_ROOT, P.STDLIB_ROOT]).toEqual([REPO_ROOT, TYPESHED_ROOT, STDLIB_ROOT]);
  });
});

describe("the module stays pure", () => {
  it("imports nothing at all (the checkout and the tool resolve sibling imports differently)", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const text = fs.readFileSync(path.join(here, "../overlay/paths.ts"), "utf8");
    expect([...text.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1])).toEqual([]);
  });
});

// Mutation-style guards: these re-implement the defect and a few tempting shortcuts and assert the table above would catch each.
describe("mutation controls", () => {
  const sliceBased = (p: string) => p.slice("/repo/".length);
  const prefixBased = (p: string): boolean => p.startsWith("/repo");
  const naiveNormalise = (p: string) => path.posix.normalize(p);

  it("the original defect (slice by the length of /repo/) mangles a typeshed path into a plausible key", () => {
    const mangled = sliceBased("/typeshed/stdlib/string/templatelib.pyi");
    expect(mangled).toBe("hed/stdlib/string/templatelib.pyi");
    expect(classifyPath("/typeshed/stdlib/string/templatelib.pyi").kind).toBe("external");
    expect(classifyPath(mangled).kind).toBe("invalid");
  });
  it("a string-prefix test would accept /repository and /repo itself; the classifier does not", () => {
    expect(prefixBased("/repository/x.py")).toBe(true);
    expect(classifyPath("/repository/x.py").kind).toBe("invalid");
    expect(prefixBased("/repo")).toBe(true);
    expect(classifyPath("/repo").kind).toBe("invalid");
  });
  it("normalise-then-accept would turn traversal into a repository path; the classifier refuses the raw form", () => {
    expect(naiveNormalise("/repo/a/../b.py")).toBe("/repo/b.py");
    expect(naiveNormalise("/repo//b.py")).toBe("/repo/b.py");
    expect(classifyPath("/repo/a/../b.py").kind).toBe("invalid");
    expect(classifyPath("/repo//b.py").kind).toBe("invalid");
  });
});
