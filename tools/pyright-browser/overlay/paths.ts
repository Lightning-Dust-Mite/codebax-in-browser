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

// ---- Result shaping for the definitions and references API (CIB-75) ----
// The shapes match the product contract in apps/extension/src/indexer/py/port.ts (`PyOccurrence`/`PyTarget`: 1-based line, 0-based UTF-16
// column, snapshot-key paths) without importing it, so the build tool and the extension stay independent.

export type NavPosition = { path: string; line: number; col: number };

export const UNAVAILABLE_REASONS = ["malformed-path", "outside-snapshot", "not-in-snapshot", "bad-position"] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

/** One declaration location, classified. `repo` is the only classification that may be navigated to. */
export type NavLocation =
  | { classification: "repo"; at: NavPosition; isClass: boolean }
  /** Declared in typeshed stdlib: labelled, never navigated, and carries NO path. */
  | { classification: "external"; marker: "stdlib" }
  | { classification: "unavailable"; reason: UnavailableReason; detail?: InvalidReason };

/** A raw Pyright declaration location: the URI scheme and path, and a 0-based line and UTF-16 character. */
export type RawLocation = { scheme: string; path: string; line: number; character: number; isClass?: boolean };

const isNonNegInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/**
 * Classifies one raw location. A repository result needs: a `file` URI, a path strictly under `/repo/`, a key that IS in the snapshot
 * (`has`), and an in-range position. Anything else is `unavailable` (malformed or outside the served roots) or `external` (typeshed).
 */
export function classifyLocation(raw: RawLocation, has: (key: string) => boolean): NavLocation {
  if (raw.scheme !== "file") return { classification: "unavailable", reason: "outside-snapshot" };
  const c = classifyPath(raw.path);
  if (c.kind === "invalid") {
    return c.reason === "outside-roots"
      ? { classification: "unavailable", reason: "outside-snapshot", detail: c.reason }
      : { classification: "unavailable", reason: "malformed-path", detail: c.reason };
  }
  if (c.kind === "external") return { classification: "external", marker: c.marker };
  if (!has(c.key)) return { classification: "unavailable", reason: "not-in-snapshot" };
  if (!isNonNegInt(raw.line) || !isNonNegInt(raw.character) || raw.line >= 0x7fffffff) {
    return { classification: "unavailable", reason: "bad-position" };
  }
  return {
    classification: "repo",
    at: { path: c.key, line: raw.line + 1, col: raw.character },
    isClass: raw.isClass === true,
  };
}

export type NavTarget =
  | { kind: "definition"; at: NavPosition; multi?: true }
  | { kind: "constructor"; cls: NavPosition }
  | { kind: "external"; marker: "stdlib" }
  | {
      kind: "abstain";
      reason: "import-unresolved" | "no-declaration" | "no-symbol" | "target-outside-snapshot";
    };

/**
 * Folds the classified declarations of ONE occurrence into the product target (ADR 0004). Repository targets win over external ones
 * (a repo `.pyi` or source beside a typeshed stub is still repository navigation); with several repository targets the first is `at`
 * and `multi` is set. A constructor call whose repository targets are all classes maps to the class. Nothing repository-shaped is ever
 * produced from an `external` or `unavailable` location.
 */
export function toNavTarget(
  locations: readonly NavLocation[],
  ctx: { constructorCall: boolean; unresolvedImport: boolean },
): NavTarget {
  const repo = locations.filter(
    (l): l is Extract<NavLocation, { classification: "repo" }> => l.classification === "repo",
  );
  const first = repo[0];
  if (first !== undefined) {
    if (ctx.constructorCall && repo.every((l) => l.isClass)) return { kind: "constructor", cls: first.at };
    return repo.length > 1 ? { kind: "definition", at: first.at, multi: true } : { kind: "definition", at: first.at };
  }
  const external = locations.find(
    (l): l is Extract<NavLocation, { classification: "external" }> => l.classification === "external",
  );
  if (external !== undefined) return { kind: "external", marker: external.marker };
  if (locations.length > 0) return { kind: "abstain", reason: "target-outside-snapshot" };
  return { kind: "abstain", reason: ctx.unresolvedImport ? "import-unresolved" : "no-declaration" };
}

/** Converts a position given as 1-based line and 0-based column to Pyright's 0-based pair, or undefined when it is not representable. */
export function toPyrightPosition(line: unknown, col: unknown): { line: number; character: number } | undefined {
  if (!isNonNegInt(line) || line < 1 || !isNonNegInt(col)) return undefined;
  return { line: line - 1, character: col };
}

export type NavReference = { path: string; line: number; start: number; end: number };

/**
 * Keeps only references that lie in the snapshot, converted to 1-based lines, deduplicated and sorted. `dropped` counts what was
 * rejected (external, malformed or multi-line ranges), so a consumer can see that the list is not complete rather than assume it is.
 */
export function toNavReferences(
  raw: readonly {
    scheme: string;
    path: string;
    start: { line: number; character: number };
    end: { line: number; character: number };
  }[],
  has: (key: string) => boolean,
): { references: NavReference[]; dropped: number } {
  const seen = new Set<string>();
  const references: NavReference[] = [];
  let dropped = 0;
  for (const r of raw) {
    const loc = classifyLocation(
      { scheme: r.scheme, path: r.path, line: r.start.line, character: r.start.character },
      has,
    );
    const single = r.end.line === r.start.line && r.end.character > r.start.character;
    if (loc.classification !== "repo" || !single) {
      dropped++;
      continue;
    }
    const key = `${loc.at.path}:${loc.at.line}:${loc.at.col}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push({ path: loc.at.path, line: loc.at.line, start: loc.at.col, end: r.end.character });
  }
  references.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || a.start - b.start));
  return { references, dropped };
}
