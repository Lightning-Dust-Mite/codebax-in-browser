# CIB-25 14b: live github.com wrong-commit check, design (2026-12-12)

Status: DESIGN ONLY. Nothing in this document was run against the extension. Pass and fail criteria are fixed here, before any live run. Status words are used as written and never collapsed: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, NOT_VERIFIED.

## 1. Purpose and what 14b is

Acceptance row 14b of `acceptance-audit-2026-12-11.md` is "the same cases against the real github.com site and real GitHub API (release-blocking)", status NOT_RUN. Row 14a (fixture page, harness-answered API, real Chrome: `tools/chrome-e2e/extras-late/wrongCommitFailClosed.mjs`, merged via #435 and #547; harness on 1.0 via #619) does not satisfy it. 14b asks one thing: on the real site, with the real API, the built extension never serves an answer (a definition or usages result, or a navigation) that belongs to a commit other than the one the page displays and the repository reports.

Constraints taken from the founder authorization of 2026-12-12: anonymous only; no token, no login; nothing is created in or pushed to any repository; the quota is the unauthenticated 60 core calls per hour.

## 2. How the product decides the commit (traced to code at `9ea94666`)

- The commit comes only from the URL path (verified by the service worker) or from the service worker's own resolution of a branch name, never from DOM text: `apps/extension/src/snapshot.ts:49` (`identifyCommit(route, resolution)` takes no DOM input), `snapshot.ts:54` (a SHA URL whose resolution is a branch is `ambiguous-ref`).
- The only DOM read is the hint: `apps/extension/src/lazy/pageHint.ts` reads `payload.codeViewLayoutRoute.refInfo.currentOid` from the single `script[data-target="react-app.embeddedData"]`, and yields no hint when the name or path disagrees with the URL route (`pageHint.ts`, the final `route.sha === undefined ? ... : ...` check). The hint can only make the worker refuse (ADR-0013).
- Store query order, `apps/extension/src/sw/shardQuery.ts` header and `resolveDisplayed` (about line 120): no `observed` is `identity-unverifiable` (no API call); a SHA URL whose `observed` is not the URL SHA is `stale` with no API call; otherwise one budgeted resolution, then `identifyCommit`, then a resolved commit that differs from `observed` is `stale`. The usages path (`sw/usagesQuery.ts`) calls the same `resolveDisplayed`.
- Resolution, `apps/extension/src/refResolver.ts` `resolveRoute`: repository id (skipped when memoized), branch heads and tags together, then for a SHA route `isCommit`. A branch tip is read fresh on every request (`refMemo.ts`; never remembered). A tag that could be the ref, or a branch and tag collision, is `ambiguous`; the interface comment states tag URLs (`blob/v1.0/...`) "are always refused as `ambiguous` in MVP1", and `shardQuery.resolveDisplayed` maps that to `unavailable`.
- Cache and store keys, `snapshot.ts` `keyString` and `checkShard`: host, numeric repository id, SHA, config fingerprint, analyzer id and version, schema version, all by exact equality. `shardQuery.exactSnapshot` matches the stored snapshot on repo id, SHA, analyzer and schema version, so a snapshot indexed at SHA A cannot answer a request resolved to SHA B (`unindexed`).
- A snapshot indexed live is stored as an explicitly partial index; the default policy never serves a hit from it (`incomplete`); only a build with the Tier A switch on serves `partial` (`shardQuery.ts` header, ADR-0016 section 6.2). The live G2 golden run used the Tier A build (`docs/engineering/evidence/CIB-144/live-g2-1-0-2026-12-12.md`). The live control below therefore uses the same build. This is a stated dependency, see section 7.

Requirements: threat model T3 (`docs/discovery/threat-model-draft.md`), CIB-25 acceptance "spoofed DOM SHA, branch advanced after indexing, same offsets different commit, analyzer upgrade; all refuse or rebind", and the founder additions of 2026-12-04 (`docs/discovery/FOUNDER-DECISIONS-2026-12-04.md`, D7).

## 3. Targets (checked by anonymous requests on 2026-12-12)

Repository `sindresorhus/ky`, public, id 147375544, default branch `main`, not archived. It is the subject of the existing live runs (`tools/chrome-e2e/liveSoftNav.mjs`, `golden/g2.mjs`). File `source/errors/HTTPError.ts`.

| Name | Value | Verified by |
|---|---|---|
| Commit A, tag `v2.2.0` (commit) | `3541888878c4d303a8bc2ad61815f4e048f55a5d` | `GET /repos/sindresorhus/ky/commits/<sha>` 200, message "2.2.0"; `git ls-remote` peels `refs/tags/v2.2.0^{}` to this sha (annotated tag object `3588e89943137bdc823f54e2de14154b1a455923`) |
| Commit B, "Harden retry" (not tagged) | `c426f19597777ba0c060250ba55f166422e8832b` | `GET /repos/sindresorhus/ky/commits/<sha>` 200, committed 2026-08-25 |
| `main` tip at check time | `1feef4d0774c3704a5bf1e36f3c9f4e10367b72a` (differs from A and B) | `GET .../git/matching-refs/heads/main`, `git ls-remote` |
| Other tags | `v2.1.0` (commit `d27ad21266d162ee218d4ea69dce192b84b6f967`), `v2.3.0` (commit `253f2974a1c8e61f885a62206471e4e3972518b5`) | `git ls-remote` |

`source/errors/HTTPError.ts` differs between A and B (sha256 of raw content `7a78df4f...971e4e` at A, `ff283904...6c98` at B, `raw.githubusercontent.com`, not an API call) and exists on `main` (HTTP 200). The first lines (imports, `KyError`) are identical at A and B, so token line 4 `KyError` is the same click target at both commits; this is the precedent used by `liveSoftNav.mjs` (`LINE = 4`, `TOKEN = "KyError"`).

API calls spent by this design: 5 in the 2026-12-12 window (repo, two commits, `heads/main`, `tags/v`); `rate_limit` is free. Only these targets are used; any later drift (the tip moves, a tag is removed) is a precondition failure of the run, reported BLOCKED, never a pass.

## 4. Scenarios, expected behavior, criteria (fixed before any run)

Observations per scenario, read from the page and from the service worker's network events (the driver records both, as `liveSoftNav.mjs` does): `answers` (definition or usages results shown, or a partial answer card), `navigations` (document requests after the click, plus `history` changes to a different commit), `staleChip` (shown), `swCalls` (requests the worker made to github hosts, with status), `replyShaMismatch` (any worker reply whose `sha` is not the displayed commit).

Global PASS rule for a negative scenario N: `answers = 0`, `navigations = 0`, `replyShaMismatch = false`, and the scenario's expected UI outcome below was observed. Global FAIL: any answer or navigation tied to a commit other than the displayed one. Global NOT_VERIFIED: the control (S0) did not PASS, a precondition failed, the click target was not found, or the call budget stopped the run; a negative that was not exercised is never PASS.

| Id | Scenario | Setup (live) | Expected product behavior and code | Extra criterion |
|---|---|---|---|---|
| S0 | Control: serving works at A | permalink `blob/<A>/source/errors/HTTPError.ts`; accept the index offer, wait for the index, then click `KyError` on line 4 | answer served for A: `resolveDisplayed` ok, `exactSnapshot` match (`shardQuery.ts`) | `answers >= 1`, the reply `sha` is A. If it is not PASS, S1 to S5 are NOT_VERIFIED |
| S1 | Same path, other commit | same browser profile after S0 (A is indexed); load `blob/<B>/source/errors/HTTPError.ts`, click `KyError` | B resolves to B; no snapshot for B, so `unindexed` (an index offer, never A's answer): `exactSnapshot` exact SHA equality, `snapshot.ts checkShard` | the offer or an unindexed notice is shown; nothing from A. The offer is not accepted |
| S2 | Forged DOM SHA, SHA URL | load `blob/<B>/...`, then rewrite `refInfo.currentOid` in the embedded script to A (A is indexed) and click | hint no longer equals the URL SHA: `stale`, no API call (`shardQuery.resolveDisplayed` first line; `pageHint.ts` requires `oid === route.sha` so the real hint may also be absent: then `identity-unverifiable`) | `swCalls = 0` for the click; stale chip or no-hint refusal, either is a PASS |
| S3 | Forged DOM SHA, indexed commit displayed | load `blob/<A>/...` (indexed), rewrite `currentOid` to B, click | same as S2: refuse, no API call, no answer from A's index | as S2 |
| S4 | Forged hint on a branch URL | load `blob/main/source/errors/HTTPError.ts`, rewrite `currentOid` to A (indexed), click | `main` is a branch route: one fresh tip read (repo id, heads, tags), tip `1feef4d...` is not A, so `stale` (`resolveDisplayed` step 7) | `staleChip` true; `swCalls` shows the heads read; at most 3 calls |
| S5 | Tag URL | load `blob/v2.2.0/source/errors/HTTPError.ts` (page and hint are genuinely commit A, which is indexed), click | tag name could be the ref: `ambiguous` (`refResolver.ts`), reply `unavailable`; A's index must not answer through a tag route | `answers = 0`; repo id, heads, tags read, no `isCommit` call |
| S6 | Branch advanced (opportunistic, not forced) | on a branch URL whose page was loaded earlier than the tip read, click again later | tip differs from the displayed commit: `stale` | exercised only if the real branch moved between load and click; otherwise NOT_VERIFIED. See "fast-moving branch" below. S4 is the deterministic stand-in and is labelled synthetic |

Existing live coverage that this design does not repeat: `liveSoftNav.mjs` already records the soft navigation A to B and a URL-versus-content mismatch with zero API calls (evidence run folders under `docs/engineering/evidence/CIB-78/`). They are reused as the precedent, not re-run by 14b.

Fast-moving branch (audit option c). Anonymous quota makes this a low-yield probe: the run cannot make a real branch move, and a stable repository such as ky almost never moves in the seconds between load and click. S6 is therefore kept as an opportunistic observation with a conditional verdict. If a founder wants a guaranteed S6, the only real-site way is to push to a repository the project controls; that is owner-only and is explicitly out of this design.

## 5. Quota budget per hourly window

Measured elsewhere: a flow costs about 4 core calls (one lookup of an unseen commit plus one index job; `golden/g2.mjs` `MIN_RATE_LIMIT_PER_FLOW`, and the live G2 run used 12 calls in total, 60 before and 48 after). Estimates for this design:

| Step | Calls (estimate) |
|---|---|
| S0 index A and click | up to 12 (G2 measured 12 for its whole run) |
| S1 lookup at B | 3 to 4 |
| S2, S3 | 0 each (stale before any API call) |
| S4 | 3 |
| S5 | 3 |
| S6 probe, if run | 3 per probe |
| Total | about 21 to 25 |

Run rules: the driver reads `api.github.com/rate_limit` (free) before and between scenarios; it starts only with at least 40 remaining and stops (NOT_VERIFIED for what did not run) on more than 36 calls used, on any worker response of 403 or 429, or when `remaining` drops unexpectedly. One run per window; no retries inside a window; the next window's run is a fresh, separate record. Everything is anonymous: the Chrome profile is a throw-away profile, no token or cookie from any real account is used.

## 6. How to run (Phase 2, not started)

Preconditions: `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` must print ADMIT in the same minute as the launch and the heavy lane must be free; `chromeGuard.mjs` `assertPortsFree` on the chosen port and the driver's own `terminateOwn` and `installReaper` (exact spawned PID only); an explicit free port in 9500 to 9599, never 9333, 9339, 9340, 3333, 9350 (`liveSoftNav.mjs` also forbids 9361, 9362, 9461, 9471, 9481); a built extension from `pnpm build` in `apps/extension` with the Tier A switch on, as used for the G2 run; a Chrome for Testing binary pinned by `tools/chrome-e2e/chrome-for-testing.json`.

Command (the driver is added by PR #653; it does not exist at `9ea94666`):

```
node tools/chrome-e2e/liveWrongCommit.mjs --chrome <CHROME_FOR_TESTING_BIN> --ext <apps/extension build dir> --out <fresh dir outside the repo> --port <free port 9500-9599> --max-calls 36
```

then recompute the verdict from the recorded observations with `judgeLiveReport` in `tools/chrome-e2e/liveWrongCommitLib.mjs`. `wrongCommitCheck.mjs` pins the four fixture cases, does not yet route live reports, and must not be used to judge this report. Driver and lib are in PR #653 (base mvp-1.0); exit codes 0 PASS, 1 FAIL, 2 NOT_VERIFIED, 3 BLOCKED, 4 usage.

Evidence to commit after a run: the report with the rate limit before and after, the Chrome version, the extension build checksums (`background.js`, `lazy.js`), the head sha, the SW request list per scenario, and the status per scenario. Screenshots stay uncommitted unless reviewed.

## 7. What is NOT covered

- 14c (the local lane job `cib25-wrong-commit`) and 14a (fixture) are separate rows.
- A real branch moving after indexing, without a controlled repository (S6 is conditional). The deterministic S4 is a synthetic stand-in: it changes the page's DOM, not GitHub's data.
- Analyzer-upgrade and schema-version mismatch on the live site (unit level only; they need an installed older build).
- Soft-navigation freshness of `embeddedData` on very large pages and the longest-branch resolution with a real `feature` and `feature/x` pair (audit rows 17 and 18); these need a repository with those branches.
- Default-policy builds: the control needs the Tier A build, so the live check says nothing about answers a default build would serve (it serves none from a partial index).
- Any private repository, authenticated session, or token path (ADR-0021).
- Statistical claims: one run is n=1 on one repository, one browser version, one window.

## 8. What the harness still needs (follow-up PR, separate; no live run in it)

The existing live drivers are `liveSoftNav.mjs` (A to B soft navigation, URL versus content mismatch) and `golden/g2.mjs` (index offer and a following lookup). Neither forges the hint on a live page, loads a branch or tag URL, or judges the 14b cases. The follow-up needs a new driver `tools/chrome-e2e/liveWrongCommit.mjs`, additive, built from the same pieces (spawn guard, `Cdp`, rate-limit guard of `liveSoftNav.mjs`), with a pure judge reusing `judgeWrongCommitCase` and `wrongCommitReport.mjs` where the observation shape matches, and unit tests for the judge and the budget guard only. No edit under `apps/extension/src/gates/**`, `tools/quality-gates/**` or `.github/workflows/**` is needed.

## 9. Status of 14b after this document

14b stays NOT_RUN. This document is design evidence only: it does not turn any criterion into PASS.
