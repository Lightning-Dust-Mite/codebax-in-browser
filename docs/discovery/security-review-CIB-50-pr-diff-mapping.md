# Review record: ADR-0023 pull-request diff-side mapping (CIB-50)

Status: **Independent review: FAIL as a PROPOSED design record, 2 blocking findings.** The amendment that answers them is recorded in ADR-0023 and requires a fresh independent re-review; it is not itself a pass.

Written 2026-12-10 by an agent that did not perform the review. This file records the reviewer's findings in substance; it gives no verdict of its own.

## 1. What was reviewed

| Item | Value |
|---|---|
| Subject | `docs/discovery/adr/0023-pr-diff-mapping.md` and the pure code `apps/extension/src/prDiff/{diffSide.ts,prView.ts}` |
| Revision | `origin/mvp-2.1` at `02b62c5b4731bac202269bc5fa8b02770fd81ad9` |
| Reviewer | An independent read-only AI agent. AI-advisory; not a human review and not a founder or owner approval. |
| Verdict | FAIL as a PROPOSED design record |

## 2. Blocking findings

**B1. Base side is not bound to the diff the page shows.** ADR section 3.3 and section 4 item 3 promise `stale` for a base change or retarget. `confirmPair` compares only the page head with the confirmed head. A retarget, or a base-branch advance that moves the merge base, leaves the head equal, so `confirmPair` returns ok with a base that does not match the diff rows: a wrong-snapshot on the base side. Required: a base-binding mechanism (a page-side base hint, or a diff fingerprint, compared with the confirmed value, or a re-confirmation after render) stated in the ADR, and marked NOT_VERIFIED where the real page does not expose it.

**B2. D1 under-specifies the base.** The diff is computed against the merge base (ADR section 2), but `pulls/<n>` `base.sha` is the base-branch tip at the last PR sync, not the merge base (not verified offline). `confirmPair` names the field `baseSha` and accepts any SHA-shaped string. Required: D1 must require the merge base from the compare endpoint's `merge_base_commit`, with the field renamed `mergeBaseSha`; the compare endpoint's caps (files and commits per response) and the criss-cross case with several merge bases are recorded as NOT_VERIFIED.

## 3. Non-blocking findings

- D1 adds no host, permission, credential or CSP change: `api.github.com` is already in `ALLOWED_HOSTS` (`fetcher.ts:11`) and in CSP `connect-src`; `wxt.config.ts:23` `host_permissions` lists codeload only. D1 is therefore Level 1, an endpoint and call-budget approval.
- D2: the label shows the short SHA that answered.
- D3: fork PRs are refused by default. `parsePrFilesUrl` already refuses commit-scoped and range views as `unsupported-view`. Whether fork codeload is fetchable: NOT_VERIFIED.
- D5: a pure rename leaves its symbols unmapped (coverage loss, not a safety issue).
- D6: the resolver trusts the caller-supplied `truncated` and `binary` flags, so the CIB-51 DOM parser must set them.
- D7: two tarballs plus about four API calls against the 55 per hour unauthenticated cap in `sw/callBudget.ts:46-47`: NOT_VERIFIED.
- ADR section 4 item 9 (allowlist check) and item 7 (path collisions) are not in `diffSide.ts`. Item 9 is a wiring obligation for CIB-51.
- Hardening: the `SHA40` test coerces its argument, so an array `[<40hex>]` or an object with `toString` passes. Fix with `typeof === "string"` checks on `pair.baseSha` and `pair.headSha`.
- The resolver passes base equal to head through (`confirmPair` refuses it as `degenerate-pair`); a test pins the pass-through. This is a documented choice.

## 4. NOT_VERIFIED list

Real GitHub markup and what the page exposes about the base; compare-endpoint caps and criss-cross merge bases; fork codeload fetchability; the call budget for two tarballs and about four API calls; all real-browser behaviour. GUJ: the code is wired to no content script; the GUJ gate for the CIB-51 wiring is NOT_RUN.

## 5. Decision levels

- **Level 1 (engineering, recorded here and in the ADR):** the merge-base read via the compare endpoint on the already-allowed host as an endpoint and call-budget approval; the base-binding mechanism; the field rename; the hardening above.
- **Level 2 (founder):** any new host (for example `github.com` `.diff`, which is not in CSP `connect-src`); any credential or token, including private PRs (ADR-0021); raising the 55 per hour cap; any waiver of wrong-snapshot = 0 (not allowed).
