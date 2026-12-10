# Security review record: GitLab host adapter, ADR-0024 (CIB-52)

Status: ADR-0024 stays **PROPOSED** (this file does not change it; acceptance is a separate owner decision). Independent review of ADR-0024: **PASS as a PROPOSED design record, blocking=0**. Review of any implementation: **NOT_VERIFIED** (none exists).
Written 2026-12-10 by an agent acting as scribe. It did not perform the review and gives no verdict of its own. The review text lives in the coordinator's session, not in the repository, so this file is its durable copy.

## 1. What was reviewed, and by whom

| Item | Value |
|---|---|
| Document | `docs/discovery/adr/0024-gitlab-host-adapter.md` (status PROPOSED) |
| Reviewed commit | `eee4714994d94f2fbf967ac97a2c05a6967446c8` (`origin/mvp-3.0`) |
| Reviewer | independent read-only reviewer agent |
| Reviewer identity | An AI agent, not a human, and not the `qa-handoff` Codex run. Review identity is therefore **AI-advisory**. |
| Record line | `REVIEW adr=0024 sha=eee4714994d94f2fbf967ac97a2c05a6967446c8 verdict=PASS blocking=0` |

Drift found (all fixed in a separate doc-only commit; the ADR stays PROPOSED):

- (a) ADR-0008 was cited as "section 12.3" at line 391, but line 391 is a table separator inside 12.2; section 12.3 starts at line 410.
- (b) `entrypoints/content.ts:14` is `apps/extension/entrypoints/content.ts`, not under `src/`.
- (c) The ADR base `607fea0f` is stale against tip `eee47149`. Only `analyzerHost.ts` and `offscreenHandler.ts` changed, outside everything the ADR cites.

## 2. Findings per open decision

All of O1 to O7 are open decisions the ADR explicitly does not make. None is a design defect.

| Id | Decision | Finding | Blocking |
|---|---|---|---|
| O1 | Permission model | Level 2. A gitlab.com content-script match and web-accessible-resource match are needed; host permission is none or `https://gitlab.com/*`. Either changes the founder's 2026-12-03 permission set. A static addition affects all users; an optional runtime grant needs the `manifest-lint.ts:362` rule changed. Gap: the ADR has no Chrome Web Store policy row (broader host access triggers extra review and a privacy and single-purpose justification, WEB-RECALLED). | No |
| O2 | Widen the `host` literal | Level 2. `snapshot.ts:20`, `snapshot.ts:75`, `identity.ts:12` and `identity.ts:41` pin host to `'github.com'`; these are on ADR-0008's untouched list. | No |
| O3 | Archive proof of commit | Non-blocking for PROPOSED. A real gate, correctly disabled until measured. WEB-RECALLED: the GitLab archive wrapper directory is `<project>-<ref>-<sha>`, so a SHA-suffix proof may be feasible only if measured. Without a binding the host stays off and wrong snapshot = 0 is preserved. Level 2 if it changes the wrong-commit guarantee. | No |
| O4 | Self-managed instances | Level 2. Arbitrary origins need optional host permissions or a runtime grant, which conflicts with D4 and the ban on wildcard or user-supplied hosts. Default unsupported is sound. | No |
| O5 | Build a second host | Level 2. No value evidence; the ADR does not recommend building. | No |
| O6 | Bitbucket | Correctly deferred. | No |
| O7 | Capture fixtures | Level 1. | No |

## 3. Specific checks

| Check | Result |
|---|---|
| Archive endpoint anonymous for public repos (G8), documented 5 per minute on GitLab.com | The ADR plans for it (C4, risk table). The G8/G10 discrepancy (5 vs 100 per minute) is flagged in the ADR. |
| API v4 CORS | Unverified from official sources (G11 is a forum post). WEB-RECALLED: `Access-Control-Allow-Origin: *` would work without host permission for a credential-free fetch. CORS on the archive download itself is entirely unknown and is added to the NOT_VERIFIED register (item 14). |
| Archive redirect host | NOT_VERIFIED. A redirect to another host would widen `connect-src` and `host_permissions`. |
| Commit identification | Branches with slashes are handled by `refAndPath`; subgroup paths by C1.4 (variable-depth path; the `-` marker is evidenced by one example only; whether `-` can be a group name is NOT_VERIFIED). Legacy URLs without `/-/` are refused (fail-closed). Merge-request views return null. Redirects are covered by C2.5 and the pinned numeric project id. |
| D4, no telemetry, no credentials | Consistent: C3 credentials `omit`, section 8 no private projects, ADR-0021 option A. |
| DOM drift | C5 and test 7.5 fail closed. No fixtures (DEFERRED). |
| Golden User Journey | The ADR never names it, but requires GitHub to pass the shared conformance suite unchanged (section 7) and a GitHub-only build with no GitLab string (7.9). Gap: changing `BlobRoute` and `route.ts` to a project path touches the size-gated content bootstrap the GitHub path shares. Recommendation: state that the GitHub path stays byte-identical in behaviour (added in the amendment). |

## 4. Level split

| Level | Items |
|---|---|
| Level 2 (founder) | O1, O2, O4, O5; O3 if it changes the wrong-commit guarantee |
| Level 1 | contract sections 4, 5 and 7; O7; the doc fixes; adding the Chrome Web Store and Golden User Journey statements |
| Level 0 | anchor and base SHA fixes |

## 5. Verification status

NOT_VERIFIED: all GitLab behaviour (no live request was made), archive CORS, the WEB-RECALLED items (wrapper naming, Chrome Web Store thresholds, `Access-Control-Allow-Origin`), G1 to G11 not re-fetched.
NOT_RUN: no tests were run.

## 6. Anchors read at `eee47149`

Verified in `route.ts`, `githubApi.ts`, `refResolver.ts`, `snapshot.ts`, `snapshot/identity.ts`, `fetcher.ts`, `manifest-lint.ts`, `extensionPagesCsp.ts`, `wxt.config.ts`, `messages.ts`, `githubDom.ts`, `snapshot/allowlist.ts` and `FOUNDER-DECISIONS-2026-12-04.md:34`. Exceptions are the drift items in section 1.
