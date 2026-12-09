// GitHub REST adapter for the service worker (threat model T3, CIB-25/CIB-26): the `GithubApi` that `resolveRoute` consumes.
// Unauthenticated, credential-free, referrer-free reads of api.github.com only; every failure is a typed result that carries no
// URL, and a rejection never escapes (the resolver tolerates one but treats it as an adapter bug).
//
// PARTIAL real-network smoke evidence (benchmarks/mvp1/SW-SMOKE-RESULTS.md): these requests, not the shipped handler, were run from a
// Chromium extension service worker once, against one repository. api.github.com answered readable JSON without a host permission;
// codeload.github.com probably needs one (only a 404 was observed, no 200 tarball), and `host_permissions` holds only codeload (ADR-0002).
// NOT_VERIFIED: see the smoke file's NOT_VERIFIED section (60/h exhaustion, retry-after, x-ratelimit-reset, content-length, link,
// current CORS policy, the content-script handler path, rename and /repositories/{id} redirects). The unit tests use a fake `fetch`.

import { codeloadUrl, isAllowedUrl } from "./fetcher";
import type { ApiFailure, ApiResult, GithubApi, Head } from "./refResolver";

const API = "https://api.github.com";
const PAGE = 100;
const MAX_BODY_BYTES = 5_000_000;
const SHA = /^[0-9a-f]{40}$/;

/**
 * What a response says about the unauthenticated rate limit, as numbers only (no URL, no header text). Every field but `limited` is
 * present only when the header was a plain decimal number. `resetAtMs` is epoch milliseconds (`x-ratelimit-reset` is in seconds),
 * `retryAfterMs` is a duration (`retry-after` in seconds; the HTTP-date form is not read).
 */
export type RateSignal = { limited: boolean; remaining?: number; resetAtMs?: number; retryAfterMs?: number };

export type GithubApiOptions = {
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  /** Called once per response from api.github.com, before the status is interpreted. Never called with a URL. */
  onRateSignal?: (signal: RateSignal) => void;
};

type Reply = { ok: true; json: unknown; hasNext: boolean } | ApiFailure;

const fail = (reason: ApiFailure["reason"]): ApiFailure => ({ ok: false, reason });

/** A header that is a plain decimal integer of at most `digits` digits, else undefined. */
function headerNumber(res: Response, name: string, digits: number): number | undefined {
  const raw = res.headers.get(name)?.trim();
  return raw !== undefined && raw.length <= digits && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

function rateSignal(res: Response, limited: boolean): RateSignal {
  const remaining = headerNumber(res, "x-ratelimit-remaining", 9);
  const reset = headerNumber(res, "x-ratelimit-reset", 12);
  const retry = headerNumber(res, "retry-after", 7);
  return {
    limited,
    ...(remaining === undefined ? {} : { remaining }),
    ...(reset === undefined ? {} : { resetAtMs: reset * 1000 }),
    ...(retry === undefined ? {} : { retryAfterMs: retry * 1000 }),
  };
}

function validTarget(owner: string, repo: string): boolean {
  return codeloadUrl(owner, repo, "0".repeat(40)) !== null; // the same owner/repo grammar as the tarball URL
}

export function createGithubApi(options: GithubApiOptions = {}): GithubApi {
  const fetchFn = options.fetchFn ?? fetch;
  // Numeric ids learned from `repoId`: every later call for the same owner/repo goes to `/repositories/<id>`, so a rename or a
  // name taken over by another repository between the calls cannot mix two repositories. One instance per resolution.
  const pinned = new Map<string, number>();
  const base = (owner: string, repo: string): string => {
    const id = pinned.get(`${owner}/${repo}`.toLowerCase());
    return id === undefined ? `/repos/${owner}/${repo}` : `/repositories/${id}`;
  };

  // `fresh` is for mutable ref reads: api.github.com sends `cache-control: public, max-age=60` on them, so the default cache mode
  // could serve a branch tip up to 60 s old. `git/commits/<sha>` is immutable and keeps the default.
  async function get(path: string, fresh = false): Promise<Reply> {
    let res: Response;
    try {
      res = await fetchFn(`${API}${path}`, {
        method: "GET",
        credentials: "omit",
        redirect: "follow",
        referrerPolicy: "no-referrer",
        ...(fresh ? { cache: "no-store" as const } : {}),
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
    // A call pinned to `/repositories/<id>` must be answered from exactly that path: a redirect to another repository id would mix two.
    if (path.startsWith("/repositories/") && new URL(res.url).pathname !== path.split("?")[0]) {
      drop();
      return fail("error");
    }
    const limited403 =
      res.status === 403 &&
      (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after") !== null);
    options.onRateSignal?.(rateSignal(res, res.status === 429 || limited403));
    if (res.status === 404 || res.status === 410) {
      drop();
      return fail("not-found");
    }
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
      const text = await readCapped(res);
      if (text === null) return fail("error");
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
    if (!validTarget(owner, repo) || prefix === "" || prefix === "." || prefix === "..") return fail("error"); // dot segments collapse the path
    const reply = await get(
      `${base(owner, repo)}/git/matching-refs/${kind}/${encodeURIComponent(prefix)}?per_page=${PAGE}`,
      true,
    );
    if (!reply.ok) return reply;
    if (!Array.isArray(reply.json)) return fail("error");
    const heads: Head[] = [];
    for (const entry of reply.json as unknown[]) {
      const head = toHead(entry, `refs/${kind}/`);
      if (head === null || !head.name.startsWith(prefix)) return fail("error"); // a shape or a ref we did not ask for is never skipped silently
      heads.push(head);
    }
    return { ok: true, value: { heads, complete: !reply.hasNext && heads.length < PAGE } };
  }

  return {
    async repoId(owner, repo) {
      if (!validTarget(owner, repo)) return fail("error");
      const reply = await get(`/repos/${owner}/${repo}`, true);
      if (!reply.ok) return reply;
      const id = (reply.json as { id?: unknown } | null)?.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return fail("error");
      pinned.set(`${owner}/${repo}`.toLowerCase(), id);
      return { ok: true, value: id };
    },
    pin(owner, repo, id) {
      if (!validTarget(owner, repo) || !Number.isSafeInteger(id) || id <= 0) return; // ignored: later calls then use the names
      pinned.set(`${owner}/${repo}`.toLowerCase(), id);
    },
    async isCommit(owner, repo, sha) {
      if (!validTarget(owner, repo)) return fail("error");
      if (!SHA.test(sha)) return { ok: true, value: false };
      const reply = await get(`${base(owner, repo)}/git/commits/${sha}`);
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

/** The body as text, or null when it exceeds the cap; counts bytes as they stream, so memory stays bounded. */
async function readCapped(res: Response): Promise<string | null> {
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += value.length;
    if (seen > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(seen);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(all);
}
