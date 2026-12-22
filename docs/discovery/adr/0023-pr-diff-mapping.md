# ADR-0023: Pull-request diff-side mapping: which commit snapshot answers a line on the base side or the head side (CIB-50; status: PROPOSED; nothing here is implemented; every behaviour below is NOT_VERIFIED)

Status: PROPOSED

Independent review: FAIL at 02b62c5b4731bac202269bc5fa8b02770fd81ad9 (2 blocking findings, B1 base binding and B2 merge base; record: `docs/discovery/security-review-CIB-50-pr-diff-mapping.md`; reviewer: an independent read-only AI agent, AI-advisory, not a human). Amended 2026-12-10 by sections 2, 3.3 and 9 (D1) below. Independent re-review required and NOT_RUN; this amendment is not a pass.

Re-review of the D1 amendment: CHANGES REQUESTED (F1 to F3; record: `docs/discovery/security-review-CIB-50-pr-diff-mapping-rereview.md`; AI-assisted, HUMAN-UNVERIFIED). The text below responds to F1 to F3 (see "Review response" at the end). Second re-review of that response (OpenAI Codex via ChatGPT Work Mode, static design review of blob `053c54a0` at `c1199a1b`, direct delivery; no tests run by the reviewer): CHANGES REQUESTED on D1 only (F4: freshness; record: `docs/discovery/security-review-CIB-50-pr-diff-mapping-rereview2.md`). F2 and F3 are addressed on paper; F1 holds for one 4+1 resolution but not for fresh PR binding. Section 3.3.1, the amended sections 6 and 6.1 and section 12 respond to F4; a third independent re-review of those lines is requested and NOT_RUN. Status stays PROPOSED.

Version: MVP 2.1 (development-ahead under the founder authorisation of 2026-12-10; READY_FOR_RELEASE is false; no release, tag or publication follows from this document). Implementation and acceptance belong to CIB-51 and start only after this design is independently reviewed (CIB-50 criterion 3).

## 1. Context

MVP1 navigates only on a single-file blob view (`/<owner>/<repo>/blob/<ref>/<path>`). `route.ts` parses that URL, and a commit is bound to the view only through `identifyCommit` in `snapshot.ts` after the repository has confirmed the ref (ADR-0013). A pull-request "Files changed" view is different: one page shows many files, and each line belongs to one of two snapshots. A deleted line exists only in the base snapshot, an added line only in the head snapshot, and a context line exists in both, possibly at different line numbers. A symbol reference answered from the wrong snapshot is a wrong-snapshot navigation. The MVP1 rule applies unchanged: wrong-snapshot navigation is 0 and release-blocking, with no waiver (ADR-0013, founder record D7).

CIB-50 acceptance, restated: (1) fixtures cover renamed or moved files, split versus unified diff, large diffs and force-pushed PRs (head changes, so the index is stale and never reused); (2) wrong-snapshot navigation = 0; (3) the design is reviewed independently and the UX states for base/head ambiguity are specified, with a chooser that shows explicit snapshot labels. The review UI and review comments must be preserved, and there is no code-review automation.

## 2. Terms

- **Base snapshot**: the repository tree at the commit the diff is computed against. For GitHub's PR "Files changed" view this is the merge base of the base branch and the head, not the base-branch tip. Whether the page, or only the API, exposes this commit is NOT_VERIFIED (open decision D1).
- **Head snapshot**: the tree at the PR head commit.
- **Side**: `base` or `head`. A diff row carries a side and a line number on that side.
- **Pair** (`mergeBaseSha`, `headSha`): both full 40-hex lower-case SHAs, captured together for one PR view. `mergeBaseSha` is the merge base the diff is computed against, never the base-branch tip and never `pulls/<n>` `base.sha` (that is the base-branch tip at the last PR sync, not verified offline to equal the merge base). Only a complete, mutually consistent pair may be used.

## 3. Decision (proposed)

### 3.1 Side to snapshot

| Diff row | Side used | Snapshot | Line number |
|---|---|---|---|
| Deleted line | base | base snapshot | the base-side line number |
| Added line | head | head snapshot | the head-side line number |
| Context line, split view | the column the user acted in | that column's snapshot | that column's line number |
| Context line, unified view | head by default, with the snapshot label shown (D2) | the labelled snapshot | the number of the labelled side |

The side is never inferred from colour, position or text. It comes only from the structured diff row. When the row does not state its side unambiguously, the result is `ambiguous` and nothing is navigated (section 4).

### 3.2 Path mapping

- Renamed or moved file: the base side uses the old path and the head side uses the new path. Each is taken from the diff header and validated with the same rules as any snapshot path (`isSafePath`, `pathSafety.ts`). A rename with edits is mapped per side; a pure rename with no hunks has no changed lines, so context navigation is refused in MVP 2.1 (D5).
- Binary, mode-only, symlink and submodule entries: refused.
- Copy detection and "similarity" heuristics are not used. Only what the diff states is used.

### 3.3 Commit binding

The pair is bound to the PR view in the same way MVP1 binds a blob view (ADR-0013): the page may state a SHA as an untrusted hint, and the service worker confirms the PR's base and head from the repository API. The page never selects a commit. If the head SHA the page shows differs from the head the repository reports now, the result is `stale` and the index for the older head is never reused for the newer one, and vice versa. A force push, a new commit, a rebase, a base-branch change or a retarget all produce `stale`.

**One confirmation for the pair (review finding F3).** The head is confirmed first, from the page hint through the commit read. The compare call for the merge base is then keyed on that confirmed head SHA and on the base tip SHA of the same fresh PR read (the immutable pair `<base.sha>...<head SHA>`, section 3.3.1; never the movable branch name), never on a head read separately from `pulls/<n>`, so the head cannot move between two reads. The compare response has no single head-commit field, so the head SHA is taken from one named source: the echo of the requested head in the response where it carries one, otherwise the SHA of the last element of `commits[]`. The head-equality check must not depend on `per_page=1` (a one-element page may omit that element or the echo); if the head cannot be established from the response, or differs from the confirmed head, the result is `stale`. Fork PRs are refused (D3) for this reason: the head SHA of a fork lives in the fork repository, not in the base repository's compare namespace, so a compare against it in the base repository cannot be keyed on the confirmed head. Fork behaviour of the endpoint remains NOT_VERIFIED.

**Base binding (amendment for B1).** Comparing the head alone does not detect a retarget or a base-branch advance that moves the merge base while the head stays equal. The pair is therefore bound on both sides: the page supplies an untrusted `mergeBaseSha` hint beside the head hint, and `confirmPair` requires it to equal the confirmed `mergeBaseSha` (a pure comparison of caller-supplied values). A differing hint is `stale`; a missing or malformed hint is a refusal (`base-unbound` or `bad-sha`), never a pass. Whether the real GitHub page exposes the merge base (or any attribute that identifies it) is NOT_VERIFIED. If it does not, the CIB-51 wiring must use the fallback: re-confirm the pair after the diff has rendered and again before each navigation, and compare it with the pair captured when the diff rows were parsed (or compare a diff fingerprint taken at parse time with one taken at confirmation); any difference is `stale`. Until one of these is verified in a real browser, the base side is not navigable. This is a CIB-51 gate, NOT_RUN here. A re-read is allowed only as a new, budgeted resolution (ADR-0013 section 9), never as a silent upgrade of the answer in flight.

### 3.3.1 Freshness: a hinted commit that exists is not the current PR head (review finding F4)

Confirming that the hinted head commit EXISTS (the commit read) and then comparing the base branch against that SHA proves only that the answer is self-consistent. It does not prove the SHA is still the PR's head or that the merge base is still the one the rendered rows were computed against: after a force push the old head commit still resolves, and after a retarget or base-branch advance with the same head, a compare answer memoised for up to 60 s still returns the old merge base. Neither a commit read nor a memoised or HTTP-cached answer is evidence of freshness. Proposed rules (all NOT_VERIFIED, CIB-51 wiring obligations, owner decision J for the new read):

1. **Authoritative identity.** Each navigation resolution starts from a fresh read of the PR itself (`pulls/<n>`, `cache: "no-store"`, never from a memo). Only these six fields are read: `state`, `head.sha`, `head.repo.full_name`, `base.repo.full_name`, `base.ref` and `base.sha` (all validated; SHAs full 40-hex lower-case). `base.sha` is the base-branch TIP identity (called B1 below); it is a different thing from `merge_base_commit` and is never used as the merge base (section 2). A closed or merged PR, a head repository different from the base repository (fork, D3), or any field missing or malformed is a refusal.
2. **Bracketed compare of immutable endpoints.** The compare call is `<B1>...<H>` (the tip `base.sha` and `head.sha` of the first read; both immutable SHAs, never a branch name), and it is followed by a second fresh `pulls/<n>` read. The resolution is accepted only if the second read is identical to the first in `state`, both repositories, `base.ref`, `base.sha` and `head.sha`. Any difference, or an uncertain reading, is `stale`: in particular, with the head unchanged, `main` advancing from B1 to B2 between the compare and the closing read changes `base.sha`, so the five other fields alone would match and rows matching the old merge base could be used; the tip comparison closes that gap. The compare answer then belongs to exactly the B1...H pair that the closing read re-confirms as still current. The merge base is accepted only from a compare answer fetched inside this bracket; a memoised compare answer is never used for identity.
3. **Tied to the rendered rows.** The pair that identifies the rows (the page's head and merge-base hints, or the parse-time fingerprint of section 3.3) must equal the bracketed fresh values: head equal to the fresh `head.sha`, merge base equal to the fresh compare answer. The rows are used only when the open state, the repository pair, `base.ref`, the tip `base.sha` and `head.sha` are identical in both reads and the merge base from the compare equals the rows' merge base. A force push (fresh head differs from the rows' head, even though the old head still resolves), a same-head retarget (fresh merge base differs from the rows' merge base) and a same-ref tip advance inside the bracket (B1 to B2) are all `stale`. Whether the page exposes values tied to the rows is NOT_VERIFIED; until verified, neither side is navigable (`base-unbound` already covers the base side; the head side is refused with it, see 5).
4. **No cache as proof.** The memo of section 6.1 is withdrawn for identity. Only immutable, SHA-keyed material (a tarball or index for one commit) may be reused across navigations, and reuse of it never skips steps 1 to 3.
5. **Both sides refuse on uncertainty.** Any refusal or doubt in steps 1 to 3 (read failed, rate-limited, budget exhausted, response unreadable, bracket differs, criss-cross merge base unverified, fork) refuses BOTH the base and the head side with a visible cause. A head-side answer is never offered when the base side could not be confirmed, because both come from rows that the same identity must cover.
6. `confirmPair` (`prView.ts`) stays a pure comparison. Its `confirmed` argument MUST be the bracketed fresh result of this section; a value taken from a cache, a memo or the hint itself is not `confirmed`. This is a wiring obligation for CIB-51, not enforced by that function.

### 3.4 Resolver contract (CIB-50 slice, pure)

A pure function takes a parsed diff side, the file path and the line, together with the already confirmed pair, and returns either `{ side, sha, path, line }` or a typed fail-closed reason. It does no DOM access and no network access. The nine reasons are: `renamed-unmapped`, `binary`, `truncated`, `missing-side`, `line-outside-hunks`, `ambiguous`, `bad-sha`, `unsafe-path`, `bad-input`. `bad-input` covers malformed input to the resolver itself: a side that is not exactly `base` or `head`, a diff or hunk that is not well formed (non-array hunks, negative or non-integer counts, a start below 1 with a positive length), and non-boolean or non-string fields. The module lives in `apps/extension/src/prDiff/diffSide.ts` and is not wired into any content script by the CIB-50 PRs.

## 4. Fail-closed behaviours (wrong-snapshot = 0)

Each case below ends in a visible refusal, never a guess and never a fallback to the other side:

1. Either SHA of the pair is missing, malformed, abbreviated or upper-case.
2. The pair is not confirmed by the repository, or the confirmation is rate-limited, unavailable or incomplete.
3. The displayed head differs from the confirmed head (`stale`); the same for the merge base through the base binding of section 3.3. A page that exposes no base hint refuses (`base-unbound`) unless the re-confirmation fallback of section 3.3 is verified.
4. The diff is truncated or collapsed by the host ("large diff not rendered", paginated or lazily loaded files): a line in an unloaded region is not mapped.
5. The line is outside every hunk of the file on the requested side (the file is in the PR but the line is not in the diff). Whole-file context outside hunks is out of scope (D4).
6. The row's side is not unambiguously base or head.
7. The same path appears twice on one side of one diff, or the old and new path collide with another entry.
8. A file is renamed and the requested side's path is absent from the diff header.
9. The file is not on the extension's allowlist of indexable sources (`snapshot/allowlist.ts`), or the path is unsafe.
10. The resolver's own input is malformed (`bad-input`): a side other than `base` or `head`, or an ill-formed file or hunk anywhere in the diff.
11. The view is a PR commit view, a range view or a draft/suggestion preview that does not expose a full pair (D3).

The user-visible refusal states are labelled by cause (stale, truncated, ambiguous side, unsupported file). They never read as "no definition found".

## 5. UX states for base/head ambiguity

Specification (the visual design is part of CIB-51 and is not fixed here):

- A chooser appears only where one line legitimately has two answers (a context line in a unified view, D2). It offers exactly two options, each labelled with the side and the short SHA, for example `Base (a1b2c3d)` and `Head (e4f5a6b)`.
- Nothing is navigated until the user picks. The choice applies to that one navigation and is not remembered across a head change.
- Rows with one legitimate side (added, deleted, split-view context) do not show the chooser, but the snapshot label is shown on every result so the user can see which commit answered.
- Refusal states in section 4 show their cause and keep the native page usable. Keyboard and screen-reader operation of the chooser is a CIB-51 accessibility gate.
- The native review controls, comment threads and shortcuts are not altered, and no review action is automated.

## 6. Data the extension may fetch

- Only the read paths already approved for MVP1: unauthenticated, credential-free, referrer-free reads of `api.github.com` (repository id, matching refs, commit objects: `githubApi.ts`) and the `codeload.github.com` tarball for a pinned commit (ADR-0002, `fetcher.ts`). Base and head snapshots are obtained like any single snapshot: by SHA, through the same fetcher, one tarball per side.
- No new host, no credential, no token, no telemetry, and no source text or diff text leaves the browser.
- PR metadata (the PR's head SHA and the merge base) is NOT currently an approved read path. Reading `pulls/<n>` (two fresh reads per resolution, section 3.3.1) and the compare endpoint is a proposal that needs explicit approval and a budget entry (D1). Until approved, the head is taken from the URL or the page as an untrusted hint, and because a commit read cannot show the hint is still the PR head (section 3.3.1) neither side is navigable: both are refused unless the pair can be confirmed fresh.
- Private repositories follow ADR-0021 and add nothing here.

### 6.1 Call budget for the PR files view (review finding F1; PROPOSED, owner approval pending)

The unit of account is one `api.github.com` call, as in `sw/callBudget.ts` and ADR-0013 sections 7 and 9. ADR-0013 prices a cold branch URL at 3 units and a SHA URL at 4 and has no PR row. This section adds that row. It is a proposal; the owner decides whether to approve it (decision J). No code or constant changes.

| Step in one cold PR files view | Calls | Note |
|---|---|---|
| Confirm the head SHA the page shows (untrusted hint) through the existing SHA-route read | up to 4 | already priced in ADR-0013 section 7; kept in the worst case, no saving is assumed from the fresh PR read |
| Fresh PR identity read before the compare (section 3.3.1 step 1) | 1 | `pulls/<n>`, `no-store` |
| Compare call for the merge base (D1): the immutable tip `base.sha` (B1) against the fresh head SHA | 1 | inside the bracket |
| Fresh PR identity read after the compare (bracket, section 3.3.1 step 2) | 1 | must equal the first read in all six fields |
| Base and head tarballs from `codeload.github.com` | 0 | not `api.github.com` calls; not charged to the budget |
| Cold PR files view, total | up to 7 | worst case (4 + 3) |
| Every further navigation inside the same view | 3 | pulls, compare, pulls again; no memoised identity (a memo is not freshness proof) |

Memoisation (amended for F4): none for identity. The earlier proposal memoised the compare answer per (owner, repo, PR, head SHA) for up to 60 s; that let a same-head retarget reuse an old merge base and is withdrawn (section 3.3.1 step 4). Only SHA-keyed tarball or index material is reused. A refusal (`too-many-requests`, cool-down `rate-limited`) is refused for both sides and never memoised, as in ADR-0013 section 9.

Charging: each of the up to 4 head-confirmation calls, BOTH `pulls/<n>` reads and the compare call is charged per call and checked all or nothing per call (ADR-0013 section 9), not per view. A view that is refused part-way can therefore have spent calls for no result, and two cases are distinct: if the budget denies the closing `pulls/<n>` read (the seventh call), 6 calls were spent (4 + opening read + compare) and the denied one is not charged; if the closing read is made and charged but its response fails or is unusable, 7 were spent. Both end in a refusal of both sides. The failure mode stays fail-closed: the refusal is visible, no merge base is used, and nothing is navigated on either side.

Fit against the existing limits, which stay as they are (arithmetic on the table above): per tab 12 per 60 s (one cold view costs up to 7, one further navigation 3, so 10 of 12; the next navigation within the minute would reach 13 and is refused `too-many-requests`, fail closed), worker aggregate 24 per 60 s (3 cold views per minute across all tabs cost 21 of 24; a 4th would reach 28 and is refused), and 55 per hour (a cold view plus 16 further navigations costs 7 + 48 = 55; at most 18 navigations per hour if only fresh navigations are made; blob views and other tabs share the same 55, so the real number is lower). This is a real cost of the freshness rule and a trade-off for the owner: the product degrades to a visible refusal under load, never to a stale answer, and a cheaper option that still proves freshness per navigation is not known. The 55 per hour cap is UNCHANGED; raising it is a Level 2 founder decision and is not proposed. Both figures are arithmetic on fake-API unit counts, not measurements of GitHub or of rate-limit behaviour: NOT_VERIFIED against the real endpoint. This also supplies the estimate that D7 left open for the API side (up to 7 units per cold view and 3 per further navigation, against the earlier unmeasured "about four").

### 6.2 Handling of the compare and pull responses (review finding F2; extended to `pulls/<n>` by F4)

The `pulls/<n>` response carries title, body and user text: only the six fields of section 3.3.1 step 1 are read, none of the rest is stored, logged, memoised or put in an error, and the fetch is `no-store`. The compare response carries commit messages and, in `files[]`, patch text, which is source. Nothing of that is needed. Statements that bind the CIB-51 wiring and are NOT_VERIFIED until it is built and reviewed:

- Only two values are read from the response: `merge_base_commit.sha` and the head SHA (the echo of the requested head, else the last `commits[]` element, per section 3.3; for the equality check). Both are validated as full 40-hex lower-case SHAs; anything else is a refusal.
- No patch text, file list or commit message is stored, logged, memoised or placed in an error message, and none is passed to the page or to another extension component. No identity memo exists any more (section 3.3.1 step 4); anything kept holds only SHAs and the key, nothing else. This follows `docs/engineering/DATA-RETENTION.md` sections 3 and 4 (no raw source text persisted, temporary source material not logged and released on every exit path), including the failure paths.
- The fetch sets `cache: "no-store"`. The default cache mode would let a `cache-control: public, max-age=60` answer from `api.github.com` sit in the browser HTTP cache, and the merge base is mutable, so a cached answer is also a staleness risk.
- Where the endpoint allows a smaller response (for example `per_page=1`), the call may use it, but the head-equality check does not rely on it. Whether it is allowed, and whether the merge base and head SHA are still returned in full, is NOT_VERIFIED.

## 7. Out of scope

- Any change to the native review UI, comments, approvals, suggestions or merge controls; any code-review automation or summarisation.
- Navigation on whole-file context outside diff hunks, on commit-range or "changes since last review" views, and on PRs from forks beyond what the confirmed pair allows (D3).
- GitLab, Bitbucket and other hosts (CIB-52), touch interaction (ADR-0019), and the analyzer or index format.
- Wiring, content scripts, UI and real-browser verification: CIB-51 and CIB-116.
- Edited-in-the-browser, unmerged-conflict and draft-suggestion views.

## 8. Verification plan

- Fixtures: renamed, moved, rename-with-edits, deleted, added and context lines, split and unified view, large and truncated diffs, binary, force-pushed head, mismatched pair; and the F4 freshness fixtures (all NOT_RUN): the hinted old head still resolves after a force push (fresh `pulls` head differs: `stale`), a same-head retarget inside the former 60 s memo window (fresh merge base differs: `stale`, no memo reuse), a head or base moving between the first and the closing `pulls` read (bracket differs: `stale`), a same-ref advance of the base tip from B1 to B2 with the head fixed (the closing read's `base.sha` differs while head, `base.ref` and repositories still match: `stale`; rows matching the old merge base are not used), a closing read that returns a different open state, `base.ref` or repository pair, and a compare keyed on the immutable B1...H pair rather than on the branch name, a budget refusal on the closing read (6 spent, both sides refuse) and a closing read made but unusable (7 spent, both sides refuse), and a fork head. The pure resolver (this CIB-50 slice) is tested table-driven, with negative controls and a mutation check on the side mapping.
- Gate: wrong-snapshot count 0 across every fixture. Any non-zero count blocks.
- Not verified by this ADR: real GitHub markup (which attributes carry the side and the line), real PR behaviour, accuracy and performance budgets, real-browser behaviour. These are CIB-51 gates and are NOT_RUN here.

## 9. Open decisions (listed, not decided)

- D1. Source of the base commit. The base is the MERGE BASE (section 2), not `pulls/<n>` `base.sha` (which is read only as the tip identity B1 for the bracket, section 3.3.1). Required: take `mergeBaseSha` from the compare endpoint's `merge_base_commit` (the immutable `<B1>...<head>` pair), named `mergeBaseSha` everywhere. The compare endpoint is on `api.github.com`, already in the fetcher host allowlist and the CSP `connect-src`; `host_permissions` is unchanged, so D1 adds no host, permission, credential or CSP change and is a Level 1 endpoint and call-budget approval. Still NOT_VERIFIED: the compare endpoint's caps (files and commits per response); the criss-cross case with several merge bases (the endpoint returns one; the diff GitHub shows may differ), which must refuse until verified; whether the endpoint's merge base equals the base of the diff the page renders; and the call cost against the 55 per hour unauthenticated cap (`sw/callBudget.ts`). Section 3.3.1 adds two `pulls/<n>` reads per resolution to D1 (a Level 1 endpoint and call-budget approval, owner decision J, not given). Level 2 (founder): any new host (for example `github.com` `.diff`), any credential or token including private PRs (ADR-0021), raising the cap, any waiver of wrong-snapshot = 0 (not allowed).
- D2. Default side for a context line in the unified view: head with a label, or always ask with the chooser. Either way the label shows the short SHA that answered.
- D3. Whether commit-scoped PR views, fork PRs and range views are supported in 2.1 or refused. Default proposed: refuse all three (`parsePrFilesUrl` already refuses commit-scoped and range views as `unsupported-view`). Fork codeload fetchability is NOT_VERIFIED.
- D4. Whether whole-file context beyond the hunks is ever navigable.
- D5. Handling of a pure rename with no hunks. Proposed: its symbols stay unmapped (a coverage loss, not a safety issue).
- D6. Large-diff limits (files and lines per pair) and the refusal wording. The resolver trusts the caller-supplied `truncated` and `binary` flags, so the CIB-51 DOM parser must set them.
- D7. Which tarball strategy serves two snapshots within the existing per-tab and worker budgets (ADR-0013 section 9). Two tarballs plus up to 7 API calls per cold PR files view and 3 per further navigation (section 6.1) against the 55 per hour unauthenticated cap: arithmetic on fake-API counts, NOT_VERIFIED against real GitHub.

## 10. Relationship to other records

- ADR-0013 (displayed-snapshot identity): this ADR extends its stale-never-reused rule from one snapshot to a pair.
- ADR-0002 and ADR-0021: runtime topology, permissions and private access are unchanged.
- ADR-0019: touch interaction is separate. CIB-51 implements; CIB-116 covers cross-browser parity.
- Independent review of this ADR: FAIL at 02b62c5b (2 blocking, see the header). Re-review of the D1 amendment: CHANGES REQUESTED (F1 to F3). Second re-review: CHANGES REQUESTED on D1 only (F4). Review of #810 at 17045006: CHANGES REQUESTED on D1 (F5: base tip identity in the bracket; both pulls reads in the charging sentence). Next re-review of section 3.3.1 and the amended 6.1: NOT_RUN.
- Wiring obligations for CIB-51, not in `diffSide.ts` or `prView.ts`: the allowlist check of section 4 item 9 (`snapshot/allowlist.ts`), the same-path collision check of item 7, and the base-binding source or re-confirmation of section 3.3. The resolver passes a pair with base equal to head through (`confirmPair` refuses it as `degenerate-pair`); this is a documented choice pinned by a test. GUJ: the code is wired to no content script and the GUJ gate for the CIB-51 wiring is NOT_RUN.

## 11. Review response (CIB-50 re-review, findings F1 to F3)

Record answered: `docs/discovery/security-review-CIB-50-pr-diff-mapping-rereview.md`. Each finding and the change made in this ADR (documentation only; no code, permission, host, CSP or cap change):

| Finding | Change |
|---|---|
| F1 no concrete budget entry (blocking for D1) | (Superseded for the call counts and the memo by section 12, F4.) Section 6.1 adds the PR files view row: up to 4 calls for the existing head confirmation plus 1 compare call, up to 5 per cold view, memoised per (owner, repo, PR, head) for at most the 60 s route-memo window, fitted against the unchanged 12 per 60 s per tab, 24 per 60 s per worker and 55 per hour limits. The 55 per hour cap is unchanged. |
| F2 compare-response data handling unstated (blocking for D1) | Section 6.2: only `merge_base_commit.sha` and the head SHA are read; no patch or message text is stored, logged or put in an error; `cache: "no-store"`; a smaller response is preferred where allowed (NOT_VERIFIED). |
| F3 derive the pair from one confirmation (non-blocking) | Section 3.3: the compare call is keyed on the confirmed head SHA, its own head must equal it (else `stale`), and the fork refusal (D3) is explained by the fork head not being in the base repository's compare namespace. |

Status of this response, stated plainly:

- Acceptance of ADR-0023 and the call-budget approval itself stay with the owner (decision J). Nothing here accepts either; the ADR stays PROPOSED.
- A second independent re-review of the lines added for F1 to F3 is requested and is NOT_RUN. These changes are not a pass.
- NOT_VERIFIED, unchanged: compare endpoint caps, criss-cross merge bases, fork behaviour, whether the page exposes a merge-base hint, Firefox CORS behaviour of the compare call, and every call count against real GitHub. NOT_RUN: any real GitHub or browser check, and the Golden User Journey gate for CIB-51.

Follow-up after the PR review (nits, documentation only):

- D7 (section 9) said "about four API calls"; it now points to the up to 5 of section 6.1, so the two no longer disagree.

- Sections 3.3 and 6.2 now name the source of the head SHA in the compare response and state that the equality check does not depend on `per_page=1` (still NOT_VERIFIED).

- Section 6.1 states the 24 per 60 s aggregate fit (4 cold views cost 20 of 24, a 5th would reach 25) and says "11 resolutions per hour" instead of views.

- Section 6.1 states that calls are charged per call, all or nothing per call, that a partial view can waste up to 4 calls, and that the failure mode stays fail-closed.

## 12. Review response (second re-review, finding F4; PR review of #810, finding F5)

Record answered: `docs/discovery/security-review-CIB-50-pr-diff-mapping-rereview2.md` (documentation only; no code, permission, host, CSP or cap change; the 55 per hour cap is unchanged):

| Finding | Change |
|---|---|
| F4 (blocking for D1): confirming a hinted commit exists and comparing against that SHA cannot show it is still the current PR head; after a force push the old head still resolves; a same-head retarget can reuse a cached old merge base within 60 s | Section 3.3.1: fresh authoritative `pulls/<n>` identity per resolution, bracketed compare (second identical `pulls/<n>` read), identity tied to the rendered rows, no memo or cache as freshness proof, both sides refuse on any uncertainty. Section 6.1: rechecks accounted for (up to 7 per cold view, 3 per further navigation) without raising any cap; the 60 s compare memo is withdrawn. Sections 6, 6.2, 8, 9 and 10 aligned. |

| F5 (blocking for D1; independent static review of #810 at `17045006`): steps 1 and 2 omit the base tip, contradicting section 8; with the head fixed, `main` can advance B1 to B2 between the compare and the closing read, the five fields still match and old rows can match the old merge base; the section 6.1 charging sentence omits both `pulls/<n>` reads | Section 3.3.1 reads `base.sha` as a tip identity (B1), distinct from `merge_base_commit`, in both bracket reads; the compare uses the immutable `<B1>...<H>` pair; the bracket requires identical `state`, repository pair, `base.ref`, `base.sha` and `head.sha`; same-ref tip advance is `stale`. Section 6.1 charges both reads plus up to four head confirmations and distinguishes 6 spent before a denied seventh from 7 spent when the closing response fails; 7 + 16 x 3 = 55 still holds. Section 8 gains the same-ref advance fixture. Refusal on uncertainty is unchanged. |

Status, stated plainly:

- The ADR stays PROPOSED. Acceptance and the call-budget approval (decision J), including the two new `pulls/<n>` reads and the reduced throughput they imply, stay with the owner; no endpoint was called and nothing was approved or activated here.
- A further independent re-review of section 3.3.1 and the amended section 6.1 is requested and NOT_RUN. These changes are not a pass.
- NOT_VERIFIED, unchanged or new: whether the page exposes values tied to the rendered rows, the `pulls/<n>` and compare behaviour and caps, criss-cross merge bases, fork behaviour, Firefox CORS for both calls, and every call count against real GitHub. NOT_RUN: any real GitHub or browser check and the Golden User Journey gate for CIB-51.
- Propagation: ADR-0023 exists only on `mvp-2.1` (it is absent from mvp-1.1, mvp-2.0 and mvp-3.0 at the time of this change), so this change targets `mvp-2.1` only and nothing is assumed to belong on 3.0.
