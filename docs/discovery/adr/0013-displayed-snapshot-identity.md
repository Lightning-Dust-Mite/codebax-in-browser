# ADR-0013: Displayed-snapshot identity: page-observed SHA validation (CIB-25; status: PROPOSED; nothing here is implemented; every behaviour below is NOT_VERIFIED until the later PRs and the real-Chrome run)

Status: PROPOSED

Founder decision 2026-12-04: Option A approved (record: `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md` D7). Wrong-commit navigation stays strictly release-blocking; there is no waiver. The design below is the approved design plan (CIB-25, 2026-12-04); the code lands in later PRs (section 12).

## 1. Context

The service worker answers a shard request for the commit it resolves from the URL (a SHA URL) or from a branch name (a ref read). The review of PR #169 found that the answer can belong to a different commit than the one the user is looking at. Findings, with the code as of that review:

- **P1. Memo timestamp is set at completion.** `routeBound.ts:178,184` sets the memo `at` when the read finishes (`done`), not when it started, so a branch tip is served for longer than the intended window after a slow read.
- **P2. Resolution time versus render time.** `shardQuery.ts:58-62` resolves the tip when the request arrives; the page may have been rendered earlier, at an older commit. Nothing ties the answer to the commit on screen.
- **P3. Branch/path split.** The branch name and the file path are one string (`refAndPath`) and are split using the raw ref list. A longer branch created later, a force push, a delete, a rename (`feature` to `feature/x` at the same tip) or a tag `<branch>/<dir>` created in-window changes the split and so the displayed path.
- **P4. SHA URL shadowed by a SHA-named branch.** GitHub renders the branch when a branch has a 40-hex name; the SHA URL then does not show the SHA commit.
- **P5. HTTP cache.** `api.github.com` sends `cache-control: public, max-age=60` on `git/ref` and `git/matching-refs` (measured 2026-12-04). `githubApi.ts:42` fetches with the default cache mode, so the browser can serve a tip up to 60 s old even with no memo. This is a bug on main today and also affects `defShard` (`swHandler.ts:84`).
- **N7.** A fixed `BRANCH_TTL_MS` (10 s) makes tests depend on a clock constant and permits a stale answer inside the window.

Related measured facts: a conditional request answered with 304 did not save rate budget (remaining still dropped; one sample); `ShardReply` carries no SHA today (`messages.ts`, the indexed `ShardReply` type); `X-RateLimit-Remaining` and `X-RateLimit-Reset` are readable cross-origin; `handleShardQuery` and `createRouteBound` are registered in `entrypoints/background.ts`, but no content client sends a shard message until the hint producer lands (the lazy send path is contained, #181).

## 2. Identity model

- **H**: the commit SHA the page claims to display. Read from the page DOM; UNTRUSTED.
- **T**: the branch tip, from the GitHub API pinned to `/repositories/<id>`. Trusted.
- **X**: the commit SHA in the shard store key. Trusted.

H equal to a memoized tip is not proof: both can be stale together after a soft navigation. A fresh tip alone is not proof: a page loaded before a push still shows the older commit. Only H equal to a fresh T binds the answer to the displayed commit.

## 3. Decision

**H can only make the service worker refuse. It never selects the commit.** The worker returns `indexed` only when all of these hold:

1. Branch URL: H === T, where T comes from a ref read that STARTED AFTER this request arrived. A memoized or HTTP-cached tip never counts.
2. SHA URL: H === route.sha. The equality check itself needs no API call (the commit resolution of section 7 still does).
3. Store key: the key commit X equals H and T (branch) or H and route.sha (SHA URL), with the same repoId, analyzer and schema. The store key is unchanged (ADR-0007).

Consequences:

- A missing hint gives `identity-unverifiable` for EVERY route type, checked before the bound or budget, with 0 API calls. A malformed hint is a parse failure (`bad-href`), never silently treated as no hint.
- H != T gives `stale`. The worker does NOT answer for H after checking that H is a commit: that would let the hint select the commit.
- The tip is never memoized. `BRANCH_TTL_MS` is deleted. Only `{repoId, tag names}` is memoized for one window, with the timestamp taken when the read STARTS.
- Ref reads (repoId and matching-refs) use `cache: "no-store"`. `git/commits/<sha>` keeps the default mode (immutable).
- Reply and acceptance are exact (section 5).

DEFAULT (OPEN founder item 1, section 10): navigation on a stale branch page (H != T) is refused with `stale`; the user reloads.

## 4. Message schema delta (`messages.ts`)

- Request `ShardRequest = { kind: "shard"; href: string; observed?: string }`. Exact key set `{kind, href}` or `{kind, href, observed}`. `observed` must match `/^[0-9a-f]{40}$/` exactly (no case fold, no trim). Anything else (number, null, empty string, 39 or 41 characters, uppercase, an extra key) makes the parse return null and the worker answers `bad-href`, before the sender check and before any API call. Size bounded by `MAX_HREF` (2048) plus 40.
- `parseHrefRequest` (`messages.ts:12-20`) is generalized with an `allowObserved` flag so `defShard` stays exactly two keys.
- Reply: `indexed = {ok: true, status: "indexed", sha, path, size, data}`; `parseShardReply` requires `sha` as 40-hex and the exact key set. `stale` and `identity-unverifiable` are added to `ShardQueryFailure` and `FAILURES` (`messages.ts:63-95`).
- Client mapping: `stale` shows "page out of date, reload to navigate"; `identity-unverifiable` maps to unavailable. Neither is retried per click.

`handleShardQuery` order (`shardQuery.ts:53-103`): 1 parse (`bad-href`); 2 sender (`forbidden`); 3 observed absent (`identity-unverifiable`); 4 SHA route with observed !== route.sha (`stale`); 5 resolve through the bound and the coalescer; 6 `identifyCommit`; 7 identity.sha !== observed (`stale`); 8 language, then store lookup on `e.key.sha === observed` (equal to identity.sha); 9 reply with `sha`.

## 5. Content side (blocked on PR #153)

- **Hint source.** `script[type="application/json"][data-target="react-app.embeddedData"]` (exactly one node). The JSON is ROUTE-KEYED (spike 2026-12-04, anonymous Chromium, public repos; report `soft-navigation-spike.md` in the CIB-25 session scratchpad, to be linked once archived): there is no top-level `payload.refInfo` or `payload.path`. The fields are `payload.codeViewLayoutRoute.{path, refInfo.{name, currentOid}}`, mirrored in `payload.codeViewBlobLayoutRoute` (which also carries `refType`: `branch`, `tag` or `tree`; for a SHA URL `refInfo.name` is the 40-hex SHA and `refType` is `tree`). Only the layout route is read; the blob layout route is not (a fallback and an agreement check between the two copies were implemented and dropped because the lazy chunk gzip budget of 4096 B has no room; the URL gate below is the safety check). If GitHub removes the layout route the reader yields no hint (fail closed). `listCacheKey` is not a commit identifier and is never used. The `react-partial.embeddedData` copies are ignored. The "latest commit" SHA is NEVER used.
- **Soft navigation.** The payload is a snapshot taken at document load. After an in-app soft navigation (tree click, history back) the URL and title change but the payload still describes the previous file (observed; zero mutations on the node). A tag or branch switch is a full document load with a fresh payload. The reader is therefore stateless and re-reads on every lookup (no observers, no listeners, no timers) and accepts the hint only if it describes what the URL names now.
- **Self-consistency gate.** Branch or tag route: `refInfo.name + "/" + path` must equal `route.refAndPath` (URL text, never `refType`). SHA route: `currentOid` equals `route.sha`, `refInfo.name` equals the SHA, and `path` equals `route.path`. `currentOid` is exactly 40 lower-case hex and `name`, `path` are strings. On failure the client sends no `observed` (the worker answers `identity-unverifiable`).
- **No repository identity in the gate.** The gate compares only ref and path (and the SHA on a SHA URL), not owner/repo; the defence in depth is the worker's fresh-tip rule, and a cross-repository navigation is normally a full document load with a fresh payload.
- **Residual.** A tip advance inside a long-lived document cannot be seen in this payload (the `currentOid` stays the load-time tip); the worker's `H === fresh tip` rule turns that into `stale`, never a wrong answer. The payload shape is private and may change (fail closed: no hint). Only Chromium was tested; logged-in and private-repo pages are NOT_VERIFIED. Parsing a 2 MB payload measured about 6-8 ms.
- **Placement.** Lazy chunk only, never the bootstrap. Parse once per route, with a byte cap on `textContent`.
- **Reply acceptance.** The client accepts only if `reply.sha === observed` AND `reply.path` equals `payload.path` exactly. This replaces the suffix check at `lazy/transport.ts:21-24` in #153, which is insufficient.
- **Epoch and page memory.** A per-tab epoch is incremented on every `watchRoute` change; page memory is keyed `(routeKey, observed)`; replies from older epochs are discarded. Clicks are still answered from page memory (no service-worker round trip; warm P95 unchanged).
- The comments at `chunk.ts:37` ("never text or attributes read from the DOM"), `lookup.ts:2` ("never ... text read from the page") and the `lookup.ts` request-type comment are updated to state the one authorized exception (ADR-0009 addendum).

## 6. Closure of P1 to P5 and N7

- P1: the tip is never memoized; the remaining memos (SHA-route success, failures, `{repoId, tags}`) take `at` = start time (`routeBound.ts:146`).
- P2: the hint is required and must equal a fresh T.
- P3: `matchingHeads(first)` runs fresh on every branch request and re-derives the longest-branch split. Force push or delete gives `stale`. GAP the worker cannot close: a branch renamed `feature` to `feature/x` at the same tip, or a tag `<branch>/<dir>` created in-window at the same commit, shifts the path split while H === T. Only the content side catches it, by comparing `reply.path` exactly with the page's `payload.path` (section 5).
- P4: GitHub would render the SHA-named branch, so `refInfo.currentOid` differs from `route.sha` and the request is refused with 0 calls. The same-commit case is caught by the content-side path check.
- P5: `no-store` on ref reads.
- N7: `BRANCH_TTL_MS` deleted; tests use literal times and assert API call counts.

Residual (threat model T3): a page-world actor that forges both the displayed code and the hint controls what the user sees anyway. Worst case the extension answers for a real tip commit of the same repository: no cross-repository answer, no escalation.

## 7. Cost model (API calls per request)

| Case | Calls |
|---|---|
| Missing or malformed hint | 0 |
| SHA URL, hint mismatching | 0 |
| SHA URL, cold | 4 (memoized one window per tab and route) |
| SHA URL, repository id remembered (CIB-143) | 3 (heads, tags, isCommit; the id alone is memoized per owner/repo for one window, age taken at read start; same accepted rename/transfer residual as the branch facts; tags, heads and the commit check are never memoized) |
| Branch URL, cold (no `{repoId, tags}` memo for owner/repo plus first segment) | 3 |
| Branch URL, warm | 1 (`matchingHeads`, `no-store`) |

Concurrent requests (branch URL). Tip reads are coalesced (section 8): any number of requests that arrive while a tip read is in flight cost at most one follow-up read, so N concurrent warm requests for one repository and prefix cost at most 2 calls, not N. The repository id and tag reads (CIB-24) go through the same coalescer under the same arrival rule (keys `id/github.com/<owner>/<repo>` lowercased and `tags/<repository id>/<prefix>`; a settled read is never reused, so a request that arrives after a read was issued waits for one follow-up read and the facts it memoizes are never older than its own start), so N tabs that start cold at the same time cost 1 repository-id read + 1 branch-list read + 1 tag read = 3 calls (was 2N + 1), and more only when a tab arrives after a read was issued. A joiner pins its own adapter to the shared id. Nothing about the tip changes: it is still never cached. This is a measured count of the fake API in the unit tests, not a latency or rate-limit measurement.

The new memo keys on owner/repo (lowercased) plus the first path segment and serves every file on the branch. Conditional requests (If-None-Match, 304) are not in the model: they do not save budget.

## 8. Dedup: trailing coalescing

Status: IMPLEMENTED in `apps/extension/src/sw/tipReads.ts` (PR 4a), not yet exercised in real Chrome (NOT_VERIFIED). A worker-level coalescer keyed by the repository id and the prefix (the request path `/repositories/<id>/git/matching-refs/heads/<first>`; the id is learned from the wrapper's own `repoId` answer or `pin`, and a read with no known id passes through) with a SEQUENCE counter, not a clock. Each caller takes `ticket = ++seq` on arrival; each read records `issued = ++seq`. A caller joins a read only if `issued > ticket`; otherwise it waits for the single follow-up read. At most 2 calls per burst for any number of tabs. A completed read is never reused. The ticket is taken when the request reaches `handleShardQuery`, before its first await, so a read issued after arrival but before the request's own read call (for example while it waits for the repository-id read) still qualifies. The follow-up read is issued only after the read in flight has settled, so a waiter waits for one in-flight read plus its own follow-up read (no latency number is claimed). A tip read has a deadline (10 s, `DEFAULT_READ_DEADLINE_MS`) armed only while it is in flight and cancelled when it settles; there is no idle timer or polling. A read that misses it is abandoned: its holders fail closed (`unavailable`, no URL text), the key is freed, waiters share one fresh follow-up read, and a late settle of the abandoned fetch is dropped. The fetch itself cannot be aborted from the coalescer (the adapter owns it) and stays charged to the budget because the call was made. A hung read therefore gives `unavailable`, and that answer is memoised for the 60 s route-memo window for that (tab, route). The 10 s value is a design choice, not a measurement (NOT_VERIFIED against real latency). The existing in-flight join (`routeBound.ts:152-153`) is disabled for branch routes and kept for SHA routes.

## 9. Budgets (best effort per worker lifetime)

Status: IMPLEMENTED in `apps/extension/src/sw/callBudget.ts` and `tipReads.ts` (`coalescedApi`, PR 4b), not yet exercised against real GitHub rate-limit headers or in real Chrome (NOT_VERIFIED). Unit of account: one API call (one fetch), not one request. A gate in the per-request adapter wrapper reserves one unit before every call that would reach the network; a call that joins a tip read in flight, or is answered from the facts memo or the SHA-route memo, is not charged. The creator of a follow-up read pays when it schedules it, not the tabs that later join it.

- Per tab: at most 12 calls per 60 s. Worker aggregate: at most 24 per 60 s and 55 per hour. The "window" is 60 s (`BUDGET_WINDOW_MS`, closing the earlier OPEN value: it equals the memo window `DEFAULT_WINDOW_MS`). A spend frees exactly one window (or one hour) after it was made. A request is charged one unit per call it makes, so a cold branch request is 3 units, a warm one 1, a SHA URL 4. The checks are all or nothing.
- At exhaustion the reply is `too-many-requests` and no call is made. This replaces the earlier start-count caps in `routeBound.ts` (12 resolution starts per window, 40 per hour, 6 distinct routes per tab, fixed 5 minute cool-down), which counted a 1-call warm request like a 4-call one. The hourly cap went from 40 starts to 55 calls; it does not raise the ceiling of the unauthenticated 60 per hour, it makes the accounting match the calls actually made. A user who navigates more than 55 branch pages an hour from one IP still gets `too-many-requests` (fail closed, by design).
- Cool-down. The adapter reports every api.github.com response as numbers (`RateSignal`: limited, remaining, reset in epoch ms, retry-after in ms; no URL, no header text). A 429, a 403 that names the limit, or `X-RateLimit-Remaining` of 2 or less starts a cool-down in which no call is made and every request is refused `rate-limited`. It ends at the LARGER of `Retry-After` and `X-RateLimit-Reset` when both are present (not `Retry-After` else reset), capped at one hour from now. Only a `Retry-After` made of digits (seconds) is parsed; an HTTP-date `Retry-After` is ignored. With no usable time (no usable reset header, malformed, or a reset already in the past) it lasts the 5 minute fallback, and that fallback never replaces or shortens a cool-down that is already running. A successful response with remaining 2 or less is still served; the following calls are refused. The follow-up of a tip read re-checks the cool-down when it is issued, so nothing is sent after a response started one. The worker never polls GitHub to learn the reset. Refusals (`too-many-requests`, cool-down `rate-limited`) are not remembered by the route memo, so they end with the budget or the cool-down and not a window later; a real API failure of a route is remembered as before.
- No polling and no timers in the budget code: time is read only when a call is charged or a response is observed. (The only timer on this path is the 10 s tip-read deadline of section 8, armed only while a read is in flight.) The worker does not abort requests (aborting refunds nothing and the worker keeps no tip state).
- Residuals: state is per worker lifetime and lost when Chrome stops the worker (loosens the bound). A wall-clock step, in either direction, distorts the accounting: a step back makes old spends look expired and ends a running cool-down (loosens); a step forward expires spends early and ends a cool-down early (also loosens). The quota is shared with every other use of the IP, so a budget is not a guarantee that GitHub answers. Calls of the legacy `defShard` path (`swHandler.ts`) are neither charged nor refused; its responses do feed the cool-down, so a 429 there stops the shard path too. The id and tag reads of concurrently cold tabs are coalesced like the tip read (section 7): the creator pays, joiners are not charged.

## 10. Open founder items (OPEN, not decided)

1. Navigation on stale branch pages (H != T). Design default: refuse with `stale`. Confirmation or an alternative is OPEN.
2. Conditional on the PR 6 spike: if the embedded data is stale after a soft navigation, either accept fail-closed (default) or authorize an additional DOM source or permalink flow (which extends the founder's authorization). OPEN.

Requiring the hint for SHA URLs is NOT a founder item.

## 11. Test and mutation plan

All tests use a fake clock and a fake API that records calls, and assert call counts.

- Branch update inside the former 10 s window: hint A, tip A gives indexed A; push B; at +1 ms hint B costs 1 more call and gives B; hint A gives `stale`.
- Force push: tip A to unrelated A'; hint A gives `stale`; A's shard is never served for A'.
- Stale browser page: hint A at +1 h, tip B gives `stale`, never B.
- Forged hint matching stale cache: A resolved, push B, hint A at +1 ms gives a fresh read and `stale`; also a random valid hex hint, and a hint equal to another repository's indexed commit.
- SPA navigation (worker side): two routes back to back in one tab; a late completion of one never affects the other's reply or memo. The epoch test is in the content PR.
- Concurrent tabs: deferred fake API, N tabs gives at most 2 calls; a tab arriving after the push gets B; a tab arriving before a read was issued joins that read.
- Out of order: slow read for hint A, fast for hint B; each reply bound to its own hint.
- Rate limiting: 403 with remaining 0, 429, remaining 2 or less gives `rate-limited`, cool-down, 0 calls during it; exhausted budget gives `too-many-requests`; never `indexed`.
- Missing hint: `identity-unverifiable` with 0 calls; each malformed variant gives `bad-href` with 0 calls.
- P1: the SHA-route memo expires at start + window. P3: branch delete or a longer-branch create at a different tip gives `stale`; a rename at the same tip makes the reply carry the new split (the content PR rejects on path). P4: SHA route with hint != sha gives `stale` with 0 calls. P5: `githubApi.test.ts` asserts `init.cache === "no-store"` for repoId and matching-refs and that `git/commits` leaves it unset.

Mutations, each of which must turn a test red: remove the H === T check; serve the tip from a memo with any TTL above 0; drop the no-hint refusal; accept an uppercase hint; drop `no-store`; join a read whose `issued <= ticket`; set the memo `at` to completion time.

PR 4 mutations (mapping derived by reading the tests, not executed): join a read with `issued <= ticket` or answer N late requests from the pre-arrival read (`tipReads.test.ts`, the "arrives after a tip read was issued" tests in `shardQuery.test.ts`); budget off by one, `>` written as `>=` or the window edge `<` as `<=` (`callBudget.test.ts` exact-cap tests, `requestBudgets.test.ts`); ignore Retry-After (`callBudget.test.ts` and `requestBudgets.test.ts` end the cool-down at 10 s, not 5 minutes); use the aggregate for the per-tab check or the per-tab for the aggregate (asymmetric 3 and 5 limits in `callBudget.test.ts`, per-tab buckets in `requestBudgets.test.ts`); charge a joiner (`tipReads.test.ts`, `requestBudgets.test.ts` five-tab test); skip the cool-down re-check when the follow-up read is issued (`tipReads.test.ts`); remember a refusal in the route memo (`routeBound.test.ts`).

The KNOWN-RISK characterisation tests merged in #169 (`identityMatrix.test.ts` about lines 351-445, which import `BRANCH_TTL_MS` at line 16 and use it at about lines 362, 402 and 426-442) are flipped to assert the new behaviour and the `BRANCH_TTL_MS` import is removed; the test at about line 497 ("advanced branch") is rewritten. `routeBound.test.ts` has no such import. Line numbers are as of origin/main c1b5fb9 and drift.

Real Chrome (hosted job, content PR): hint extraction on hard-loaded branch and SHA blob views; whether the embedded data stays fresh across soft navigation (tree to blob, blob to blob via the file tree, back and forward); that `no-store` bypasses the HTTP cache from the extension worker; `JSON.parse` cost on a large file. End-to-end push-during-session needs a writable fixture repository: NOT_RUN unless provisioned.

## 12. Slices

1. PR 1 (this): ADR-0013, ADR-0007 and ADR-0009 addenda, threat model T2/T3, founder record D7. Docs only.
2. PR 2 (MERGED, #172, merge commit c4d470b9): `cache: "no-store"` for repoId and matching-refs in `githubApi.ts`, test in a separate commit.
3. PR 3, split in two. PR 3a (MERGED, #174, merge commit 8303cbdb): schema, reply `sha` (inseparable for the strict parser), comment fixes, parser tests. PR 3b (MERGED, #175, merge commit adda1635): policy (delete `BRANCH_TTL_MS`, `sw/refMemo.ts`, `resolveRoute(route, api, known?, learned?)` with adapter `pin`, `shardQuery.ts` order), then each test suite.
4. PR 4, split by size. PR 4a (coalescer, `tipReads.ts`, PR #185): section 8. PR 4b (call-unit budgets and header-driven cool-down, `callBudget.ts`, stacked on 4a): section 9. Both implemented in code; neither is verified in real Chrome.
5. PR 5: content client (BLOCKED on #153). PR 6: real-Chrome evidence.

Not changing: the store key, `checkShard`, `identifyCommit` semantics, the `defShard` schema (`swHandler.ts:84` still indexes the current tip; a stale page stays unindexed for H, which gives `stale`). Adding the hint to `defShard` is DEFERRED.

## 13. Residuals and NOT_VERIFIED

- Hint source fragility: the embedded data is undocumented GitHub internals. NOT_VERIFIED whether it updates on a React soft navigation; if it does not, the self-consistency gate fails closed after most in-app navigation. That is correct but a large loss of coverage (open founder item 2).
- The same-tip rename and the in-window tag cases depend on the content-side exact path check; the worker alone is not self-sufficient for P3. There is no consumer until PR 5, so no exposure meanwhile.
- The 304 measurement is one sample. Budgets are best effort per worker lifetime.
- UX regression: pages loaded before the latest push lose navigation until reload.
- Everything in this ADR is design only except what sections 8 and 9 mark IMPLEMENTED; no browser run backs any number or behaviour here, and the call counts are counts of fake-API calls in unit tests, not measurements of GitHub or of latency. NOT_VERIFIED for PR 4: how real api.github.com spells `x-ratelimit-*` and `retry-after` on a real 403 or 429 (the adapter reads them as plain decimal numbers and ignores anything else), whether those headers are readable from the extension worker in every case, and real-Chrome behaviour.

## 14. Follow-up deliverables

- Update the CIB-25 acceptance criteria and the protocol contracts to match this ADR (requested by the founder's Option A decision). The Jira edit is done by the coordinator, not by this repository's PRs.

## Addendum (2026-12-04): stale-page default resolved; soft-navigation spike and selection

This section is appended on its own so it does not overlap edits to the numbered sections above (for example a later fix of the hint's real payload shape in section 5). Where the two differ, the numbered section is the text to correct, and this addendum records the evidence and the decision.

### A1. Open founder items of section 10

- **Item 1 (navigation on stale branch pages, H != T): RESOLVED** by the founder's second packet, item P2-4 (`docs/discovery/FOUNDER-DECISIONS-2026-12-04.md`, "Second decision packet (P2)"). Fail closed by default: never navigate with an index for a different commit or file. The user sees a lightweight, non-intrusive stale indication with a refresh action; no automatic reload; the reading position is not disturbed. A later exact-SHA historical navigation may be evaluated separately if its correctness is demonstrated. This confirms the design default ("refuse with `stale`").
- **Item 2 (additional DOM source or permalink flow): not authorized.** The spike below shows the embedded data does not update on a soft navigation. The fail-closed default stands (P2-5 delegates the technical choice to engineering). No extension of the founder's Option A authorization was granted.

### A2. Spike: `react-app.embeddedData` across hard load and soft navigation

Status: Proposed (docs only; no code change implied by this text). Delegated by P2-5.

Method and provenance: read-only navigation of public pages, Playwright with a fresh anonymous browser context (no login, no user profile), about 12 page loads, Chromium only, 2026-12-04, one machine. A document-wide MutationObserver, Navigation API listeners, `history.pushState` and `replaceState` wrappers and capture-phase listeners for turbo, soft-nav and popstate events were injected. No page HTML was saved. Everything below is hand-measured and OBSERVED on that run; it is not a CI result, and every variant not listed is NOT_VERIFIED. The session report is not committed.

**Payload shape (corrects the brief).** The JSON is route-keyed. `payload.refInfo` and `payload.path` do not exist at the top level. Top-level keys: `payload`, `title`, `appPayload`, `meta`. On a blob page `payload` held `codeViewBlobRoute`, `codeViewLayoutRoute`, `codeViewFileTreeLayoutRoute`, `codeViewBlobLayoutRoute` and `codeViewBlobLayoutRoute.StyledBlob`.

- `payload.codeViewLayoutRoute`: `path` and `refInfo = {name, listCacheKey, canEdit, currentOid}`.
- `payload.codeViewBlobLayoutRoute`: `path` and `refInfo = {name, listCacheKey, canEdit, refType, currentOid, canEditOnDefaultBranch, fileExistsOnDefault}`.
- `refType` observed: `branch`, `tag`, and `tree` for a SHA URL (then `name` is the full 40-hex SHA).
- `listCacheKey` is not a commit identifier; do not use it.
- Exactly one matching script node per document in the five routes checked.

**Observations.**

| Question | Result |
|---|---|
| Present and correct on hard load | OBSERVED yes, 5 pages (plus one more public repository): layout and blob routes agree on name, `currentOid` and path. A `facebook/react` URL redirects to `react/react`. |
| Updated after a soft navigation (tree click) | OBSERVED NOT updated. After a click from `README.md` to `package.json` the URL and document title changed, but the node kept the same id and size and still reported `path = README.md`, the same `name` and the same `currentOid`. A marker on `window` survived, so there was no document reload. Back navigation (popstate) behaved the same. No MutationObserver record for the node in any soft navigation. |
| Updated after a branch or tag switch | OBSERVED yes, through a FULL document load (new node, `turbo:load`, `pageshow`, marker lost), tested with a tag. A branch switch was not exercised separately (same picker): NOT_VERIFIED, inferred. |
| Updated when a branch tip advances in a long-lived tab | NOT_VERIFIED (no way to move a tip in a read-only run). Inference only: the oid is a snapshot taken at document load. |
| Signals on a soft navigation | Fired: GitHub-internal `soft-nav:*` events, `history.pushState`, Navigation API `navigate`, `currententrychange` and `navigatesuccess`, and `popstate` on back. Did not fire: any `turbo:*` event and any `react-app:*` event (listeners registered, never called). Only a hard load fires `turbo:load`, `pageshow` and the node's addition. `soft-nav:*` are undocumented internals. |
| Cost on large files | Payload up to about 2.0 MB (about 90% is the rendered file body in `StyledBlob`); the needed `codeViewLayoutRoute` part is about 0.7 to 0.8 KB. `JSON.parse` took about 0.1 to 8 ms, about 6 to 8 ms for 2 MB. Indicative only. |

Not studied (NOT_VERIFIED): non-Chromium browsers (the Navigation API is Chromium-first), logged-in and private-repository pages, other rollout variants (A/B), bfcache restore, and an unexplained truncated payload seen once.

### A3. Decision (proposed for owner review): stateless re-read per intent, with a URL-consistency guard

Keep re-reading the embedded payload at each lookup. Accept a hint only when its `path` and `refInfo.name` equal the path and ref derived from the CURRENT location (the final location after redirects, not a typed URL) and `currentOid` is a 40-hex SHA. Otherwise treat the hint as absent and use the non-hint path. Read `codeViewLayoutRoute` only; there is no fallback to `codeViewBlobLayoutRoute` (as implemented in `apps/extension/src/lazy/pageHint.ts`: the blob route is a mirror, and a fallback and agreement check were dropped because the lazy chunk gzip budget of 4096 B has no room, see the hint-source note in section 5; an absent layout route yields no hint, fail closed); require both oid and name. Key the guard off the URL-derived ref text, not `refType`. Do not add a MutationObserver, a Navigation API listener, turbo or soft-nav listeners, or timers. Do not retain the parsed payload (parse, pick the three fields, drop).

Why: the signal that something is wrong is not a mutation; it is a mismatch between the payload and the location. A lookup-time check is stateless, adds no lifetime and is a pure function that fixture tests can cover.

If the content-script reader of the hint (the pageHint code) trusts the payload without comparing `path` and `refInfo.name` to the URL, then after one in-app tree click it attributes the previous file's commit oid to the new file (observed above). Whether the shipped code does so is NOT_VERIFIED here and belongs to the code PR.

### A4. Rejected alternatives

- **MutationObserver on the script node:** no mutation occurs on a soft navigation, the only case where the payload is invalid. On a hard load the content script restarts anyway. It would add an idle observer lifetime and lazy-chunk bytes, and give false assurance.
- **Navigation API plus turbo events:** `turbo:*` does not fire on a soft navigation; `soft-nav:*` are undocumented GitHub internals; Navigation API support outside Chromium is NOT_VERIFIED; it adds listeners and bytes, and the lookup-time validation covers the same cases.
- **Hybrid (guard plus observer or navigation invalidation):** no scenario found where the extra signals add correctness beyond the guard; it adds lifecycle surface and bytes.

### A5. Consequences and residual risks

- **Same-URL commit change inside one document cannot be detected from this payload.** A changed commit arrives only with a new document (the content script and its held state restart). The hint means "ref state at document load", never "current tip", and freshness is never claimed from it. After a tip advance in a long-lived tab the oid is the load-time tip (NOT_VERIFIED how github.com's own displayed content behaves); the server-side H != T check of section 4 still returns `stale`.
- The payload shape is private and may change (routes renamed, or an updating payload on soft navigation). The reader must fail closed to the non-hint path and be covered by a contract test on a captured fixture; a periodic live canary is outside this addendum.
- Lazy chunk budget: the guard replaces comparison logic and is expected to be byte-neutral; the headroom was recorded as 8 B (4088 of 4096) when this addendum was written; about 2 B (4094 of 4096) on current main per the architecture audit and ADR-0012 (implementation status, gzip headroom 2 B); NOT_VERIFIED, not re-measured. Any overrun needs an ADR-0009 budget note. Bootstrap size and idle memory are unchanged. Parse cost is about 8 ms worst case per intent; read only when the guard needs it.
- Test outline for the code PR: fixtures for branch, tag and SHA URL (`refType = tree`), a soft-navigation mismatch (README versus package.json), malformed JSON, a missing route, multiple nodes, and a regression test for the stale oid after a tree click. Live-site behaviour stays NOT_VERIFIED in CI and is an owner-run canary. Out of scope: tip-advance freshness, non-Chromium behaviour, private repositories.
- **User-facing wording after an in-app navigation (approved behaviour, P2-4: fail closed, no automatic reload).** When the page changes file without a document load (the GitHub file tree, or Back/Forward), the page's embedded data no longer describes the URL, so there is no hint and Codebax cannot confirm which commit the page shows. It sends nothing to the service worker, does not navigate, and shows "This page may be out of date" with a Refresh button. Refresh, or open the file directly, to use Go to Definition and Find Usages there. Codebax never reloads the page by itself; Refresh is a trusted click that reloads the current URL once. Evidence (on main): the hosted real-Chrome fixture run with `history.pushState` and unchanged embedded data, merged in #274 (92c3719c): assertions `soft-nav-fail-closed` (counter proven by a real send; zero messages, zero navigations, stale chip absent before the click and shown after), `soft-nav-refresh-reloads-current-url-once`, `soft-nav-open-file-directly-works`; `requestShard` sends nothing without a hint since #273 (0ddef39a). GitHub's own client navigation remains NOT_VERIFIED in the harness (`live-soft-navigation-fails-closed`).

### A6. Reconciliation with the shipped code (2026-12-08, CIB-79 and CIB-78; documentation only)

Status: Proposed for owner review, like A2 to A5. The code is unchanged by this note.

A3 says "do not add a Navigation API listener". The shipped chunk does have one, so the two must be read as covering different things:

- **Commit identity (what A3 decides): stateless.** The hint is re-read for every request (`lazy/pageHint.ts`, `lazy/lookup.ts`) and accepted only when it describes the URL now (A3 guard). A held shard is keyed by (route, hint): a different hint under the same URL drops it, an in-flight reply of an earlier (route, hint) is discarded, and a click-time recheck compares the reply's SHA and path to the hint read at that moment (`lazy/navigate.ts`). No observer, listener or timer is used to track the commit. This is the selected approach.
- **Route lifecycle (not a commit signal): the bootstrap's `currententrychange` listener** (`routeWatch.ts`, ADR-0002 decision 1, CIB-27). It reports only a change of the supported route key; it never reads the commit and never decides identity. It drops the held shard, any pending lookup, the chip and the panel, and re-arms the intent trigger. It installs nothing without the Navigation API, and forged (untrusted) events are ignored. A4 rejects a listener as the way to detect a commit change; it does not reject this lifecycle use.

What follows from A5 stays true: a commit change under an unchanged URL and an unchanged payload is not observed. It is refused when a request is made, because the service worker compares the hint with the fresh branch tip (H against T, `stale`), and the click-time recheck refuses a reply that does not match what the page shows then. Proactive detection of such a change is not provided and is not claimed.

Evidence on `mvp-1.0` (unit and fixture level; live github.com remains NOT_VERIFIED): `lazy/hintEpoch.test.ts` (same URL with another commit, hint lost, branch re-split, in-flight and out-of-order replies), `lazy/pageHint.test.ts` (stale payload after a soft navigation, forged or inconsistent hint), `lazy/definitionControllerNegative.test.ts` and `lazy/navigate.test.ts` (reply for another commit or file, hint vanishing in flight, forged and replayed capability), `lazy/boot.test.ts` and the hosted-Chrome assertions of #274 (no message, no navigation, chip shown, Refresh reloads once on a trusted click).
