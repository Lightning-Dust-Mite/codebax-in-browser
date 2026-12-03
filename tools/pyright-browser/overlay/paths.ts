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
