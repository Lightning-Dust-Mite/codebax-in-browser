# Re-review record: ADR-0023 pull-request diff-side mapping, amended text (CIB-50)

Status: **AI-assisted independent review, HUMAN-UNVERIFIED.** Overall result: **CHANGES REQUESTED** (one decision, D1, needs a concrete budget entry and two data-handling statements; every other decision is ACCEPT as written). This record is advisory. It is not an acceptance of ADR-0023: the ADR stays PROPOSED, and ADR acceptance, any permission or host change, and any call-cap change remain owner decisions. It does not change the earlier FAIL record, which is preserved in `docs/discovery/security-review-CIB-50-pr-diff-mapping.md`.

## 1. What was reviewed

| Item | Value |
|---|---|
| Subject | `docs/discovery/adr/0023-pr-diff-mapping.md` as amended by #530 (sections 2, 3.3, 9 D1), plus `apps/extension/src/prDiff/prView.ts` where it states the confirmation contract |
| Revision | `origin/mvp-2.1` at `d99328431457982311949012b9f8e789cf1b1369` (the ADR file last changed in `cb06f933`) |
| Previous records read | `docs/discovery/security-review-CIB-50-pr-diff-mapping.md` (FAIL at `02b62c5b`, B1 and B2); Jira CIB-50 comments of 2026-12-10 (#530 history) |
| Cross-checked against | `apps/extension/wxt.config.ts` (permissions, `host_permissions`, CSP), `apps/extension/scripts/manifestFor.ts`, `apps/extension/src/gates/extensionPagesCsp.ts`, `apps/extension/src/fetcher.ts` (`ALLOWED_HOSTS`), `apps/extension/src/githubApi.ts`, `apps/extension/src/sw/callBudget.ts`, ADR-0013 sections 7 and 9, `docs/engineering/DATA-RETENTION.md` |
| Method | Reading only. No build, no browser, no network, no test run. Every statement about GitHub behaviour is NOT_VERIFIED. |
| Reviewer | An AI agent (Claude). Not a human review, not a founder or owner approval. |

Discrepancy with the request: the task described the amended ADR as already carrying "the compare endpoint with a budget entry". At the revision above the ADR names the compare endpoint (D1) and says a budget entry is needed, but contains no budget entry, and no entry exists in ADR-0013 section 7 or in `callBudget.ts`. This is the basis of the D1 finding F1. No open PR amends ADR-0023 further than #530.

## 2. Closure of the earlier blocking findings

| Finding | Status | Basis |
|---|---|---|
| B1 base binding | CLOSED within design scope | Section 3.3 now binds both sides (`mergeBaseSha` hint vs confirmed value; missing hint `base-unbound`, malformed `bad-sha`, differing `stale`); `confirmPair` in `prView.ts` matches the text. The real page exposing a merge-base hint remains NOT_VERIFIED, and the text correctly keeps the base side not navigable until verified. |
| B2 merge base | CLOSED within design scope | Section 2 defines the base as the merge base, never `pulls/<n>` `base.sha`; field is `mergeBaseSha`; D1 requires the compare endpoint's `merge_base_commit`; caps and criss-cross are listed NOT_VERIFIED. |

## 3. Verdict per decision

| Decision | Verdict | Reason |
|---|---|---|
| D1 source of the merge base | **CHANGES REQUESTED** | Direction is sound; the entry the ADR says it needs is missing, and two handling statements are absent (F1 to F3 below). |
| D2 context line in unified view | ACCEPT | Head by default with the short SHA label, or always ask; either is fail-closed and the label rule is stated. |
| D3 commit-scoped, fork and range views | ACCEPT | Refuse by default, matching `parsePrFilesUrl` (`unsupported-view`). Fork head handling is tied to F3. |
| D4 whole-file context beyond hunks | ACCEPT | Default not navigable; no wrong-snapshot risk. |
| D5 pure rename with no hunks | ACCEPT | Coverage loss only, not a safety issue. |
| D6 large-diff limits and wording | ACCEPT as open | Resolver trusts caller-supplied `truncated` and `binary` flags; the limits must be fixed before CIB-51 wiring. |
| D7 tarball strategy within budgets | ACCEPT as open, coupled to D1 | The estimate "two tarballs plus about four API calls" is unmeasured; it is closed together with the F1 budget entry. |

## 4. D1 findings

**F1 (blocking for D1): no concrete budget entry.** D1 calls itself "a Level 1 endpoint and call-budget approval", but the repository holds no entry to approve. The unit of account (`callBudget.ts`) is one API call; ADR-0013 section 7 prices a cold branch URL at 3 calls and a SHA URL at 4 and has no PR row. Required before D1 can be treated as approved: a row for a PR files view stating the calls it adds (the PR read, if any, plus one compare call), how many are charged per navigation versus memoised per (owner, repo, PR, head), and how this fits the per-tab 12 per 60 s, worker 24 per 60 s and 55 per hour limits already in `callBudget.ts`. The existing 55 per hour cap must stay unchanged (raising it is Level 2). Until it exists, "approval" has nothing to attach to.

**F2 (blocking for D1): data handling of the compare response is unstated.** The compare endpoint returns commit messages and, in `files[]`, patch text (diff text, which is source). ADR section 6 says no diff text leaves the browser, but does not say what happens to it at rest. `docs/engineering/DATA-RETENTION.md` sections 3 and 4 forbid persisting raw source text and require that temporary source material is not logged and is released on every exit path. The ADR must state that only `merge_base_commit.sha` and the head commit SHA are read from the compare response, that patch and message text are not stored, logged or put in an error message, and that the fetch uses `cache: "no-store"` (`githubApi.ts` default cache mode lets `api.github.com` responses with `cache-control: public, max-age=60` land in the browser HTTP cache, and the merge base is mutable, so a cached answer is also a staleness risk). Prefer limiting the response (for example `per_page=1`) if the endpoint allows it; whether it does is NOT_VERIFIED.

**F3 (non-blocking, wording): derive the pair from one confirmation.** Taking the head from `pulls/<n>` and the merge base from compare allows the head to move between the two reads. The ADR should require the compare call to be keyed on the confirmed head SHA (base branch against that SHA), and require the response's own head to equal it, else `stale`. For fork PRs the head SHA is not in the base repository's compare namespace; D3 refusal covers it, and the ADR should say that is the reason.

## 5. Consistency checks

| Check | Result |
|---|---|
| Permissions | PASS (read): manifest `permissions` is `["offscreen"]` only; the ADR adds none. |
| Host list | PASS (read): `host_permissions` is codeload only (`wxt.config.ts:23`); `api.github.com` is in `ALLOWED_HOSTS` (`fetcher.ts:11`) and CSP `connect-src` (`extensionPagesCsp.ts`). The ADR's claim "already allowed, no new host, permission or CSP change" is accurate. |
| Firefox profile | PASS (read): `manifestFor.ts` reuses the same `host_permissions` and CSP. Whether an unauthenticated cross-origin GET to the compare endpoint works from the Firefox event page is NOT_VERIFIED (the only observation of api.github.com from a worker is ADR-0021 section 1, one Chromium, one repository). |
| Budget entry | FAIL: none exists (F1). |
| Data retention | NOT satisfied as written: consistent in intent, unstated in detail (F2). Nothing in the ADR persists source text, and the resolver is pure, so no current violation; the gap is the future wiring. |
| Wrong-snapshot = 0, no waiver | PASS (read): preserved, with refusal on every doubt. |
| New host, credential, cap raise | None proposed. Any of them stays Level 2 (founder). |

## 6. Status and next steps

- ADR-0023 remains PROPOSED. This record does not accept it.
- To clear D1: add the F1 budget row, the F2 statements and the F3 wording to the ADR, then re-review those lines. Wiring (CIB-51) stays blocked on that and on the real-browser gates already listed in the ADR.
- NOT_RUN: any real GitHub or browser check; Golden User Journey gate for the CIB-51 wiring. NOT_VERIFIED: compare endpoint caps, criss-cross merge bases, fork behaviour, whether the page exposes a merge-base hint, Firefox CORS behaviour for the compare call.
- Owner-only: ADR acceptance, the call-budget approval itself, and any permission, host or cap change.
