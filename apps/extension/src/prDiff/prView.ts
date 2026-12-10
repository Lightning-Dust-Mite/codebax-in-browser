// PR view recognition and commit-pair confirmation (CIB-51, ADR-0023 sections 3.3, 4 and 6).
// Pure: no DOM, no network, no wiring. The page only ever supplies an UNTRUSTED head SHA hint; the base and head commits come from
// the caller's own confirmation against the repository (ADR-0013) and the page never selects a commit. Every doubt is a typed refusal.
// The read path that would supply `confirmed` (pulls/<n> or the compare endpoint) is NOT approved yet (ADR-0023 D1): this module only
// decides what to do with its answer, so with no confirmed pair every result is a refusal.

import { SHA40 } from "../route";
import type { CommitPair } from "./diffSide";

export type PrRoute = { owner: string; repo: string; number: number };

export type PrRouteRefusal = "not-pr-view" | "unsupported-view" | "bad-input";

export type PrRouteResult = { ok: true; route: PrRoute } | { ok: false; reason: PrRouteRefusal };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const PR_NUMBER = /^[1-9][0-9]{0,8}$/;

const refuseRoute = (reason: PrRouteRefusal): PrRouteResult => ({ ok: false, reason });

/**
 * Recognise exactly the whole-PR "Files changed" view: `https://github.com/<owner>/<repo>/pull/<n>/files`.
 * Commit-scoped views (`/pull/<n>/commits/<sha>`, `/pull/<n>/files/<sha>..<sha>`) and every other PR tab are
 * `unsupported-view` (ADR-0023 section 4 item 11, D3): they do not expose a full base/head pair.
 */
export function parsePrFilesUrl(href: string): PrRouteResult {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return refuseRoute("bad-input");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  )
    return refuseRoute("not-pr-view");
  const raw = url.pathname.split("/"); // ["", owner, repo, "pull", n, ...rest]
  if (raw.length < 5 || raw[0] !== "" || raw[3] !== "pull") return refuseRoute("not-pr-view");
  const [, owner, repo, , number, ...rest] = raw as [string, string, string, string, string, ...string[]];
  if (owner.length > 39 || !OWNER.test(owner) || !REPO.test(repo) || !PR_NUMBER.test(number))
    return refuseRoute("bad-input");
  if (rest.length === 1 && rest[0] === "files") return { ok: true, route: { owner, repo, number: Number(number) } };
  return refuseRoute("unsupported-view");
}

/** What the page displays: untrusted. It can only make the result `stale` or a refusal, never choose a commit. */
export type PageHint = { headSha?: unknown; mergeBaseSha?: unknown };

export type PairRefusal = "bad-sha" | "unconfirmed" | "missing-base" | "base-unbound" | "stale" | "degenerate-pair";

export type PairResult = { ok: true; pair: CommitPair } | { ok: false; reason: PairRefusal };

const refusePair = (reason: PairRefusal): PairResult => ({ ok: false, reason });

/**
 * Bind a PR view to a commit pair. `confirmed` is the head (and, when known, base) the repository reported; without it nothing is
 * navigable. A page head or page merge-base hint that differs from the confirmed value is `stale`; a missing merge-base hint is `base-unbound` (force push, new commit, retarget): the older index is never
 * reused. A missing or unconfirmed base refuses the whole pair so the base side can never fall back to another commit.
 */
export function confirmPair(
  hint: PageHint,
  confirmed: { headSha?: unknown; mergeBaseSha?: unknown } | undefined,
): PairResult {
  if (typeof hint !== "object" || hint === null) return refusePair("bad-sha");
  if (confirmed === undefined || confirmed === null || typeof confirmed !== "object") return refusePair("unconfirmed");
  const { headSha: confirmedHead, mergeBaseSha: confirmedBase } = confirmed;
  if (typeof confirmedHead !== "string" || !SHA40.test(confirmedHead)) return refusePair("bad-sha");
  if (confirmedBase === undefined) return refusePair("missing-base");
  if (typeof confirmedBase !== "string" || !SHA40.test(confirmedBase)) return refusePair("bad-sha");
  if (typeof hint.headSha !== "string" || !SHA40.test(hint.headSha)) return refusePair("bad-sha");
  if (hint.headSha !== confirmedHead) return refusePair("stale");
  // Base binding (ADR-0023 section 3.3): the page head alone cannot detect a retarget that moves the merge base. The untrusted
  // page merge-base hint must be present and equal the confirmed one; it never selects a commit.
  if (hint.mergeBaseSha === undefined) return refusePair("base-unbound");
  if (typeof hint.mergeBaseSha !== "string" || !SHA40.test(hint.mergeBaseSha)) return refusePair("bad-sha");
  if (hint.mergeBaseSha !== confirmedBase) return refusePair("stale");
  if (confirmedBase === confirmedHead) return refusePair("degenerate-pair");
  return { ok: true, pair: { mergeBaseSha: confirmedBase, headSha: confirmedHead } };
}
