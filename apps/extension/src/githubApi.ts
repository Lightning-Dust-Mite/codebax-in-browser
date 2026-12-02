// GitHub REST adapter for the service worker (threat model T3, CIB-25/CIB-26): the `GithubApi` that `resolveRoute` consumes.
// Unauthenticated, credential-free, referrer-free reads of api.github.com only; every failure is a typed result that carries no
// URL, and a rejection never escapes (the resolver tolerates one but treats it as an adapter bug).
//
// NOT_VERIFIED against the real API from an extension service worker: whether `host_permissions` for api.github.com are
// required and whether the unauthenticated CORS/rate-limit behaviour matches these assumptions is the CIB-26 manifest and
// real-network smoke work. The unit tests use a fake `fetch`.

import { codeloadUrl, isAllowedUrl } from "./fetcher";
import type { ApiFailure, ApiResult, GithubApi, Head } from "./refResolver";

const API = "https://api.github.com";
const PAGE = 100;
const MAX_BODY_BYTES = 5_000_000;
const SHA = /^[0-9a-f]{40}$/;

export type GithubApiOptions = { fetchFn?: typeof fetch; signal?: AbortSignal };

type Reply = { ok: true; json: unknown; hasNext: boolean } | ApiFailure;

const fail = (reason: ApiFailure["reason"]): ApiFailure => ({ ok: false, reason });

function validTarget(owner: string, repo: string): boolean {
  return codeloadUrl(owner, repo, "0".repeat(40)) !== null; // the same owner/repo grammar as the tarball URL
}

export function createGithubApi(options: GithubApiOptions = {}): GithubApi {
  const fetchFn = options.fetchFn ?? fetch;

  async function get(path: string): Promise<Reply> {
    let res: Response;
    try {
      res = await fetchFn(`${API}${path}`, {
        method: "GET",
        credentials: "omit",
        redirect: "follow",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/vnd.github+json" },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch {
      return fail("error");
    }
    const drop = (): void => void res.body?.cancel().catch(() => undefined);
    // A redirect (a renamed repository) may have led elsewhere; a synthetic response without a URL is refused, not trusted.
    if (res.url === "" || !isAllowedUrl(res.url) || new URL(res.url).hostname !== "api.github.com") {
      drop();
      return fail("error");
    }
    if (res.status === 404 || res.status === 410) {
      drop();
      return fail("not-found");
    }
    const limited403 =
      res.status === 403 &&
      (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after") !== null);
    if (res.status === 429 || limited403) {
      drop();
      return fail("rate-limited");
    }
    if (!res.ok) {
      drop();
      return fail("error");
    }
    const declared = res.headers.get("content-length");
    if (declared !== null && /^\d{1,15}$/.test(declared.trim()) && Number(declared) > MAX_BODY_BYTES) {
      drop();
      return fail("error");
    }
    try {
      const text = await res.text();
      if (text.length > MAX_BODY_BYTES) return fail("error"); // header-independent
      return { ok: true, json: JSON.parse(text) as unknown, hasNext: /rel="next"/.test(res.headers.get("link") ?? "") };
    } catch {
      return fail("error");
    }
  }

  async function matching(
    owner: string,
    repo: string,
    kind: "heads" | "tags",
    prefix: string,
  ): Promise<ApiResult<{ heads: Head[]; complete: boolean }>> {
    if (!validTarget(owner, repo)) return fail("error");
    const reply = await get(
      `/repos/${owner}/${repo}/git/matching-refs/${kind}/${encodeURIComponent(prefix)}?per_page=${PAGE}`,
    );
    if (!reply.ok) return reply;
    if (!Array.isArray(reply.json)) return fail("error");
    const heads: Head[] = [];
    for (const entry of reply.json as unknown[]) {
      const head = toHead(entry, `refs/${kind}/`);
      if (head === null) return fail("error"); // a shape we do not understand is never skipped silently
      heads.push(head);
    }
    return { ok: true, value: { heads, complete: !reply.hasNext && heads.length < PAGE } };
  }

  return {
    async repoId(owner, repo) {
      if (!validTarget(owner, repo)) return fail("error");
      const reply = await get(`/repos/${owner}/${repo}`);
      if (!reply.ok) return reply;
      const id = (reply.json as { id?: unknown } | null)?.id;
      return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? { ok: true, value: id } : fail("error");
    },
    async isCommit(owner, repo, sha) {
      if (!validTarget(owner, repo)) return fail("error");
      if (!SHA.test(sha)) return { ok: true, value: false };
      const reply = await get(`/repos/${owner}/${repo}/git/commits/${sha}`);
      if (!reply.ok) return reply.reason === "not-found" ? { ok: true, value: false } : reply;
      return (reply.json as { sha?: unknown } | null)?.sha === sha ? { ok: true, value: true } : fail("error");
    },
    matchingHeads: (owner, repo, prefix) => matching(owner, repo, "heads", prefix),
    matchingTags: (owner, repo, prefix) => matching(owner, repo, "tags", prefix),
  };
}

function toHead(entry: unknown, prefix: string): Head | null {
  if (typeof entry !== "object" || entry === null) return null;
  const { ref, object } = entry as { ref?: unknown; object?: { sha?: unknown } | null };
  const sha = object?.sha;
  if (typeof ref !== "string" || !ref.startsWith(prefix) || typeof sha !== "string" || !SHA.test(sha)) return null;
  const name = ref.slice(prefix.length);
  return name === "" ? null : { name, sha };
}
