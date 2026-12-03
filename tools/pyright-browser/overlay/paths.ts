// Pure path classification for the CodeBax overlay (CIB-75, ADR 0003 addendum, ADR 0004 convention 5). NO imports at all (not even from
// Pyright or a sibling: the checkout compiles with extensionless imports while the tool's tsconfig needs `.ts` ones), so the unit tests run
// without the pinned checkout and the engine and the tests use the same code. Copied into the checkout by build.ts.
//
// PER-PATH vs PER-SNAPSHOT. `classifyPath` and `snapshotKeyProblem` judge ONE string and know nothing about the other files. The extractor
// (apps/extension/src/analyzer/protocol.ts `parseEntries`) also rejects a snapshot in which two paths differ only by case; that is a property of
// the whole key set, checked by `validateSnapshotKeys`/`snapshotCollisions`. Nothing calls them yet: the engine PR (the next in this stack) runs
// `validateSnapshotKeys` at engine creation.
//
// REPOSITORY KEYS: `snapshotKeyProblem` accepts exactly what the extractor's `isSafePath` (protocol.ts) accepts (NFC, well-formed UTF-16, no
// control, C1, format or bidi characters, no drive letter, no leading, empty, `.` or `..` segment, no backslash, length caps in UTF-16 units and
// UTF-8 bytes). There is no stricter rule left; a parity test asserts equivalence over a corpus and fails if this module is ever looser OR stricter.
//
// PERCENT: a literal `%` is an ordinary character (`100%.py`, `a%20b.py`, `%2e%2e/x.py` are legitimate file names). Nothing decodes percent
// sequences on the path the overlay uses: `Uri.file(path)` at the pinned Pyright commit (common/uri/uri.ts, lines ~111-125) builds the URI with
// `URI.file(normalizeSlashes(path))`, which stores the path verbatim, and only a string that starts with `file:` goes through `URI.parse`; our
// paths start with `/repo/`. This is verified by READING the source, not by running it; the engine PR adds a round-trip case to the isolated
// smoke (NOT_RUN until it runs). Rejecting `%` would make one legitimate file fail analysis of the whole repository.
//
// PATHS: a path is accepted only if it is ALREADY normalised: `.`/`..` segments, empty segments (doubled or trailing separators) and the
// rules above are rejected instead of normalised into something acceptable. Matching is case exact and by whole segments, never by string
// prefix (`/repository/x` is not under `/repo`, `/typeshed/stdlibx` is not stdlib). Only `/repo` and `/typeshed/stdlib` are served by the
// overlay file system, so only those two roots exist; `/typeshed/stubs` is NOT served and classifies as outside the roots.
// The roots equal the constants of snapshotFileSystem.ts (a test asserts it).
export const REPO_ROOT = "/repo";
export const TYPESHED_ROOT = "/typeshed";
export const STDLIB_ROOT = `${TYPESHED_ROOT}/stdlib`;

/**
 * Length cap of a snapshot key, in UTF-16 units AND in UTF-8 bytes. Same value as MAX_PATH_BYTES in apps/extension/src/defShard.ts, which
 * protocol.ts uses as LIMITS.maxPath; a parity test reads both sources and asserts the numbers are equal.
 */
export const MAX_KEY_LENGTH = 1024;

export const INVALID_REASONS = [
  "not-a-string",
  "not-absolute",
  "too-long",
  "control-character",
  "backslash",
  "lone-surrogate",
  "not-nfc",
  "format-character",
  "drive-letter",
  "empty-segment",
  "dot-segment",
  "root-itself",
  "outside-roots",
  "case-collision",
] as const;
export type InvalidReason = (typeof INVALID_REASONS)[number];

export type PathClass =
  /** Strictly under `/repo/`; `key` is the repo-relative snapshot key. Whether the key exists in the snapshot is the caller's check. */
  | { kind: "repo"; key: string }
  /** Under `/typeshed/stdlib/`. Never a repository navigation target and carries no path the UI could follow. */
  | { kind: "external"; marker: "stdlib"; rel: string }
  | { kind: "invalid"; reason: InvalidReason };

/** Every rule the classifier applies; all on in production. Tests switch one off at a time to prove the table notices (mutation testing). */
export interface Rules {
  /** Roots match by whole segment (off: plain string prefix, so `/repository/x` is under `/repo`). */
  boundary: boolean;
  /** Case exact (off: `/Repo` and `/REPO` are accepted as roots). */
  caseExact: boolean;
  dotSegments: boolean;
  emptySegments: boolean;
  backslash: boolean;
  /** C0 controls, NUL and DEL. */
  control: boolean;
  /** C1 controls U+0080 to U+009F. */
  c1Control: boolean;
  /** No lone surrogate. */
  wellFormed: boolean;
  nfc: boolean;
  /** Format and bidi characters (zero width, RLO, BOM, ...). */
  formatChars: boolean;
  driveLetter: boolean;
  /** MAX_KEY_LENGTH in UTF-16 units and UTF-8 bytes. */
  length: boolean;
  /** `/repo` and `/typeshed/stdlib` themselves are not files. */
  rootItself: boolean;
  /** DEFECT MODE (default off): collapse `//` and resolve `.`/`..` first, then accept (normalise-then-accept). */
  normaliseThenAccept: boolean;
  /** DEFECT MODE (default off): the original bug, key = path.slice("/repo/".length) for any absolute path. */
  sliceByLength: boolean;
}

export const FULL_RULES: Readonly<Rules> = {
  boundary: true,
  caseExact: true,
  dotSegments: true,
  emptySegments: true,
  backslash: true,
  control: true,
  c1Control: true,
  wellFormed: true,
  nfc: true,
  formatChars: true,
  driveLetter: true,
  length: true,
  rootItself: true,
  normaliseThenAccept: false,
  sliceByLength: false,
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const C0 = /[\u0000-\u001f\u007f]/;
const C1 = /[\u0080-\u009f]/;
// Same set as FORMAT_CHARS in apps/extension/src/analyzer/protocol.ts (a parity test compares the escape lists). Written as a string so a formatter
// cannot rewrite the escapes into invisible literal characters.
const FORMAT_CLASS = "\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff";
const FORMAT_CHARS = new RegExp(`[${FORMAT_CLASS}]`);
const DRIVE_LETTER = /^[A-Za-z]:/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

function normalisePosix(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `/${out.join("/")}`;
}

export interface Classifier {
  classifyPath(p: unknown): PathClass;
  /** The reason a relative, `/`-separated string is not a valid snapshot key, or undefined if it is one. */
  snapshotKeyProblem(key: unknown): InvalidReason | undefined;
}

export function makeClassifier(overrides: Partial<Rules> = {}): Classifier {
  const r: Rules = { ...FULL_RULES, ...overrides };

  /** Character-level rules shared by keys and absolute paths. */
  const charProblem = (s: string): InvalidReason | undefined => {
    if (r.control && C0.test(s)) return "control-character";
    if (r.c1Control && C1.test(s)) return "control-character";
    if (r.backslash && s.includes("\\")) return "backslash";
    if (r.wellFormed && LONE_SURROGATE.test(s)) return "lone-surrogate";
    if (r.nfc && s !== s.normalize("NFC")) return "not-nfc";
    if (r.formatChars && FORMAT_CHARS.test(s)) return "format-character";
    return undefined;
  };

  const segmentProblem = (segments: readonly string[]): InvalidReason | undefined => {
    if (r.emptySegments && segments.includes("")) return "empty-segment";
    if (r.dotSegments && segments.some((s) => s === "." || s === "..")) return "dot-segment";
    return undefined;
  };

  const keyProblem = (key: unknown): InvalidReason | undefined => {
    if (typeof key !== "string") return "not-a-string";
    if (key === "") return "root-itself";
    if (r.length && (key.length > MAX_KEY_LENGTH || utf8Length(key) > MAX_KEY_LENGTH)) return "too-long";
    const chars = charProblem(key);
    if (chars !== undefined) return chars;
    if (r.driveLetter && DRIVE_LETTER.test(key)) return "drive-letter";
    return segmentProblem(key.split("/"));
  };

  /** The part of `p` under `root`, or undefined. */
  const under = (root: string, p: string): string | undefined => {
    const hay = r.caseExact ? p : p.toLowerCase();
    const needle = r.caseExact ? root : root.toLowerCase();
    if (!r.boundary) return hay.startsWith(needle) ? p.slice(root.length + 1) : undefined;
    return hay.startsWith(`${needle}/`) ? p.slice(root.length + 1) : undefined;
  };

  const classifyPath = (input: unknown): PathClass => {
    if (typeof input !== "string") return { kind: "invalid", reason: "not-a-string" };
    let p = input;
    if (r.normaliseThenAccept && p.startsWith("/")) p = normalisePosix(p);
    if (!p.startsWith("/")) return { kind: "invalid", reason: "not-absolute" };
    const chars = charProblem(p);
    if (chars !== undefined) return { kind: "invalid", reason: chars };
    const seg = segmentProblem(p.slice(1).split("/"));
    if (seg !== undefined) return { kind: "invalid", reason: seg };
    if (r.rootItself && (p === REPO_ROOT || p === TYPESHED_ROOT || p === STDLIB_ROOT))
      return { kind: "invalid", reason: "root-itself" };
    if (r.sliceByLength) return { kind: "repo", key: p.slice(REPO_ROOT.length + 1) };
    const key = under(REPO_ROOT, p);
    if (key !== undefined) {
      const problem = keyProblem(key);
      return problem === undefined ? { kind: "repo", key } : { kind: "invalid", reason: problem };
    }
    const std = under(STDLIB_ROOT, p);
    if (std !== undefined) {
      const problem = keyProblem(std);
      return problem === undefined
        ? { kind: "external", marker: "stdlib", rel: std }
        : { kind: "invalid", reason: problem };
    }
    return { kind: "invalid", reason: "outside-roots" };
  };

  return { classifyPath, snapshotKeyProblem: keyProblem };
}

const production = makeClassifier();
export const classifyPath = production.classifyPath;
export const snapshotKeyProblem = production.snapshotKeyProblem;

export const isSnapshotKey = (key: unknown): key is string => snapshotKeyProblem(key) === undefined;

/** The absolute path of a snapshot key; throws on an invalid key so a hostile key can never be mapped under `/repo`. */
export function repoPathOf(key: string): string {
  const problem = snapshotKeyProblem(key);
  if (problem !== undefined) throw new RangeError(`invalid snapshot key (${problem}): ${JSON.stringify(key)}`);
  return `${REPO_ROOT}/${key}`;
}

/** Pairs of keys that differ only by case (or are equal): the extractor refuses such a snapshot (`toLowerCase` folding, as parseEntries). */
export function snapshotCollisions(keys: Iterable<string>): { key: string; other: string }[] {
  const seen = new Map<string, string>();
  const out: { key: string; other: string }[] = [];
  for (const key of keys) {
    const folded = key.toLowerCase();
    const other = seen.get(folded);
    if (other !== undefined) out.push({ key, other });
    else seen.set(folded, key);
  }
  return out;
}

/** Per-snapshot validation: every key valid and no case-insensitive collision. The first problem found, or undefined. */
export function validateSnapshotKeys(keys: Iterable<string>): { reason: InvalidReason; key: string } | undefined {
  const list = [...keys];
  for (const key of list) {
    const reason = snapshotKeyProblem(key);
    if (reason !== undefined) return { reason, key: String(key) };
  }
  const c = snapshotCollisions(list)[0];
  return c === undefined ? undefined : { reason: "case-collision", key: c.key };
}
