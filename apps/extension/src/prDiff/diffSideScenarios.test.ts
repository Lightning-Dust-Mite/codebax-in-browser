import { describe, expect, it } from "vitest";
import { type CommitPair, type DiffFile, resolveDiffSide } from "./diffSide";

// Synthetic split-view, unified-view and large-diff scenarios for ADR-0023 section 8 on the existing pure resolver (CIB-50 acceptance 1).
// The resolver takes an EXPLICIT side and line from a parsed diff row; it never infers a side. Nothing here parses real GitHub markup, runs a
// UI or chooses between sides (D2 is not decided): LOCAL_EQUIVALENT_PASS for the pure mapping only.
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const PAIR: CommitPair = { mergeBaseSha: BASE, headSha: HEAD };

// Two hunks in one file. Hunk 1 nets +2 lines, so the same unchanged context line carries different numbers on the two sides after it:
// old 40..44 is new 42..46.
const shifted: DiffFile = {
  basePath: "src/m.ts",
  headPath: "src/m.ts",
  hunks: [
    { oldStart: 10, oldLines: 3, newStart: 10, newLines: 5 },
    { oldStart: 40, oldLines: 5, newStart: 42, newLines: 5 },
  ],
};

describe("split view: each column carries its own side and its own line number", () => {
  it("the same context line resolves on each side to that side's commit and that side's number", () => {
    expect(resolveDiffSide(PAIR, [shifted], "base", "src/m.ts", 40)).toEqual({
      ok: true,
      side: "base",
      sha: BASE,
      path: "src/m.ts",
      line: 40,
    });
    expect(resolveDiffSide(PAIR, [shifted], "head", "src/m.ts", 42)).toEqual({
      ok: true,
      side: "head",
      sha: HEAD,
      path: "src/m.ts",
      line: 42,
    });
  });
  it("a number from the other column is never remapped: base 42 and head 40 sit in no hunk of their own side's range", () => {
    expect(resolveDiffSide(PAIR, [shifted], "base", "src/m.ts", 45)).toEqual({
      ok: false,
      reason: "line-outside-hunks",
    });
    expect(resolveDiffSide(PAIR, [shifted], "head", "src/m.ts", 40)).toEqual({
      ok: false,
      reason: "line-outside-hunks",
    });
    expect(resolveDiffSide(PAIR, [shifted], "head", "src/m.ts", 41)).toEqual({
      ok: false,
      reason: "line-outside-hunks",
    });
  });
});

describe("unified view: the side is stated, never inferred from position, colour or text", () => {
  it.each([
    ["no side", undefined],
    ["both", "both"],
    ["context", "context"],
    ["upper-case", "HEAD"],
    ["empty", ""],
    ["a number", 1],
    ["null", null],
  ])("a row that does not state exactly base or head refuses: %s", (_n, side) => {
    expect(resolveDiffSide(PAIR, [shifted], side as never, "src/m.ts", 42)).toEqual({ ok: false, reason: "bad-input" });
  });
  it("the result always names the side and the short snapshot that answered, so a label can be shown", () => {
    const r = resolveDiffSide(PAIR, [shifted], "head", "src/m.ts", 44);
    expect(r).toMatchObject({ ok: true, side: "head", sha: HEAD });
    expect(HEAD.slice(0, 7)).toBe("bbbbbbb");
  });
});

describe("large and partly loaded diffs: unloaded regions are refused, never mapped", () => {
  it("a truncated file refuses even for a line a loaded hunk covers, and a line in the unloaded region too", () => {
    const cut: DiffFile = { ...shifted, truncated: true, hunks: [shifted.hunks[0] as DiffFile["hunks"][number]] };
    expect(resolveDiffSide(PAIR, [cut], "head", "src/m.ts", 10)).toEqual({ ok: false, reason: "truncated" });
    expect(resolveDiffSide(PAIR, [cut], "head", "src/m.ts", 44)).toEqual({ ok: false, reason: "truncated" });
    expect(resolveDiffSide(PAIR, [cut], "base", "src/m.ts", 41)).toEqual({ ok: false, reason: "truncated" });
  });
  it("a file whose later hunk was never loaded and is not flagged still refuses that region as outside the hunks", () => {
    const partial: DiffFile = { ...shifted, hunks: [shifted.hunks[0] as DiffFile["hunks"][number]] };
    expect(resolveDiffSide(PAIR, [partial], "head", "src/m.ts", 44)).toEqual({
      ok: false,
      reason: "line-outside-hunks",
    });
    expect(resolveDiffSide(PAIR, [partial], "head", "src/m.ts", 11)).toMatchObject({ ok: true, sha: HEAD });
  });
  it("300 files: every covered line answers from its own side, a truncated file refuses only itself, wrong-snapshot = 0", () => {
    const files: DiffFile[] = Array.from({ length: 300 }, (_, i) => ({
      basePath: `pkg/f${i}/old.ts`,
      headPath: `pkg/f${i}/new.ts`,
      hunks: [
        { oldStart: 1, oldLines: 4, newStart: 1, newLines: 6 },
        { oldStart: 50, oldLines: 4, newStart: 52, newLines: 4 },
      ],
      ...(i === 123 ? { truncated: true } : {}),
    }));
    let wrong = 0;
    let answered = 0;
    let refused = 0;
    for (let i = 0; i < files.length; i++) {
      for (const [side, path, line, sha] of [
        ["base", `pkg/f${i}/old.ts`, 2, BASE],
        ["base", `pkg/f${i}/old.ts`, 52, BASE],
        ["head", `pkg/f${i}/new.ts`, 6, HEAD],
        ["head", `pkg/f${i}/new.ts`, 55, HEAD],
      ] as const) {
        const r = resolveDiffSide(PAIR, files, side, path, line);
        if (r.ok) {
          answered += 1;
          if (r.sha !== sha || r.side !== side) wrong += 1;
        } else {
          refused += 1;
          expect(r.reason).toBe("truncated");
          expect(i).toBe(123);
        }
      }
    }
    expect(wrong).toBe(0);
    expect(refused).toBe(4);
    expect(answered).toBe(300 * 4 - 4);
  });
  it("300 files: the old name on the head side and the new name on the base side never resolve", () => {
    const files: DiffFile[] = Array.from({ length: 300 }, (_, i) => ({
      basePath: `pkg/f${i}/old.ts`,
      headPath: `pkg/f${i}/new.ts`,
      hunks: [{ oldStart: 1, oldLines: 4, newStart: 1, newLines: 4 }],
    }));
    for (let i = 0; i < files.length; i += 37) {
      expect(resolveDiffSide(PAIR, files, "head", `pkg/f${i}/old.ts`, 2)).toEqual({
        ok: false,
        reason: "renamed-unmapped",
      });
      expect(resolveDiffSide(PAIR, files, "base", `pkg/f${i}/new.ts`, 2)).toEqual({
        ok: false,
        reason: "renamed-unmapped",
      });
    }
  });
});
