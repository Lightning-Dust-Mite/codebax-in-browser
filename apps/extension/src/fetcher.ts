// Snapshot download (threat model T1/T4/T5, CIB-26): codeload tarball by commit SHA, from an extension context only.
// The page origin cannot fetch codeload (CORS), so this runs in the service worker or an extension page. It sends no
// credentials and no referrer, accepts only allow-listed hosts (including after redirects), and reports every failure as a
// typed outcome that carries no URL, so nothing token-bearing or repository-identifying reaches a log by accident.

export const ALLOWED_HOSTS: readonly string[] = [
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
];

const SHA = /^[0-9a-f]{40}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const DAY_MS = 86_400_000;

/** `https` + an allow-listed host, no port, no credentials. */
export function isAllowedUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    ALLOWED_HOSTS.includes(url.hostname)
  );
}

/** The immutable tarball URL of a commit, or null for any identifier that is not a plain owner/repo/40-hex SHA. */
export function codeloadUrl(owner: string, repo: string, sha: string): string | null {
  if (owner.length > 39 || !OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === ".." || !SHA.test(sha))
    return null;
  return `https://codeload.github.com/${owner}/${repo}/tar.gz/${sha}`;
}

export type FetchOutcome =
  | { kind: "ok"; tar: ReadableStream<Uint8Array>; compressedBytes?: number }
  | { kind: "not-found" }
  | { kind: "rate-limited"; retryAfterMs?: number }
  | { kind: "too-large"; contentLength: number }
  | { kind: "off-allowlist" }
  | { kind: "invalid-target" }
  | { kind: "http-error"; status: number }
  | { kind: "network-error"; aborted: boolean };

export type FetchOptions = {
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  /** Refuse a download whose declared compressed size is larger (the tar reader's own caps bound the rest). */
  maxCompressedBytes?: number;
  now?: () => number;
};

function retryAfterMs(res: Response, now: number): number | undefined {
  const raw = res.headers.get("retry-after");
  if (raw !== null) {
    const seconds = Number(raw);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - now;
    if (Number.isFinite(ms)) return Math.min(Math.max(ms, 0), DAY_MS);
  }
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (res.headers.get("x-ratelimit-reset") !== null && Number.isFinite(reset))
    return Math.min(Math.max(reset * 1000 - now, 0), DAY_MS);
  return undefined;
}

/** Download and gunzip a commit tarball. Never throws for network, HTTP or policy failures: each is an outcome. */
export async function fetchSnapshotTar(
  owner: string,
  repo: string,
  sha: string,
  options: FetchOptions = {},
): Promise<FetchOutcome> {
  const url = codeloadUrl(owner, repo, sha);
  if (url === null || !isAllowedUrl(url)) return { kind: "invalid-target" };
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "GET",
      credentials: "omit",
      redirect: "follow",
      referrerPolicy: "no-referrer",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch {
    return { kind: "network-error", aborted: options.signal?.aborted === true };
  }
  // A redirect may have led somewhere else: the final URL is checked before a single body byte is used.
  if (res.url !== "" && !isAllowedUrl(res.url)) {
    void res.body?.cancel().catch(() => undefined);
    return { kind: "off-allowlist" };
  }
  if (res.status === 404 || res.status === 410) return { kind: "not-found" };
  if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) {
    void res.body?.cancel().catch(() => undefined);
    const wait = retryAfterMs(res, now());
    return wait === undefined ? { kind: "rate-limited" } : { kind: "rate-limited", retryAfterMs: wait };
  }
  if (!res.ok || res.body === null) {
    void res.body?.cancel().catch(() => undefined);
    return { kind: "http-error", status: res.status };
  }
  const declared = res.headers.get("content-length");
  const length = declared === null ? undefined : Number(declared);
  const cap = options.maxCompressedBytes ?? 200_000_000;
  if (length !== undefined && Number.isFinite(length) && length > cap) {
    void res.body.cancel().catch(() => undefined);
    return { kind: "too-large", contentLength: length };
  }
  const gunzip = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const tar = (res.body as ReadableStream<Uint8Array>).pipeThrough(gunzip);
  return length !== undefined && Number.isFinite(length)
    ? { kind: "ok", tar, compressedBytes: length }
    : { kind: "ok", tar };
}
