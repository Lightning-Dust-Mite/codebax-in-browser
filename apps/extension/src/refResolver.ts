// Ref resolution for the service worker (threat model T3, CIB-25). Turns a parsed URL route into what the repository itself says:
// the numeric repository id and a `RefResolution` that `identifyCommit` then checks. The page never selects a commit: only the URL
// path (which may CLAIM one) and the answers of the injected API reach this module; a page-observed SHA never does (the caller
// compares it with the result). Pure: the API is a parameter, so every
// failure mode is testable without a network.

import type { BlobRoute } from "./route";
import type { RefResolution } from "./snapshot";

export type ApiFailure = { ok: false; reason: "not-found" | "rate-limited" | "error" };
export type ApiResult<T> = { ok: true; value: T } | ApiFailure;

export type Head = { name: string; sha: string };

/**
 * What the service worker's GitHub adapter must provide (CIB-26 owns the implementation and its conformance tests):
 * - ref names are returned WITHOUT the `refs/heads/` or `refs/tags/` prefix, and the prefix query is URL-encoded;
 * - `matchingHeads`/`matchingTags` page to completion or report `complete: false` (truncation is a refusal, never a guess);
 * - `isCommit` asks for a commit object (`git/commits/<sha>`): tags, trees and blobs answer false;
 * - the later calls are pinned to the numeric repository id when the API allows, so a rename between calls cannot mix repositories;
 * - a rejection is tolerated (mapped to `unavailable` here) but is a bug in the adapter.
 * Tag URLs (`blob/v1.0/...`) are a common GitHub link form and are always refused as `ambiguous` in MVP1.
 */
export interface GithubApi {
  /** Numeric repository id. */
  repoId(owner: string, repo: string): Promise<ApiResult<number>>;
  /** Whether `sha` names a commit of the repository (404 means it does not). */
  isCommit(owner: string, repo: string, sha: string): Promise<ApiResult<boolean>>;
  /**
   * Branches whose name starts with `prefix` (`git/matching-refs/heads/<prefix>`). `complete` is false when the answer may be
   * truncated (paginated); the resolver then refuses instead of guessing, because the longest match could be missing.
   */
  matchingHeads(owner: string, repo: string, prefix: string): Promise<ApiResult<{ heads: Head[]; complete: boolean }>>;
  /** Tags whose name starts with `prefix` (`git/matching-refs/tags/<prefix>`); same truncation contract as `matchingHeads`. */
  matchingTags(owner: string, repo: string, prefix: string): Promise<ApiResult<{ heads: Head[]; complete: boolean }>>;
  /**
   * Pin later calls for `owner/repo` to the numeric repository id `id` without asking the API, exactly as a successful `repoId` does.
   * Used when the id is already known from a memo, so the repository-id read can be skipped.
   */
  pin(owner: string, repo: string, id: number): void;
}

/**
 * Repository facts that change rarely and may be remembered for one window by the caller (see sw/refMemo.ts): the numeric repository
 * id and the names of the tags that start with the route's first path segment. A branch TIP is never one of them: it is read fresh on
 * every resolution.
 */
export type RefFacts = { repoId: number; tagNames: readonly string[] };

/** The repository id alone, remembered by the caller for SHA routes (sw/refMemo.ts `beginRepoId`). Never a tip, tag or ref. */
export type RepoIdRead = { readonly known: number | undefined; save(id: number): void };

export type ResolveFailure = { ok: false; reason: "missing" | "rate-limited" | "unavailable" | "ambiguous" };
export type Resolved = { ok: true; repoId: number; resolution: RefResolution };

/** The longest branch name that is a path-segment prefix of `refAndPath` with a non-empty remainder, or null. */
export function pickLongestBranch(refAndPath: string, heads: readonly Head[]): Head | null {
  let best: Head | null = null;
  for (const head of heads) {
    if (!refAndPath.startsWith(`${head.name}/`) || refAndPath.length === head.name.length + 1) continue;
    if (best === null || head.name.length > best.name.length) best = head;
  }
  return best;
}

/** A ref name that is a whole path-segment prefix of `refAndPath` (with or without a remainder): it could be what the URL names. */
function couldBeRef(refAndPath: string, name: string): boolean {
  return refAndPath === name || refAndPath.startsWith(`${name}/`);
}

function failure(r: ApiFailure): ResolveFailure {
  return {
    ok: false,
    reason: r.reason === "not-found" ? "missing" : r.reason === "rate-limited" ? "rate-limited" : "unavailable",
  };
}

/**
 * Never rejects: an adapter rejection (a fetch TypeError, an adapter bug) is `unavailable`.
 *
 * `known` (facts the caller remembered for this owner/repo and first path segment) skips the repository-id and tag reads: the
 * adapter is pinned to the known id and the known tag names take the place of the tag list. The branch list is ALWAYS read, so the
 * tip never comes from memory. `learned` receives the facts of a fresh read (id and a complete tag list) for the caller to memoize.
 */
export async function resolveRoute(
  route: BlobRoute,
  api: GithubApi,
  known?: RefFacts,
  learned?: (facts: RefFacts) => void,
  idRead?: RepoIdRead,
): Promise<Resolved | ResolveFailure> {
  try {
    return await resolveRouteUnchecked(route, api, known, learned, idRead);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

async function resolveRouteUnchecked(
  route: BlobRoute,
  api: GithubApi,
  known: RefFacts | undefined,
  learned: ((facts: RefFacts) => void) | undefined,
  idRead: RepoIdRead | undefined,
): Promise<Resolved | ResolveFailure> {
  let repoId: number;
  if (known === undefined && idRead?.known !== undefined) {
    // SHA route with a remembered repository id: only the id is skipped. Heads, tags and the commit check are still read fresh.
    api.pin(route.owner, route.repo, idRead.known);
    repoId = idRead.known;
  } else if (known === undefined) {
    const id = await api.repoId(route.owner, route.repo);
    if (!id.ok) return failure(id);
    repoId = id.value;
    idRead?.save(repoId);
  } else {
    api.pin(route.owner, route.repo, known.repoId);
    repoId = known.repoId;
  }
  // The first path segment is all a prefix query needs: every candidate branch starts with it.
  const first = route.sha ?? route.refAndPath.split("/")[0] ?? "";
  // The branch and tag lists are independent of each other and both already pinned to `repoId`: ask them together (one round trip,
  // not two, on a cold worker) and judge them in the same order as before, branches first.
  const [heads, tags] = await Promise.all([
    api.matchingHeads(route.owner, route.repo, first),
    known === undefined ? api.matchingTags(route.owner, route.repo, first) : null,
  ]);
  if (!heads.ok) return failure(heads);
  if (!heads.value.complete) return { ok: false, reason: "unavailable" }; // fail closed: the longest branch may be on the next page
  // GitHub resolves `blob/<ref>/<path>` against branches AND tags, and the URL alone cannot say which. Tags are not supported
  // in MVP1, and a tag that could be the ref (or a branch/tag collision) is refused, never guessed (wrong commit is release-blocking).
  let tagNames: readonly string[];
  if (known !== undefined) {
    tagNames = known.tagNames;
  } else {
    if (tags === null) return { ok: false, reason: "unavailable" }; // unreachable: a fresh resolution always reads the tags
    if (!tags.ok) return failure(tags);
    if (!tags.value.complete) return { ok: false, reason: "unavailable" };
    tagNames = tags.value.heads.map((t) => t.name);
    learned?.({ repoId, tagNames });
  }
  if (tagNames.some((name) => couldBeRef(route.refAndPath, name))) return { ok: false, reason: "ambiguous" };
  if (route.sha !== undefined) {
    // The URL claims a commit. Any branch named like the SHA, or `<sha>/...` (the path would then be read as a branch path),
    // makes the claim ambiguous: report it as a branch so `identifyCommit` refuses it.
    const named = heads.value.heads.find((h) => h.name === route.sha || h.name.startsWith(`${route.sha}/`));
    if (named !== undefined)
      return { ok: true, repoId, resolution: { kind: "branch", name: named.name, sha: named.sha } };
    const commit = await api.isCommit(route.owner, route.repo, route.sha);
    if (!commit.ok) return failure(commit);
    return {
      ok: true,
      repoId,
      resolution: commit.value ? { kind: "commit", sha: route.sha } : { kind: "missing" },
    };
  }
  const best = pickLongestBranch(route.refAndPath, heads.value.heads);
  if (best === null) return { ok: true, repoId, resolution: { kind: "missing" } };
  return { ok: true, repoId, resolution: { kind: "branch", name: best.name, sha: best.sha } };
}
