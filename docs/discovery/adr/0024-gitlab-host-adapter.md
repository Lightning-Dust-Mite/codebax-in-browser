# ADR-0024: Second host adapter, GitLab first: fail-closed adapter contract, evidence and open decisions (status: PROPOSED, CIB-52; docs only, no code)

Status: PROPOSED. Nothing here is implemented, built, or run in a browser. No GitLab page, API or archive was exercised: every GitLab fact is read from documentation (section 3) or is NOT_VERIFIED. An independent review precedes ACCEPTED. Development-ahead on `mvp-3.0` was authorised by the founder on 2026-12-10; `READY_FOR_RELEASE` is false and nothing here is a release, tag, publication or deployment.

Base: `origin/mvp-3.0` at `607fea0f` (synced to `mvp-1.1@03601c15`); the independent review read the same anchors at `eee47149` (tip at review time; only `analyzerHost.ts` and `offscreenHandler.ts` changed, outside everything cited here). Every `file:line` below was read at `607fea0f` and re-verified at `eee47149`; paths are repository-relative.
Evidence classes: SRC (read from this repository), DOC (a repository document), WEB (GitLab documentation, URL and retrieval date 2026-12-10), NOT_VERIFIED (not exercised or not documented).
Numbering: `0023` is the highest id on the base at the time of writing. At push time no other `0024` existed on any remote branch or open PR; if one merges first, this ADR is renumbered in its own PR. The website ADR index is not edited here (one-document scope).
Decision level: Level 1 (architecture inside existing guarantees) for the contract; the permission, host-set and identity-type questions in section 11 are Level 2 and are not decided here.

## 1. Context and the ticket

CIB-52 (Jira, read-only, 2026-12-10): "evidence-based decision and design for GitLab first, Bitbucket only if evidence supports it: DOM/URL structure, immutable-commit URLs, read APIs and rate limits, auth model, permissions." Acceptance: (1) per-host fixtures and a fail-closed adapter contract shared with the GitHub adapter; (2) minimum host permissions per host (requested only on that host); (3) documented unsupported features, no automated login to third-party sites; (4) decision recorded in an ADR with the measured effort and expected user value. Parent epic CIB-9; CIB-54 (version acceptance 3.0) re-runs all gates per supported host and checks "host permissions minimal per host".

This ADR covers the contract (acceptance 1, partly), the permission design (2), the unsupported list (3) and the decision frame (4). It does not decide anything the founder owns (section 11) and it measures nothing (section 9).

Constraints inherited, not re-decided:

- No speculative per-brand adapters (ADR-0008 section 12.3, `docs/discovery/adr/0008-browser-adapters-and-index-providers.md:410`, the heading of section 12.3; the section 12.3 rules: nothing is built without a real consumer). A host adapter is built only after founder approval of a second host; this ADR is the evidence that approval would rest on.
- Public repositories only, no credentials (ADR-0021 option A; `githubApi.ts:76-80`, `fetcher.ts` credential-free fetch).
- Founder D4 (2026-12-04): "automated website login is prohibited. Respect access restrictions and rate limits. No evasion, identity or IP rotation, or alternate-route retries. Stop immediately on access-denial, rate-limit or challenge signals" (`docs/discovery/FOUNDER-DECISIONS-2026-12-04.md:34`).
- The wrong-commit and identity path is a hard constraint (ADR-0008 section 12.3, "Hard constraints that stay"): wrong snapshot = 0 is release-blocking.
- Data policy: only the index, identity, symbol metadata and locations persist, never raw source (`docs/engineering/DATA-RETENTION.md`).

## 2. How the GitHub adapter is structured today (SRC)

There is no adapter interface file. The "adapter" is a set of modules, each with GitHub baked in. A second host must supply the same seven things; section 4 turns this into a contract.

| Concern | Where (SRC) | GitHub specifics |
|---|---|---|
| Route parsing | `apps/extension/src/route.ts:29` `parseGithubUrl` | `https:` only, hostname `=== "github.com"` (`:38`), no port, no userinfo, segment `blob` at index 3 (`:46`), percent-decoded once, rejects empty/`/`/`\`/control segments, owner/repo grammars (`:15-16`), `BlobRoute` has `owner`, `repo` (two segments), `refAndPath`, optional claimed `sha` (`:25` `SHA40`). The SHA comes only from the URL path. |
| Ref resolution | `refResolver.ts:24` `GithubApi`, `:85` `resolveRoute` | repoId; `isCommit`; `matchingHeads`/`matchingTags` with `complete`; `pin`. Incomplete branch list is `unavailable` (`:129`); tag that could be the ref is `ambiguous` (`:142`); a branch named like the SHA is returned as a branch so identification refuses (`:146-148`); an adapter rejection is `unavailable` (`:92-97`). |
| Commit identity | `snapshot.ts:49` `identifyCommit`; `:19-28` `SnapshotKey` | Only `commit` or longest-prefix `branch` resolutions bind. `host` is the literal type `"github.com"` (`:20`, runtime check `:75`; `snapshot/identity.ts:12`, `:41`). |
| API adapter | `githubApi.ts:59` `createGithubApi` | `credentials: "omit"`, `redirect: "follow"`, `referrerPolicy: "no-referrer"` (`:76-79`); final URL must be on the allowed host list (`:88`); calls pinned to `/repositories/<id>` and a redirect to another path is refused (`:93`); 404/410 `not-found`, 429 or 403 with exhausted/`retry-after` `rate-limited` (`:97-108`); body cap 5 MB by header and by streamed count (`:16`, `:113-117`, `:185`); `matchingHeads` refuses any entry it did not ask for (`:143`); `isCommit` requires the response `sha` to equal the request (`:168`). |
| Archive fetch | `fetcher.ts:11` `ALLOWED_HOSTS`, `:36` `codeloadUrl` | `https://codeload.github.com/<owner>/<repo>/tar.gz/<40hex>`; allowlist re-checked after redirects (`:101`). |
| Archive identity | `snapshot/identity.ts:63` `rootMatchesSha` | The archive's single top-level directory must end `-<sha>` and equal the requested SHA. |
| Source filter | `snapshot/allowlist.ts:10` | Host independent. |
| DOM | `githubDom.ts:5-63`, fixtures `apps/extension/tests/fixtures/github/` | `mainRegion` is null unless exactly one `.react-code-lines` (`:47`); `lineNumberOf` is null on disagreement or nesting (`:31`). Fixtures are partly hand-written approximations (fixtures `README.md`); `blob-live-ssr.html` was captured from one logged-out GET. |
| Manifest and egress | `wxt.config.ts:22-23,33`; `gates/manifest-lint.ts:36,96,357,362`; `gates/extensionPagesCsp.ts:13`; `apps/extension/entrypoints/content.ts:14` (not under `src/`); `messages.ts:233` | content script and WAR `matches` exactly `https://github.com/*`; `host_permissions` exactly `https://codeload.github.com/*`; `optional_host_permissions` is an error (`:362`, "not allowed yet"); CSP `connect-src https://codeload.github.com https://api.github.com`; sender origin must be `https://github.com`. |
| Regression matrix | `githubAdapter.regression.test.ts:19-150` | URL shapes, soft navigation, wrong-commit hint rejection, unknown DOM fails closed. |

Observed structural facts that bear on a second host:

1. The route type is two-segment (`owner/repo`). GitLab projects live under arbitrary-depth namespaces (WEB, section 3); `BlobRoute` cannot represent them without change.
2. The API interface is named and shaped for GitHub (`GithubApi`, `matching-refs` semantics).
3. `SnapshotKey.host` and `SnapshotIdentity.host` are the single literal `"github.com"`, so cross-host key isolation is not expressible yet. These files are on ADR-0008's list of paths that stay untouched.
4. Every host-bearing string is pinned by a protected gate with exact equality (section 6).

## 3. GitLab facts (WEB, retrieved 2026-12-10, all pages fetched on that date; nothing exercised live)

| # | Fact | Source |
|---|---|---|
| G1 | A file permalink example is `https://gitlab.com/gitlab-org/gitlab/-/blob/d768310246d88433a5534576776939d81846f19e/config/gitlab.yml.example#L35-37`; embedding requires the full 40-character SHA, a branch or tag name is not embedded, the link must be on the same instance. The page does not state `/-/blob/` as a rule; it appears only in that example. Subgroup nesting and raw/blame/tree shapes are NOT documented there. | https://docs.gitlab.com/user/markdown/ ("Embed code from a repository") |
| G2 | `id` of a project is an integer or the URL-encoded `NAMESPACE/PROJECT_PATH` (`/` as `%2F`). A path that is not encoded matches no endpoint and returns 404. Only GET and HEAD are redirected for a moved project's old path. | https://docs.gitlab.com/api/rest/ |
| G3 | Offset pagination default; `per_page` default 20, max 100; `Link` header with `rel` `prev/next/first/last`; keyset pagination on selected endpoints (`X-NEXT-CURSOR`); some pagination headers may be missing for large results; "GitLab.com users may also not receive some pagination headers". The page lists no 401/403/429 codes and does not mention CORS. | https://docs.gitlab.com/api/rest/ |
| G4 | `GET /projects/:id` (documented as "Retrieve a project"): "can be accessed without authentication if the project is publicly accessible"; fields include `id`, `path_with_namespace`, `default_branch`, `visibility` (`private`, `internal`, `public`). | https://docs.gitlab.com/api/projects/ (first 100000 characters read; the remainder was not read) |
| G5 | `GET /projects/:id/repository/commits/:sha` (documented as "Retrieve a commit"): `:sha` is "the commit hash or name of a repository branch or tag"; response `id` is the commit SHA. The page says nothing about anonymous access. | https://docs.gitlab.com/api/commits/ |
| G6 | `GET /projects/:id/repository/branches` accepts `search` ("branches containing the search string"; `^term` begins with, `term$` ends with) or `regex` (re2, not with `search`); pagination by `page_token` from the `Link` header; `commit.id` is the full SHA; anonymous access allowed for public repositories. `GET .../branches/:branch` takes a URL-encoded name. `per_page` is not documented on this page. | https://docs.gitlab.com/api/branches/ |
| G7 | `GET /projects/:id/repository/tags` has `search`, `order_by` (`name`, `updated`, `version`), `page`, `page_token`; `commit.id` is the full SHA; anonymous access allowed for public repositories. | https://docs.gitlab.com/api/tags/ |
| G8 | Archive: `GET /projects/:id/repository/archive[.format]`, default `tar.gz`; `sha` "accepts a tag, branch reference, or SHA" and defaults to the default branch tip when omitted; `path` subpath; `include_lfs_blobs` defaults to `true`; "can be accessed without authentication if the repository is publicly accessible"; "For GitLab.com users, this endpoint has a rate limit threshold of 5 requests per minute." No archive response headers are documented, and the wrapper directory name is not documented. | https://docs.gitlab.com/api/repositories/ |
| G9 | GitLab.com sustained limits: "Unauthenticated traffic from an IP address: 60 each hour" (Free, Premium, Ultimate); current limits: unauthenticated traffic from an IP "500 requests each minute"; unauthenticated raw endpoint traffic for a project "800 requests each minute"; unauthenticated `/api/v4/projects` list "400 requests every 10 minutes"; files API `GET /api/v4/projects/:id/repository/files/*` "500 requests each minute" per IP and file path. Throttled requests get 429; `Retry-After` is seconds to reset; `RateLimit-ResetTime` is the reset as a date; `RateLimit-Limit` and `RateLimit-Remaining` appear on all responses, except that "rate limiting responses for the Projects, Groups, and Users APIs do not include informational headers"; some limits do not update the headers, so a 429 can arrive after a response that showed quota. The two unauthenticated figures (60/h and 500/min) are both printed; how they combine is not stated. | https://docs.gitlab.com/user/gitlab_com/rate_limits/ |
| G10 | Rate-limits (instance-configurable) page: "Repository archive: Unauthenticated requests are limited to 100 requests every minute for each IP address"; repository read limits "no limit by default"; the page does not name the `RateLimit-*` or `Retry-After` headers. This differs from the 5 per minute in G8; the page is about configurable instance limits and does not say which values GitLab.com uses. | https://docs.gitlab.com/security/rate_limits/ |
| G11 | CORS: no official GitLab document read states the policy for `/api/v4` on gitlab.com. A forum post and issue-tracker reports (not official statements) say API responses carry `Access-Control-Allow-Origin: *` when an `Origin` header is sent and no `Access-Control-Allow-Credentials`; the Web IDE docs say self-managed instances need specific CORS headers on `/api/*`. | https://docs.gitlab.com/user/project/web_ide/ (reported by search result; page not fetched), https://forum.gitlab.com/t/gitlab-api-and-the-same-origin-policy/73983 (search result only; not fetched) |

Consequences used below: the API and the archive are served on the same documented path prefix (`/api/v4/projects/:id/repository/...`), so one host (`gitlab.com`) may suffice for both, unlike GitHub's two (`api.github.com`, `codeload.github.com`); whether the archive redirects to another host is NOT_VERIFIED (G8 documents no redirect).

## 4. The adapter contract a second host must satisfy (PROPOSED)

Language is normative for an implementation ticket and says what must hold, not how it is coded. "Fail closed" means a typed refusal that selects no commit and shows no navigation.

### C1. Route parsing

1. Input is a URL string; output is a host-qualified route or null. The host check is exact string equality on `hostname` against the single configured host, after `new URL()` normalisation; `https:` only; no port; no userinfo (mirrors `route.ts:34-41`). Lookalikes (`gitlab.com.example`, `GITLAB.com` normalised by URL, trailing-dot forms) are refused.
2. Exactly one view is a route: the file blob view. Raw, blame, tree, history, edit, merge request, commit and every other view return null (as `githubAdapter.regression.test.ts:19-41` pins for GitHub).
3. Percent-decoding happens once; empty segments, `/`, `\` and control characters inside a decoded segment make the route null (mirrors `route.ts:48-57`).
4. The project identity in a route is a path of two or more segments, not a fixed owner/repo pair. The delimiter between project path and view is the host's own marker segment (GitLab: `-`, G1, only evidenced by one example; whether pre-`-` URL forms exist for blob pages is NOT_VERIFIED). A URL that has the marker more than once before the view segment, or no marker, is refused rather than guessed. Segment grammar and maximum depth are NOT_VERIFIED (GitLab's path rules were not read) and must be taken from official docs before implementation; until then the grammar is the narrowest the docs support.
5. A 40-hex first segment after the view is a claim only (as `route.ts:25`): the URL can name a branch that looks like a SHA. A page-displayed SHA never selects a commit; it is only a hint that can make the worker refuse (`route.ts:2-4`).
6. SHA-256 object-format repositories (64 hex) are NOT_VERIFIED on GitLab; the contract accepts exactly 40 lowercase hex and refuses everything else.

### C2. Exact-commit identification

1. A commit is identified only by (a) a 40-hex SHA in the URL path that the host API confirms is a commit of that project, or (b) a branch whose tip the worker read fresh from the API (`refResolver.ts:109-159` semantics): a branch tip is never remembered across requests.
2. Confirmation compares the response's own SHA to the request: `commits/:sha` accepts a branch or tag name too (G5), so the adapter requires the returned `id` to equal the requested 40-hex string (the GitHub analogue is `githubApi.ts:168`). An abbreviated or uppercase input never reaches the endpoint (`githubApi.ts:165`).
3. Ref ambiguity refuses: a branch named like the SHA or beginning `<sha>/` reports as a branch so identification refuses (`refResolver.ts:146-148`, `snapshot.ts:54`); any tag whose name could be the ref refuses (`refResolver.ts:142`). GitLab branch `search` is "contains" semantics (G6), so the adapter must post-filter by exact prefix and refuse any entry it did not ask for (`githubApi.ts:143`); it must use the documented anchor form and must not assume anchor support on the tags endpoint (G7 documents `search` without anchors).
4. Completeness: a list is complete only if the adapter can prove it. GitLab documents no `per_page` maximum for branches and tags (G6, G7) and says some pagination headers can be missing (G3); a list whose completeness cannot be established is `unavailable` (the `refResolver.ts:129` rule), never accepted as the whole set.
5. The numeric project id is read once (`GET /projects/:id`, G4) and every later call for that route uses the id, not the path, so a rename or a path taken over by another project between calls cannot mix projects (`githubApi.ts:62-67`). A redirected response must still name the pinned id (`githubApi.ts:93`); GitLab redirects moved projects for GET (G2), so this check is required, not optional.
6. The archive request uses only the verified 40-hex SHA. The `sha` parameter also accepts branch and tag names (G8): passing anything but the verified SHA is a contract violation. `include_lfs_blobs=false` is requested explicitly (G8 default is true; LFS blobs are not source) (NOT_VERIFIED that this parameter is honoured on GitLab.com).
7. Archive identity binding: the downloaded archive must prove it was built from the requested commit (`snapshot/identity.ts:63`). GitLab's wrapper directory name is NOT documented (G8). If it does not carry the commit SHA, the equivalent proof does not exist and the host MUST NOT be enabled until another verifiable binding is designed (for example, a recorded measurement of what the archive embeds). This is the single largest identity risk and is open decision O3.

### C3. Approved read paths and hosts

1. Exactly these reads, all GET, `credentials: "omit"`, `referrerPolicy: "no-referrer"`, no cookies, no tokens: project by path (id), commit by SHA, branches by anchored search, tags by search, archive by SHA. Nothing else; in particular no HTML scraping of repository content, no raw endpoint, no GraphQL.
2. Hosts: a fixed, build-time allowlist of exact hostnames. For GitLab.com the documented API and archive live on one host (section 3); that host is the whole network allowlist for the adapter unless measurement shows an archive redirect (NOT_VERIFIED). The final response URL must be re-checked against the allowlist after redirects (`githubApi.ts:88`, `fetcher.ts:101`).
3. Self-managed or any other host is out of scope (section 8).
4. A response body cap applies to every JSON read (header and streamed count, `githubApi.ts:113-117`, `:185`), and the archive keeps its compressed-size, extraction and file-count caps, which are host independent (`snapshot/` caps tests).

### C4. Rate limits and quota

1. 429, and any 403 or response carrying an exhausted-quota signal, is `rate-limited`, with the reset hint only as a number (never a URL), and the worker stops and does not retry via another route (D4).
2. Header names differ by host (GitHub `x-ratelimit-*` read at `githubApi.ts:44-46`; GitLab `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-ResetTime`, `Retry-After`, G9) and GitLab's Projects, Groups and Users APIs return none of the informational headers (G9). The adapter must therefore treat the headers as optional hints, never as the only signal, and must budget calls itself (`sw/callBudget.ts`): a cold resolution costs about four calls (id, branches, tags, commit) plus one archive.
3. Budget inputs are NOT_VERIFIED: the unauthenticated figures conflict or are not combined (G9: 60 per hour and 500 per minute; G8: 5 archive requests per minute on GitLab.com; G10: 100 per minute per IP as an instance limit). Until measured, the adapter assumes the smallest documented value (5 archives per minute, and 60 per hour for the shared unauthenticated budget) and the design must tolerate that.

### C5. DOM

1. The adapter exposes the same two answers `githubDom.ts` does, both fail-closed: THE code region of the displayed file (null unless exactly one; `githubDom.ts:47`) and the 1-based line number of a row (null on missing, malformed, disagreeing or nested; `githubDom.ts:31`). A null makes the caller report an unsupported DOM and do nothing.
2. No SHA, permalink or `href` read from the page selects a commit.
3. GitLab selectors, soft-navigation behaviour (GitLab's own navigation events), and whether the blob view is server-rendered or client-hydrated are NOT_VERIFIED: no GitLab page was fetched. The fixtures required by acceptance 1 do not exist (section 9).

### C6. Identity and storage isolation

1. Shard keys carry the host, so the same numeric project id and SHA on two hosts can never share a shard (`snapshot.ts:19-28` already includes `host`, but as one literal). Widening that type touches the identity path that ADR-0008 section 12.3 lists as untouched; it is open decision O2.
2. The project id is the host's numeric project id (G4) and is `> 0` and a safe integer (`snapshot/identity.ts:31`).
3. The index never persists raw source (`DATA-RETENTION.md`).

### C7. Messaging and egress

1. The worker answers only this extension's own content script, top frame, on the one page origin per host (`messages.ts:224-233`). The origin check becomes a per-host table, never a pattern.
2. The extension-page CSP `connect-src` lists exactly the adapter's hosts and nothing else (`extensionPagesCsp.ts:13`).

## 5. Fail-closed behaviours (each must be a test; each result is typed and carries no URL)

| Situation | Required result | GitHub baseline (SRC) |
|---|---|---|
| Host, scheme, port, userinfo not exactly the configured one | route null | `route.ts:34-41` |
| View is not the blob view | route null | `githubAdapter.regression.test.ts:19-41` |
| Ambiguous project/view delimiter, empty segment, `/`, `\`, control char, undecodable escape | route null | `route.ts:48-57` |
| Claimed SHA not 40 lowercase hex, or not a commit | `missing` or not a claim | `githubApi.ts:165-168`, `refResolver.ts:154` |
| Branch named like the SHA or `<sha>/...` | refuse (`ambiguous-ref`) | `refResolver.ts:146`, `snapshot.ts:54` |
| Tag could be the ref, or branch/tag collision | `ambiguous` | `refResolver.ts:142` |
| Branch or tag list not provably complete | `unavailable` | `refResolver.ts:129,138` |
| List entry the adapter did not ask for, or wrong shape | whole call `error` | `githubApi.ts:143` |
| Project id missing, non-integer, `<= 0` | `error` | `githubApi.ts:155` |
| Redirect to another project id or another host | `error` | `githubApi.ts:88-95` |
| 404 or 410 | `not-found` (an internal or private project answers like a missing one; no login is attempted) | `githubApi.ts:101` |
| 429, exhausted-quota 403, `Retry-After` | `rate-limited`, stop, no alternate route | `githubApi.ts:97-108` |
| Body over the cap, undecodable, not JSON | `error` | `githubApi.ts:113-124` |
| Adapter promise rejects | `unavailable` | `refResolver.ts:92-97` |
| Archive final URL off the allowlist, unexpected redirect | refuse | `fetcher.ts:101` |
| Archive does not prove the requested commit | refuse, never index | `snapshot/identity.ts:63` |
| Page DOM unknown, two regions, row number missing or disagreeing | no code view, do nothing | `githubDom.ts:31,47` |
| Page-displayed SHA differs from the resolved commit | refuse (hint can only refuse) | `githubAdapter.regression.test.ts:83-120` |
| Message not from our content script on the configured origin | no answer | `messages.ts:233` |
| Any host not in the build-time allowlist | never contacted | `fetcher.ts:19-33` |

## 6. Permissions delta and protected-gate implications

Today (SRC): content script and WAR `matches` exactly `["https://github.com/*"]` (`gates/manifest-lint.ts:36`, `:42`, `:66`, `:381`); `host_permissions` exactly `["https://codeload.github.com/*"]` (`:96`, `:357`); `optional_host_permissions` any value is an error (`:362`); CSP `connect-src https://codeload.github.com https://api.github.com` pinned by exact equality in the build (`gates/extensionPagesCsp.ts:13`); `permissions: ["offscreen"]` only (`wxt.config.ts:22`); founder decision 2026-12-03 (ADR-0002) allows exactly that and nothing broader.

Minimum additions for GitLab.com, derived from section 3 and NOT measured:

| Surface | GitHub today | GitLab.com addition (minimum, if one host is enough) | Why |
|---|---|---|---|
| Content script `matches` and WAR `matches` | `https://github.com/*` | `https://gitlab.com/*` | the blob page is on gitlab.com (G1) |
| `connect-src` | codeload + api | `https://gitlab.com` | API and archive share the documented prefix (G8); archive redirect host NOT_VERIFIED |
| `host_permissions` | `https://codeload.github.com/*` | none, or `https://gitlab.com/*` | GitHub's `api.github.com` read needed none in one observation (`githubApi.ts:5-9`); GitLab CORS is undocumented (G11), so whether a host permission is needed is NOT_VERIFIED. If CORS fails, a host permission is required for gitlab.com |
| `permissions` | `offscreen` | none | no new API |

Implications:

1. Every row above is a protected path: `apps/extension/src/gates/**` (manifest-lint, CSP). An implementation needs a proposal document under `docs/engineering/proposals/` and owner approval, not an edit by the implementing worker. This ADR does not edit any gate.
2. Acceptance criterion 2 says "requested only on that host". Today's lint forbids `optional_host_permissions` outright (`manifest-lint.ts:362`). Two designs exist: (a) a second build target or manifest entry that adds the host statically (all users of that build carry the permission), or (b) optional host permissions requested at runtime on first use on that host, which needs the lint rule changed and a Firefox treatment because Firefox host permissions are user-revocable (ADR-0008 section 12.6 and CIB-152 `hostAccess`). Choosing between them is a founder decision (O1) because it changes a permission the founder fixed on 2026-12-03.
3. A content script match on `https://gitlab.com/*` extends the page surface the extension runs on (GitHub's threat model T-series: page-visible fingerprints, sender checks). The content script and lazy chunk are size-gated; per-host selectors must not enlarge the always-loaded bootstrap beyond the existing budgets (budgets are gate values, not restated here).
4. The extension-page CSP is "not zero network" (`wxt.config.ts:27-29`); adding a host widens the egress allowlist by exactly one origin; any more is a regression against this ADR.
5. No `<all_urls>`, no wildcard subdomain match, no user-supplied host pattern.

## 7. Shared contract tests (obligations for the implementation tickets)

Goal: one host-parametrised conformance suite that both adapters pass; GitHub must pass it with no behaviour change, and a host cannot ship until it does. Listing, not code.

1. Route table: for each host a table of accepted and refused URLs. Refused set must include: wrong scheme, port, userinfo, lookalike host, uppercase SHA, 39 and 41 hex, percent-encoded slash and backslash, dot segments, `%00`-class controls, double delimiter, missing delimiter, non-blob views (raw, blame, tree, history, edit, MR), fragment and query handling (they never change the route).
2. Resolver table: complete and incomplete branch lists, tag collision, branch named like the SHA, `<sha>/` prefix branch, longest-branch rule, adapter rejection, rate-limited, not-found, `known` memo path (the same cases `refResolver.test.ts` already pins for GitHub, run per host).
3. API adapter: fake `fetch` per host: redirect to another id, redirect off-host, synthetic response with empty URL, body over cap by header and by stream, non-JSON, wrong-shape list entry, 404/410/429/403 variants, missing and malformed rate headers, call pinned to the numeric id.
4. Archive: allowlist after redirect, wrong or missing commit proof, oversized, malformed gzip (host-independent suites re-run with the host's identity function).
5. DOM drift (per host, with captured fixtures): renamed classes, two regions, missing line numbers, disagreeing numbers, nested rows, empty page.
6. Soft navigation: URL change sequence across views (the `githubAdapter.regression.test.ts:42-80` shape) per host.
7. Cross-host isolation: the same project id and SHA under two hosts yield different storage keys and a shard from one host never answers the other.
8. Messaging: sender origin per host; a page of host A cannot query for host B.
9. Static egress and manifest tests (protected gates): the built manifest and CSP contain exactly the allowlist of the enabled hosts, no more; a build for GitHub-only still has no GitLab string. These live in protected paths and follow the proposal route (section 6).
10. Wrong-commit gate: wrong snapshot count = 0 across all fixtures of all hosts, release-blocking, as for GitHub.
11. Fixture honesty: each fixture file is labelled CAPTURED (with date and method) or HAND-WRITTEN, as `tests/fixtures/github/README.md` does; hand-written fixtures never count as live evidence.

Real-browser and live-host verification are separate gates (CIB-54) and are NOT_RUN here.

## 8. Unsupported or out of scope (acceptance 3)

- Self-managed or any other GitLab instance: out of scope. The ticket names GitLab, and the instance set is open-ended; each host would need its own permission grant (no wildcard, section 6.5), and CORS and rate-limit policy there are instance-configurable (G10, G11). Not designed; any change is a founder decision (O4).
- Private and internal projects: unsupported, consistent with ADR-0021 option A. The adapter treats the anonymous 404 as `not-found` and shows the same unsupported state; it never prompts for sign-in, never reads cookies, never uses tokens, never automates login.
- Other views and features: raw, blame, tree, history, merge-request diffs, issues, snippets, the Web IDE, repository mirroring pages, and any file view of a ref that is a tag or an ambiguous ref.
- Archive subpaths (`path=`), LFS content, submodules, non-source files (the allowlist is host independent, `snapshot/allowlist.ts:10`).
- Bitbucket: no evidence was gathered. The ticket says "only if evidence supports it" and none exists here; nothing is claimed, and no Bitbucket ADR content is written.
- Touch and mobile browser behaviour on GitLab: not designed (ADR-0019 is host independent in principle; not checked).
- Merge-request navigation on GitLab: a separate design after ADR-0023; not covered.

## 9. Effort and expected value (acceptance 4): NOT_VERIFIED

No effort was measured and no user value was measured. What exists is a structural count from section 2 and section 6, offered as an input, not a measurement:

- Code areas that would change for a first non-GitHub host: route type (owner/repo to a project path), the `GithubApi` interface name and semantics, `SnapshotKey.host` and `SnapshotIdentity.host` types, the fetcher allowlist, per-host DOM module and fixtures, messaging origin table, manifest and CSP (protected), the conformance suite (section 7).
- Largest unknowns: the archive proof of commit (O3), CORS and host permission need (G11), the unauthenticated quota (G9, G10), and GitLab DOM (no fixtures).
- Expected value: no usage data, no GitLab user count, and no estimate of the share of target users on GitLab were collected. Asserting value would be invention.

Acceptance 1 fixtures: DEFERRED. The GitHub precedent captured one server-rendered page by one logged-out GET (`tests/fixtures/github/README.md`, `blob-live-ssr.html`); the hydrated DOM needed a real browser. A GitLab capture follows the same rule: public pages only, no automated login, rate-limit and denial signals stop the run (D4). It is not done here because no browser or network capture was in scope.

## 10. Acceptance status of CIB-52 at this PR

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1a | Fail-closed adapter contract shared with the GitHub adapter | PASS for the written contract (sections 4, 5, 7), docs only; NOT_VERIFIED as implementable until O3 and the NOT_VERIFIED facts are resolved | this ADR |
| 1b | Per-host fixtures | DEFERRED (section 9); NOT_RUN | none exist |
| 2 | Minimum host permissions per host, requested only on that host | PROPOSED minimum in section 6; requested-only-on-that-host design is open decision O1; NOT_VERIFIED against any build | this ADR |
| 3 | Unsupported features documented; no automated login | PASS (section 8; D4 restated) | this ADR |
| 4 | Decision recorded with measured effort and expected user value | NOT_VERIFIED for the measurements (section 9); the decision itself is not made (section 11) | this ADR |
| - | Independent review | PASS as a PROPOSED record at `eee47149`, blocking=0 (AI-advisory, not human, not Codex qa-handoff); amendments since are doc-only. Record: `docs/discovery/security-review-CIB-52-gitlab-adapter.md` | that file |

CIB-52 is not closeable on this ADR alone.

## 11. Open decisions for the founder (none is decided or assumed by this ADR)

- O1 (Level 2: permission). How a second host's permission is granted: static in a dedicated build, or optional host permission requested at runtime on that host only. The latter needs the lint rule at `manifest-lint.ts:362` changed and a Firefox revocation story. Both change what the founder fixed on 2026-12-03. Recommendation: not made here; choose when a second host is approved.
- O2 (Level 2: identity type). Widen `SnapshotKey.host` and `SnapshotIdentity.host` from the literal `"github.com"` to a closed host enum, touching `snapshot.ts`, `snapshot/identity.ts`, and every consumer. These files are on ADR-0008 section 12.3's untouched list. Alternative: a distinct key namespace per host. Not decided.
- O3 (Level 2 if it changes the wrong-commit guarantee): the archive proof of commit for GitLab (C2.7). Needs a measurement of what a GitLab archive actually embeds (wrapper name, any commit marker) from one real, rate-limit-respecting download of a public repository. If no verifiable binding exists, the host stays unsupported or needs a different acquisition path (for example the files API, which has its own quota, G9). Not decided.
- O4: self-managed GitLab instances: supported or not, and by what permission model. Default in this ADR: not supported.
- O5: whether to build a second host at all, and when, given section 9 (no value evidence). This ADR does not recommend building.
- O6: Bitbucket: whether to spend evidence-gathering effort. Default: not before GitLab is decided.
- O7: whether to capture GitLab fixtures now (a public-page, one-GET capture, same method as GitHub's SSR fixture) or at implementation start.

## 12. NOT_VERIFIED register

1. Every GitLab behaviour: no request was sent to GitLab by this work (only documentation was read).
2. Blob URL shapes beyond the one example in G1, including nested groups, the segment grammar and the maximum depth.
3. CORS and host-permission need for gitlab.com from an extension service worker (G11 is unofficial).
4. Archive wrapper directory name, any commit marker inside the archive, archive redirect host, `include_lfs_blobs=false` behaviour (G8).
5. Which unauthenticated limits apply on gitlab.com and how they combine (G8, G9, G10); header presence on each call used (G9).
6. Branch and tag pagination completeness signals on gitlab.com, and `per_page` limits for those endpoints (G3, G6, G7).
7. Anonymous access to `GET /projects/:id/repository/commits/:sha` (G5 silent); expected, not documented.
8. Moved/renamed project redirect behaviour for `GET /projects/:id` and `/repository/*` in practice (G2 documents GET and HEAD redirects only).
9. SHA-256 repositories on GitLab (C1.6).
10. GitLab DOM structure, hydration, soft-navigation events.
11. `docs.gitlab.com/api/projects/` was read only to character 100000 of about 226600; no note on renamed or redirected projects was found in that part.
12. Pages cited as search-result summaries only (G11 sources) were not fetched directly.
13. Exact-head review and CI evidence for the base SHA `607fea0f` is by the sync PR record, not re-verified here.
14. CORS of the archive download itself (`/repository/archive`, and any redirect target) is entirely unknown; G11 concerns the API only and is unofficial. A blocked archive CORS response would force a host permission for the archive host.
15. Chrome Web Store policy for a broader host set: adding a content-script match or host permission (O1) may trigger extra review plus privacy and single-purpose justification (WEB-RECALLED, not fetched). The cost is not measured; O1 must price it before a static addition.

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Archive cannot prove commit | unknown | high (wrong commit is release-blocking) | O3; host stays disabled |
| Documented 5 archives per minute makes the first index slow or fail under shared IPs | medium (documented number) | medium | budget in C4; typed `rate-limited`; no retry via another route |
| Host-bearing strings drift across files | medium | high | one allowlist source and the conformance suite (section 7.9) |
| DOM drift on GitLab | high over time | medium | fail-closed C5 and captured fixtures plus a live canary |
| Contract written for GitLab fits Bitbucket or others poorly | medium | low | contract is host-parametrised; Bitbucket not claimed |
| Permission widening perceived as scope creep | medium | high | O1, minimum per host, no wildcard |

## 14. Status and review

GitHub path guarantee: changing `BlobRoute` and `route.ts` from owner/repo to a project path touches the size-gated content bootstrap that the GitHub path shares. Any implementation must keep the GitHub path byte-identical in behaviour (same accepted and refused URLs, same keys, same results); the shared conformance suite (section 7) must pass for GitHub unchanged, and a GitHub-only build contains no GitLab string (section 7.9). This is the Golden User Journey constraint for this ADR.

Independent review: PASS as PROPOSED record at `eee47149` (AI-advisory); amendments since are doc-only.

PROPOSED. Docs only: this PR adds this file and no code, no fixture, no gate and no manifest change. The independent review reads the SRC lines in section 2 and the WEB facts in section 3 against the pages cited. Ticket CIB-52 is not closed by this PR; its status is section 10.
