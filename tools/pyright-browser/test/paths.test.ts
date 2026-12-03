import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as P from "../overlay/paths.ts";
import { REPO_ROOT, STDLIB_ROOT, TYPESHED_ROOT } from "../overlay/snapshotFileSystem.ts";
import { TABLE } from "./helpers/pathsTable.ts";

const { classifyPath, snapshotKeyProblem, makeClassifier, FULL_RULES } = P;
const here = path.dirname(fileURLToPath(import.meta.url));

describe("classifyPath table", () => {
  it.each(TABLE.map((r) => [r.name, r] as const))("%s", (_name, row) => {
    expect(classifyPath(row.path)).toEqual(row.expected);
  });
  it("only ever returns a declared reason", () => {
    for (const row of TABLE) {
      const c = classifyPath(row.path);
      if (c.kind === "invalid") expect(P.INVALID_REASONS).toContain(c.reason);
    }
  });
  it("has at least 60 rows covering every reason the classifier can give for a path", () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(60);
    const seen = new Set(TABLE.flatMap((r) => (r.expected.kind === "invalid" ? [r.expected.reason] : [])));
    for (const reason of P.INVALID_REASONS) if (reason !== "case-collision") expect(seen.has(reason)).toBe(true);
  });
});

describe("snapshot keys", () => {
  it.each([
    "a.py",
    "pkg/mod.py",
    "hed/stdlib/x.pyi",
    "a..b/c.py",
    ".github/x.py",
    "\u00e9.py",
    "100%.py",
    "a%20b.py",
    "%2e%2e/x.py",
  ])("%s is a key", (k) => {
    expect(P.isSnapshotKey(k)).toBe(true);
  });
  it.each([
    ["", "root-itself"],
    ["/a.py", "empty-segment"],
    ["a//b.py", "empty-segment"],
    ["a/", "empty-segment"],
    ["../a.py", "dot-segment"],
    ["a/./b.py", "dot-segment"],
    ["a\\b.py", "backslash"],
    ["a\u0000b.py", "control-character"],
    ["a\u0085b.py", "control-character"],
    ["C:/x", "drive-letter"],
    ["e\u0301.py", "not-nfc"],
    ["\ud800.py", "lone-surrogate"],
    ["a\u200b.py", "format-character"],
    ["a".repeat(1025), "too-long"],
    [7, "not-a-string"],
  ])("%j is rejected as %s", (k, reason) => {
    expect(snapshotKeyProblem(k)).toBe(reason);
    expect(P.isSnapshotKey(k)).toBe(false);
  });
  it("repoPathOf maps a valid key under /repo and refuses every hostile one", () => {
    expect(P.repoPathOf("pkg/a.py")).toBe("/repo/pkg/a.py");
    for (const k of ["../etc/passwd", "", "C:/x", "e\u0301.py", "\ud800", "a\u200b", "a".repeat(2000)])
      expect(() => P.repoPathOf(k)).toThrow(RangeError);
  });
  it("a percent sequence stays literal: the repo path keeps it and contains no traversal", () => {
    const abs = P.repoPathOf("%2e%2e/x.py");
    expect(abs).toBe("/repo/%2e%2e/x.py");
    expect(abs.split("/")).not.toContain("..");
    expect(classifyPath(abs)).toEqual({ kind: "repo", key: "%2e%2e/x.py" });
    expect(decodeURIComponent(abs).split("/")).toContain(".."); // what a decoder WOULD produce: why the literal reading is documented
  });
  it("round-trips: every key maps to a path that classifies back to the same key", () => {
    for (const k of ["a.py", "hed/stdlib/string/templatelib.pyi", "typeshed/stdlib/x.pyi", "\u{1f600}/x.py"]) {
      expect(classifyPath(P.repoPathOf(k))).toEqual({ kind: "repo", key: k });
    }
  });
});

describe("per-snapshot validation", () => {
  it("finds case-insensitive collisions and exact duplicates", () => {
    expect(P.snapshotCollisions(["a.py", "B.py", "b.py"])).toEqual([{ key: "b.py", other: "B.py" }]);
    expect(P.snapshotCollisions(["a.py", "a.py"])).toEqual([{ key: "a.py", other: "a.py" }]);
    expect(P.snapshotCollisions(["a.py", "b.py", "pkg/A.py"])).toEqual([]);
  });
  it("names the reason: an invalid key first, then a case collision", () => {
    expect(P.validateSnapshotKeys(["a.py", "pkg/b.py"])).toBeUndefined();
    expect(P.validateSnapshotKeys(["a.py", "A.py"])).toEqual({ reason: "case-collision", key: "A.py" });
    expect(P.validateSnapshotKeys(["a.py", "../x.py", "A.py"])).toEqual({ reason: "dot-segment", key: "../x.py" });
    expect(P.validateSnapshotKeys(["e\u0301.py"])).toEqual({ reason: "not-nfc", key: "e\u0301.py" });
  });
  it("a hed/stdlib directory does not collide with a typeshed file (paths are classified, not sliced)", () => {
    expect(P.validateSnapshotKeys(["hed/stdlib/string/templatelib.pyi", "a.py"])).toBeUndefined();
  });
});

describe("roots", () => {
  it("equal the snapshot file system constants", () => {
    expect([P.REPO_ROOT, P.TYPESHED_ROOT, P.STDLIB_ROOT]).toEqual([REPO_ROOT, TYPESHED_ROOT, STDLIB_ROOT]);
  });
  it("the only roots the overlay file system serves are /repo and /typeshed/stdlib, so no other external class exists", () => {
    expect(TABLE.some((r) => r.expected.kind === "external" && r.expected.marker !== "stdlib")).toBe(false);
    expect(classifyPath("/typeshed/stubs/x/y.pyi")).toEqual({ kind: "invalid", reason: "outside-roots" });
  });
});

describe("the module stays pure", () => {
  it("has no imports at all", () => {
    const text = fs.readFileSync(path.join(here, "../overlay/paths.ts"), "utf8");
    expect([...text.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1])).toEqual([]);
  });
});

// Mutation testing: each mutant is the REAL classifier with one rule switched off (or a defect mode on). The table must notice every one.
describe("mutants of the classifier", () => {
  const mutants: [string, Partial<P.Rules>][] = [
    ["prefix match instead of segment boundary", { boundary: false }],
    ["case-insensitive roots", { caseExact: false }],
    ["no traversal check", { dotSegments: false }],
    ["no empty-segment check", { emptySegments: false }],
    ["no backslash check", { backslash: false }],
    ["no C0 control check", { control: false }],
    ["no C1 control check", { c1Control: false }],
    ["no lone-surrogate check", { wellFormed: false }],
    ["no NFC check", { nfc: false }],
    ["no format-character check", { formatChars: false }],
    ["no drive-letter check", { driveLetter: false }],
    ["no length cap", { length: false }],
    ["root itself accepted as a path", { rootItself: false }],
    ["normalise then accept", { normaliseThenAccept: true }],
    ["slice by the length of /repo/ (the original defect)", { sliceByLength: true }],
  ];
  it("covers every rule of FULL_RULES (a new rule needs a mutant)", () => {
    const covered = new Set(mutants.flatMap(([, o]) => Object.keys(o)));
    for (const rule of Object.keys(FULL_RULES)) expect(covered.has(rule)).toBe(true);
  });
  it("the unmutated classifier passes the whole table (control)", () => {
    const c = makeClassifier();
    expect(TABLE.filter((r) => JSON.stringify(c.classifyPath(r.path)) !== JSON.stringify(r.expected))).toEqual([]);
  });
  it.each(mutants)("mutant '%s' fails at least one table row", (_name, override) => {
    const c = makeClassifier(override);
    const failing = TABLE.filter((r) => JSON.stringify(c.classifyPath(r.path)) !== JSON.stringify(r.expected));
    expect(failing.length).toBeGreaterThan(0);
  });
});
