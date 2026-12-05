// Parse a GitHub file-view URL. Pure and dependency-free: runs in the content-script bootstrap, so it must stay tiny.
// The commit SHA of a route is taken ONLY from the URL path. A commit SHA the page displays is never read here: it travels separately
// as an untrusted hint that can only make the service worker refuse and never selects a commit (threat model T3, CIB-25).
// `new URL()` already normalizes dot segments (including %2e forms) and strips query/hash before we see the pathname.

export type BlobRoute = {
  owner: string;
  repo: string;
  /** Raw "<ref>/<path...>" remainder, decoded once. Branch names may contain "/", so a non-SHA ref cannot be split here. */
  refAndPath: string;
  /**
   * A 40-hex first segment, as CLAIMED by the URL. A branch can be named like a SHA, so the service worker must verify it
   * against the repository before trusting it (threat model T3).
   */
  sha?: string;
  /** File path (decoded ONCE; never decode again) when `sha` is present. */
  path?: string;
  /** Same file path with every segment re-encoded with encodeURIComponent: use this to build request URLs. */
  encodedPath?: string;
};

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/; // no leading/trailing hyphen (consecutive hyphens exist on older accounts); length checked below
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
/** A full lower-case commit SHA, matched exactly: no case folding, no trimming, no abbreviation. */
export const SHA40 = /^[0-9a-f]{40}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

export function parseGithubUrl(href: string): BlobRoute | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  )
    return null;

  const raw = url.pathname.split("/"); // ["", owner, repo, "blob", ...rest]
  if (raw.length < 6 || raw[0] !== "" || raw[3] !== "blob") return null;
  const segments: string[] = [];
  for (const part of raw.slice(1)) {
    let seg: string;
    try {
      seg = decodeURIComponent(part);
    } catch {
      return null;
    }
    // Reject empty segments, separators and control characters smuggled through percent-encoding.
    if (seg === "" || seg.includes("/") || seg.includes("\\") || CONTROL.test(seg)) return null;
    segments.push(seg);
  }
  const [owner, repo, , ...rest] = segments;
  if (owner === undefined || repo === undefined || owner.length > 39 || !OWNER.test(owner) || !REPO.test(repo))
    return null;
  if (rest.length < 2) return null; // need at least <ref>/<file>
  const refAndPath = rest.join("/");
  const first = rest[0] as string;
  if (SHA40.test(first)) {
    const fileSegments = rest.slice(1);
    return {
      owner,
      repo,
      refAndPath,
      sha: first,
      path: fileSegments.join("/"),
      encodedPath: fileSegments.map(encodeURIComponent).join("/"),
    };
  }
  return { owner, repo, refAndPath };
}
