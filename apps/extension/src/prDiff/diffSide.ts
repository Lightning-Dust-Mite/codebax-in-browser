// PR diff-side resolver (CIB-50, ADR-0023): which commit snapshot answers a line on the base or head side of a pull-request diff.
// Pure: no DOM, no network, no wiring. The caller passes a parsed diff and a commit pair it has ALREADY confirmed with the repository
// (ADR-0013); this module never chooses a commit from page text. Every doubt is a typed refusal, never a guess and never the other side.

import { isSafePath } from "../pathSafety";
import { SHA40 } from "../route";

export type DiffSide = "base" | "head";

/** One hunk header, `@@ -oldStart,oldLines +newStart,newLines @@`. A zero length covers no line on that side. */
export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number };

export type DiffFile = {
  /** Path on the base side; absent for an added file. */
  basePath?: string;
  /** Path on the head side; absent for a deleted file. */
  headPath?: string;
  binary?: boolean;
  /** The host collapsed, paginated or cut this file's diff: its hunks are incomplete. */
  truncated?: boolean;
  hunks: readonly Hunk[];
};

/** Base and head commits, already confirmed against the repository by the caller. */
export type CommitPair = { baseSha: string; headSha: string };

export type DiffSideRefusal =
  | "bad-sha"
  | "unsafe-path"
  | "missing-side"
  | "renamed-unmapped"
  | "binary"
  | "truncated"
  | "line-outside-hunks"
  | "ambiguous";

export type DiffSideResult =
  | { ok: true; side: DiffSide; sha: string; path: string; line: number }
  | { ok: false; reason: DiffSideRefusal };

const refuse = (reason: DiffSideRefusal): DiffSideResult => ({ ok: false, reason });

function covers(hunk: Hunk, side: DiffSide, line: number): boolean {
  const start = side === "base" ? hunk.oldStart : hunk.newStart;
  const length = side === "base" ? hunk.oldLines : hunk.newLines;
  return (
    Number.isSafeInteger(start) && Number.isSafeInteger(length) && length > 0 && line >= start && line < start + length
  );
}

/**
 * Map a line that is on `side` of the diff, in the file whose path on THAT side is `path`, to the snapshot that holds it:
 * the base side to `pair.baseSha`, the head side to `pair.headSha`.
 */
export function resolveDiffSide(
  pair: CommitPair,
  files: readonly DiffFile[],
  side: DiffSide,
  path: string,
  line: number,
): DiffSideResult {
  if (!SHA40.test(pair.baseSha) || !SHA40.test(pair.headSha)) return refuse("bad-sha");
  if (!isSafePath(path)) return refuse("unsafe-path");

  const onSide = (f: DiffFile): string | undefined => (side === "base" ? f.basePath : f.headPath);
  const matches = files.filter((f) => onSide(f) === path);
  if (matches.length > 1) return refuse("ambiguous");
  const file = matches[0];
  if (file === undefined) {
    // The path may exist in the diff only on the other side of a rename: the caller gave the wrong side's name.
    const other = side === "base" ? (f: DiffFile) => f.headPath : (f: DiffFile) => f.basePath;
    const renamed = files.some((f) => other(f) === path && f.basePath !== undefined && f.headPath !== undefined);
    return refuse(renamed ? "renamed-unmapped" : "missing-side");
  }
  if (file.binary === true) return refuse("binary");
  if (file.truncated === true) return refuse("truncated");
  if (
    file.basePath !== undefined &&
    file.headPath !== undefined &&
    file.basePath !== file.headPath &&
    file.hunks.length === 0
  )
    return refuse("renamed-unmapped"); // pure rename: no changed line to anchor a mapping (ADR-0023 D5)
  if (!Number.isSafeInteger(line) || line < 1) return refuse("line-outside-hunks");

  const inside = file.hunks.filter((h) => covers(h, side, line));
  if (inside.length === 0) return refuse("line-outside-hunks");
  if (inside.length > 1) return refuse("ambiguous");
  return { ok: true, side, sha: side === "base" ? pair.baseSha : pair.headSha, path, line };
}
