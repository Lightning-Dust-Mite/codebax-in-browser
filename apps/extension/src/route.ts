// Parse a GitHub file-view URL. Pure and dependency-free: runs in the content-script bootstrap, so it must stay tiny.
// The commit SHA is taken ONLY from the URL path (never from page DOM text, which is untrusted; threat model T3).

export type BlobRoute = {
  owner: string;
  repo: string;
  /** Raw "<ref>/<path...>" remainder. Branch names may contain "/", so a non-SHA ref cannot be split here. */
  refAndPath: string;
  /** Present only when the first segment is a full 40-hex commit SHA. */
  sha?: string;
  /** File path when `sha` is present (path after the SHA), else undefined. */
  path?: string;
};

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;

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
    // Reject traversal, empty segments and separators smuggled through percent-encoding.
    if (seg === "" || seg === "." || seg === ".." || seg.includes("/") || seg.includes("\\") || seg.includes("\0"))
      return null;
    segments.push(seg);
  }
  const [owner, repo, , ...rest] = segments;
  if (
    owner === undefined ||
    repo === undefined ||
    !OWNER.test(owner) ||
    !REPO.test(repo) ||
    repo === "." ||
    repo === ".."
  )
    return null;
  if (rest.length < 2) return null; // need at least <ref>/<file>
  const refAndPath = rest.join("/");
  const first = rest[0] as string;
  if (SHA.test(first)) return { owner, repo, refAndPath, sha: first, path: rest.slice(1).join("/") };
  return { owner, repo, refAndPath };
}
