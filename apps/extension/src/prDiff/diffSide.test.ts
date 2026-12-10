import { describe, expect, it } from "vitest";
import { type CommitPair, type DiffFile, type DiffSide, resolveDiffSide } from "./diffSide";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const PAIR: CommitPair = { mergeBaseSha: BASE, headSha: HEAD };

// Old lines 10-14 map to new lines 10-16: a deletion of 2 and an addition of 4 are inside one hunk.
const modified: DiffFile = {
  basePath: "src/a.ts",
  headPath: "src/a.ts",
  hunks: [{ oldStart: 10, oldLines: 5, newStart: 10, newLines: 7 }],
};
const renamedEdited: DiffFile = {
  basePath: "src/old.ts",
  headPath: "lib/new.ts",
  hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4 }],
};
const pureRename: DiffFile = { basePath: "src/p.ts", headPath: "src/q.ts", hunks: [] };
const added: DiffFile = { headPath: "src/add.ts", hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 20 }] };
const deleted: DiffFile = { basePath: "src/del.ts", hunks: [{ oldStart: 1, oldLines: 20, newStart: 0, newLines: 0 }] };
const FILES = [modified, renamedEdited, pureRename, added, deleted];

type Row = [name: string, files: DiffFile[], side: DiffSide, path: string, line: number, expected: object];
const ok = (side: DiffSide, sha: string, path: string, line: number) => ({ ok: true, side, sha, path, line });
const no = (reason: string) => ({ ok: false, reason });

describe("resolveDiffSide: positive mapping", () => {
  const rows: Row[] = [
    [
      "base side of a modified file uses the base commit",
      FILES,
      "base",
      "src/a.ts",
      10,
      ok("base", BASE, "src/a.ts", 10),
    ],
    [
      "head side of a modified file uses the head commit",
      FILES,
      "head",
      "src/a.ts",
      16,
      ok("head", HEAD, "src/a.ts", 16),
    ],
    [
      "base line beyond the base hunk range is refused even though the head range covers it",
      FILES,
      "base",
      "src/a.ts",
      15,
      no("line-outside-hunks"),
    ],
    ["renamed file, base side uses the old path", FILES, "base", "src/old.ts", 2, ok("base", BASE, "src/old.ts", 2)],
    ["renamed file, head side uses the new path", FILES, "head", "lib/new.ts", 4, ok("head", HEAD, "lib/new.ts", 4)],
    ["added file, head side", FILES, "head", "src/add.ts", 20, ok("head", HEAD, "src/add.ts", 20)],
    ["deleted file, base side", FILES, "base", "src/del.ts", 1, ok("base", BASE, "src/del.ts", 1)],
  ];
  it.each(rows)("%s", (_n, files, side, path, line, expected) => {
    expect(resolveDiffSide(PAIR, files, side, path, line)).toEqual(expected);
  });
});

describe("resolveDiffSide: fail-closed negative controls", () => {
  const rows: Row[] = [
    ["added file has no base side", FILES, "base", "src/add.ts", 1, no("missing-side")],
    ["deleted file has no head side", FILES, "head", "src/del.ts", 1, no("missing-side")],
    ["path absent from the diff", FILES, "head", "src/none.ts", 1, no("missing-side")],
    ["old name asked on the head side of a rename", FILES, "head", "src/old.ts", 1, no("renamed-unmapped")],
    ["new name asked on the base side of a rename", FILES, "base", "lib/new.ts", 1, no("renamed-unmapped")],
    ["pure rename has no hunk to anchor", FILES, "head", "src/q.ts", 1, no("renamed-unmapped")],
    ["binary file", [{ ...modified, binary: true }], "head", "src/a.ts", 10, no("binary")],
    [
      "truncated diff, even for a line inside a loaded hunk",
      [{ ...modified, truncated: true }],
      "head",
      "src/a.ts",
      10,
      no("truncated"),
    ],
    ["line before every hunk", FILES, "head", "src/a.ts", 9, no("line-outside-hunks")],
    ["line after every hunk", FILES, "head", "src/a.ts", 17, no("line-outside-hunks")],
    ["line zero", FILES, "head", "src/a.ts", 0, no("line-outside-hunks")],
    ["fractional line", FILES, "head", "src/a.ts", 10.5, no("line-outside-hunks")],
    ["NaN line", FILES, "head", "src/a.ts", Number.NaN, no("line-outside-hunks")],
    [
      "zero-length hunk covers nothing",
      [{ headPath: "z.ts", hunks: [{ oldStart: 0, oldLines: 0, newStart: 5, newLines: 0 }] }],
      "head",
      "z.ts",
      5,
      no("line-outside-hunks"),
    ],
    ["same path twice on the requested side", [modified, { ...modified }], "head", "src/a.ts", 10, no("ambiguous")],
    [
      "overlapping hunks both cover the line",
      [
        {
          ...modified,
          hunks: [
            { oldStart: 1, oldLines: 9, newStart: 1, newLines: 9 },
            { oldStart: 5, oldLines: 9, newStart: 5, newLines: 9 },
          ],
        },
      ],
      "head",
      "src/a.ts",
      6,
      no("ambiguous"),
    ],
    ["unsafe path", FILES, "head", "../etc/passwd", 1, no("unsafe-path")],
    ["empty path", FILES, "head", "", 1, no("unsafe-path")],
  ];
  it.each(rows)("%s", (_n, files, side, path, line, expected) => {
    expect(resolveDiffSide(PAIR, files, side, path, line)).toEqual(expected);
  });

  const badPairs: [string, unknown][] = [
    ["abbreviated head", { mergeBaseSha: BASE, headSha: HEAD.slice(0, 7) }],
    ["upper-case base", { mergeBaseSha: BASE.toUpperCase(), headSha: HEAD }],
    ["empty base", { mergeBaseSha: "", headSha: HEAD }],
    ["non-hex head", { mergeBaseSha: BASE, headSha: "g".repeat(40) }],
    ["array base", { mergeBaseSha: [BASE], headSha: HEAD }],
    ["array head", { mergeBaseSha: BASE, headSha: [HEAD] }],
    ["toString object base", { mergeBaseSha: { toString: () => BASE }, headSha: HEAD }],
    ["toString object head", { mergeBaseSha: BASE, headSha: { toString: () => HEAD } }],
  ];
  it.each(badPairs)("bad commit pair: %s", (_n, pair) => {
    expect(resolveDiffSide(pair as CommitPair, FILES, "head", "src/a.ts", 10)).toEqual(no("bad-sha"));
    expect(resolveDiffSide(pair as CommitPair, FILES, "base", "src/a.ts", 10)).toEqual(no("bad-sha"));
  });
});

describe("resolveDiffSide: wrong-snapshot = 0", () => {
  it("never returns the other side's commit for any line of any fixture file", () => {
    let wrong = 0;
    let successes = 0;
    for (const file of FILES) {
      for (const side of ["base", "head"] as const) {
        const path = side === "base" ? file.basePath : file.headPath;
        if (path === undefined) continue;
        for (let line = 0; line < 40; line++) {
          const r = resolveDiffSide(PAIR, FILES, side, path, line);
          if (!r.ok) continue;
          successes++;
          if (r.sha !== (side === "base" ? BASE : HEAD) || r.side !== side || r.path !== path || r.line !== line)
            wrong++;
        }
      }
    }
    expect(successes).toBeGreaterThan(0);
    expect(wrong).toBe(0);
  });

  it("identical base and head SHAs still report the requested side", () => {
    const same = { mergeBaseSha: BASE, headSha: BASE };
    expect(resolveDiffSide(same, FILES, "base", "src/a.ts", 10)).toEqual(ok("base", BASE, "src/a.ts", 10));
  });
});

describe("resolveDiffSide: malformed input refuses (bad-input)", () => {
  const h = (o: object) => [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, ...o }];
  const file = (o: object) => [{ basePath: "m.ts", headPath: "m.ts", hunks: h({}), ...o }] as unknown as DiffFile[];
  const rows: [string, unknown, unknown, DiffFile[]][] = [
    ["side is a typo", "Head", 2, file({})],
    ["side is undefined", undefined, 2, file({})],
    ["side is a number", 1, 2, file({})],
    ["hunk start 0 with positive length (head)", "head", 1, file({ hunks: h({ newStart: 0 }) })],
    ["hunk start 0 with positive length (base)", "base", 1, file({ hunks: h({ oldStart: 0 }) })],
    ["negative start", "head", 1, file({ hunks: h({ newStart: -2, newLines: 5 }) })],
    ["negative length", "head", 1, file({ hunks: h({ newLines: -1 }) })],
    ["fractional start", "head", 1, file({ hunks: h({ newStart: 1.5 }) })],
    ["string length", "head", 1, file({ hunks: h({ newLines: "3" }) })],
    ["NaN start", "head", 1, file({ hunks: h({ newStart: Number.NaN }) })],
    ["hunks is not an array", "head", 1, file({ hunks: "x" })],
    ["hunks missing", "head", 1, file({ hunks: undefined })],
    ["hunk is null", "head", 1, file({ hunks: [null] })],
    ["truncated is a string", "head", 1, file({ truncated: "no" })],
    ["truncated is a number", "head", 1, file({ truncated: 0 })],
    ["binary is a string", "head", 1, file({ binary: "false" })],
    ["headPath is a number", "head", 1, file({ headPath: 7 })],
    ["malformed sibling file poisons the diff", "head", 1, [...file({}), ...file({ hunks: null })]],
    ["file entry is null", "head", 1, [null as unknown as DiffFile]],
  ];
  it.each(rows)("%s", (_n, side, line, files) => {
    expect(resolveDiffSide(PAIR, files, side as DiffSide, "m.ts", line as number)).toEqual(no("bad-input"));
  });

  it("files that is not an array refuses", () => {
    expect(resolveDiffSide(PAIR, "x" as unknown as DiffFile[], "head", "m.ts", 1)).toEqual(no("bad-input"));
  });

  it("non-string path refuses without throwing", () => {
    expect(resolveDiffSide(PAIR, FILES, "head", 5 as unknown as string, 1)).toEqual(no("unsafe-path"));
  });

  it("same path with no hunks (mode-only change) has no line to map", () => {
    const modeOnly: DiffFile = { basePath: "m.ts", headPath: "m.ts", hunks: [] };
    expect(resolveDiffSide(PAIR, [modeOnly], "head", "m.ts", 1)).toEqual(no("line-outside-hunks"));
    expect(resolveDiffSide(PAIR, [modeOnly], "base", "m.ts", 1)).toEqual(no("line-outside-hunks"));
  });
});
