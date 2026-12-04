// Pure navigation-target decisions (CIB-25, ADR-0004 / ADR-0013). Plain data in, plain data out: this file never navigates, never reads
// the page and imports nothing. NOT WIRED: no caller exists yet, so no production path uses it.
//
// NOTE: `target` carries no sha. The wiring slice MUST verify that the index/reply sha equals the displayed page sha before calling
// `decideNavigation`; this file only checks that `current.sha` is well-formed, not that it is the commit the target came from.
// Wrong-commit navigation is release-blocking.

/** Inclusive upper bound for a line number in a produced anchor; anything larger is refused rather than clamped. */
export const MAX_LINE = 1_000_000;

const SHA = /^[0-9a-f]{40}$/;
/** GitHub login shape: 1..39 characters, alphanumeric or hyphen, no leading or trailing hyphen. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
/** 1..100 characters of `[A-Za-z0-9._-]`; a name made only of dots is refused (dot-segment lookalike). */
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const DOTS_ONLY = /^\.+$/;

/** Upper bound on the whole repository path in UTF-16 code units; longer paths are refused, not truncated. */
export const MAX_PATH = 4096;

/** True if the text holds a C0 control character (including NUL) or DEL. */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

export type CommitRef = {
  readonly owner: string;
  readonly repo: string;
  readonly sha: string;
  readonly path: string;
  readonly line: number;
};

export type NavigationDecision =
  | { readonly kind: "same-file"; readonly line: number }
  | { readonly kind: "cross-file"; readonly url: string };

function validLine(line: unknown): line is number {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= MAX_LINE;
}

/** Percent-encode every segment of a repository path; null for an empty, `.` or `..` segment or text that cannot be encoded. */
function encodePath(path: unknown): string | null {
  if (typeof path !== "string" || path === "" || path.length > MAX_PATH || hasControl(path)) return null;
  const segments = path.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  try {
    return segments.map(encodeURIComponent).join("/");
  } catch {
    return null; // lone surrogate
  }
}

/** Same-origin permalink path to a line at an exact commit; null on any invalid input. `sha` must be 40 lowercase hex, never a ref name. */
export function sameCommitUrl(ref: CommitRef): string | null {
  if (typeof ref !== "object" || ref === null) return null;
  const { owner, repo, sha, path, line } = ref;
  if (typeof owner !== "string" || !OWNER.test(owner)) return null;
  if (typeof repo !== "string" || !REPO.test(repo) || DOTS_ONLY.test(repo)) return null;
  if (typeof sha !== "string" || !SHA.test(sha)) return null;
  if (!validLine(line)) return null;
  const encoded = encodePath(path);
  if (encoded === null) return null;
  return `/${owner}/${repo}/blob/${sha}/${encoded}#L${line}`;
}

/**
 * Decide how a definition target relates to the displayed file. Same path: a line in the current file (no URL). Different path: a
 * permalink at the displayed commit, produced only when `current.sha` is a verified 40-hex SHA. Null for anything invalid.
 */
export function decideNavigation(
  current: { readonly owner: string; readonly repo: string; readonly sha: string; readonly path: string },
  target: { readonly path: string; readonly line: number },
): NavigationDecision | null {
  if (typeof current !== "object" || current === null || typeof target !== "object" || target === null) return null;
  if (!validLine(target.line)) return null;
  if (encodePath(target.path) === null || encodePath(current.path) === null) return null;
  if (typeof current.sha !== "string" || !SHA.test(current.sha)) return null;
  if (target.path === current.path) return { kind: "same-file", line: target.line };
  const url = sameCommitUrl({
    owner: current.owner,
    repo: current.repo,
    sha: current.sha,
    path: target.path,
    line: target.line,
  });
  return url === null ? null : { kind: "cross-file", url };
}
