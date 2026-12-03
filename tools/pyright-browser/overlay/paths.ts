// Pure path classification for the CodeBax overlay (CIB-75, ADR 0003 addendum, ADR 0004 convention 5). NO imports from Pyright, so the
// unit tests run without the pinned checkout and the engine and the tests use the same code. Copied into the checkout by build.ts.
//
// A path is accepted only if it is ALREADY normalised: this module rejects `.`/`..` segments, empty segments (doubled or trailing
// separators), backslashes, percent forms and control characters instead of normalising them into something acceptable. Matching is case
// exact and by whole segments, never by string prefix length (`/repository/x` is not under `/repo`, `/typeshed/stdlibx` is not stdlib).
// The roots equal the constants of snapshotFileSystem.ts (a test asserts it); they are repeated here because the checkout compiles with
// extensionless imports while the tool's own tsconfig needs `.ts` ones, so a pure module cannot import a sibling from both.
export const REPO_ROOT = "/repo";
export const TYPESHED_ROOT = "/typeshed";
export const STDLIB_ROOT = `${TYPESHED_ROOT}/stdlib`;

export const INVALID_REASONS = [
  "not-a-string",
  "not-absolute",
  "control-character",
  "backslash",
  "percent",
  "empty-segment",
  "dot-segment",
  "root-itself",
  "outside-roots",
] as const;
export type InvalidReason = (typeof INVALID_REASONS)[number];

export type PathClass =
  /** Strictly under `/repo/`; `key` is the repo-relative snapshot key. Whether the key exists in the snapshot is the caller's check. */
  | { kind: "repo"; key: string }
  /** Under `/typeshed/stdlib/` (marker `stdlib`) or `/typeshed/stubs/` (marker `third-party`). Never a repository navigation target. */
  | { kind: "external"; marker: "stdlib" | "third-party"; rel: string }
  | { kind: "invalid"; reason: InvalidReason };

const STUBS_ROOT = `${TYPESHED_ROOT}/stubs`;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The reason a relative, `/`-separated string is not a valid snapshot key, or undefined if it is one. */
export function snapshotKeyProblem(key: unknown): InvalidReason | undefined {
  if (typeof key !== "string") return "not-a-string";
  if (key === "") return "root-itself";
  if (CONTROL.test(key)) return "control-character";
  if (key.includes("\\")) return "backslash";
  if (key.includes("%")) return "percent";
  if (key.startsWith("/")) return "empty-segment"; // an absolute path is not a key
  for (const seg of key.split("/")) {
    if (seg === "") return "empty-segment";
    if (seg === "." || seg === "..") return "dot-segment";
  }
  return undefined;
}

export const isSnapshotKey = (key: unknown): key is string => snapshotKeyProblem(key) === undefined;

function under(root: string, p: string): string | undefined {
  return p.startsWith(`${root}/`) ? p.slice(root.length + 1) : undefined;
}

/** Classifies an absolute file path as served by the overlay (`/repo/...`, `/typeshed/stdlib/...`). */
export function classifyPath(p: unknown): PathClass {
  if (typeof p !== "string") return { kind: "invalid", reason: "not-a-string" };
  if (!p.startsWith("/")) return { kind: "invalid", reason: "not-absolute" };
  if (CONTROL.test(p)) return { kind: "invalid", reason: "control-character" };
  if (p.includes("\\")) return { kind: "invalid", reason: "backslash" };
  if (p.includes("%")) return { kind: "invalid", reason: "percent" };
  const segments = p.slice(1).split("/");
  if (segments.includes("")) return { kind: "invalid", reason: "empty-segment" };
  if (segments.some((s) => s === "." || s === "..")) return { kind: "invalid", reason: "dot-segment" };
  if (p === REPO_ROOT || p === TYPESHED_ROOT || p === STDLIB_ROOT || p === STUBS_ROOT)
    return { kind: "invalid", reason: "root-itself" };
  const key = under(REPO_ROOT, p);
  if (key !== undefined) return { kind: "repo", key };
  const std = under(STDLIB_ROOT, p);
  if (std !== undefined) return { kind: "external", marker: "stdlib", rel: std };
  const stub = under(STUBS_ROOT, p);
  if (stub !== undefined) return { kind: "external", marker: "third-party", rel: stub };
  return { kind: "invalid", reason: "outside-roots" };
}

/** The absolute path of a snapshot key; throws on an invalid key so a hostile key can never be mapped under `/repo`. */
export function repoPathOf(key: string): string {
  const problem = snapshotKeyProblem(key);
  if (problem !== undefined) throw new RangeError(`invalid snapshot key (${problem}): ${JSON.stringify(key)}`);
  return `${REPO_ROOT}/${key}`;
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
  /** Declared in typeshed (stdlib or third-party stubs): labelled, never navigated, and carries NO path. */
  | { classification: "external"; marker: "stdlib" | "third-party" }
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
  | { kind: "external"; marker: "stdlib" | "third-party" }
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
