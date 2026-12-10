# Security review record: private repository access, ADR-0021 (CIB-43)

Status: ADR-0021 stays **PROPOSED** (this file does not change it; acceptance is a separate owner decision). Independent review of ADR-0021: **PASS on record for Option A as the recorded position, transcribed here**; for Options B, C and D the review records blocking findings (section 4). Review of any implementation: **NOT_VERIFIED** (none exists).
Written 2026-12-10 by an agent acting as scribe. It did not perform the review and gives no verdict of its own. The review text lives in the coordinator's session, not in the repository, so this file is its durable copy. Anchors were re-read with `git show` at `origin/mvp-1.1` `edd31d2cb11e9fa6d0f4f7486eae0342e7c93856`.

## 1. What was reviewed, and by whom

| Item | Value |
|---|---|
| Document | `docs/discovery/adr/0021-private-repository-access.md` (status PROPOSED) |
| Reviewed commit | `edd31d2cb11e9fa6d0f4f7486eae0342e7c93856` (`origin/mvp-1.1`) |
| Reviewer | independent read-only reviewer agent `ada77879c90302b20` |
| Reviewer identity | An AI agent, not a human, and not the `qa-handoff` Codex run (that run cannot execute in this sandbox). Review identity is therefore **AI-advisory**. |
| Record line | `REVIEW adr=0021 sha=edd31d2cb11e9fa6d0f4f7486eae0342e7c93856 verdict=PASS blocking=0` (verdict PASS applies to Option A as the recorded position; blocking for B and C: at least 2, P11 and offscreen isolation) |
| Drift | The ADR header says `Base 73f6a9cd`; that is stale. The tip is `edd31d2c`. The reviewer found the ADR's anchors still hold at the tip. |

## 2. Findings recorded by the reviewer

### 2.1 Option A (no private-repository support in 1.x, status quo)

- Exposed only to rows P16 and P17 of the ADR threat table.
- The missing item is the in-product "missing" label for a private repository. That is a follow-up code ticket. It is **NOT_VERIFIED** that no private-specific message exists today.
- Option A changes no permission (`permissions: ["offscreen"]`), no host permission (codeload only), no CSP and no published privacy text, so it is a Level 0/1 outcome.

### 2.2 Rows not exercised by Option A

- Rows P1, P4, P5, P9, P21, P22; P2, P3, P6, P8, P12, P23; P7, P18, P19, P20; P10, P13, P14 are not exercised by A.
- They are non-blocking for A.
- They are blocking for B, C and D until findings F1 to F5 are closed and verified.

### 2.3 P11 (Authorization header on redirect): hard blocker for B and C

- `fetcher.ts:6-7` documents the known limit and `fetcher.ts:91-93` / `githubApi.ts:76-77` use `redirect: "follow"`.
- Every host check runs after the request has been sent, so a token-bearing request would already have left for a redirected host.

### 2.4 Option D

- Rejected: founder rule D4 (full-session authority), `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md:34`.

### 2.5 Service-worker and offscreen exposure gap (blocking for B1 and B2; not exposed under A)

- IndexedDB is origin-scoped, so the offscreen document and its workers (same extension origin, parsing hostile content) can open any database by name. Source comments: `entrypoints/options/main.ts` ("same extension origin as the service worker"), `options/view.ts` ("IndexedDB is shared with the service worker"), `store/budgetSetting.ts`.
- `scripts/offscreenAstLint.ts` does not ban `indexedDB` (its forbidden list has `BroadcastChannel` at about line 131).
- There is no `TRUSTED_CONTEXTS`, `setAccessLevel` or real `chrome.storage` use in the code. Only ADR-0021 and `threat-model-draft.md:11` propose them. The only `chrome.storage` hits in `apps/` are test strings in `securityNoCredentials.test.ts`, `securityContentWorld.test.ts` and `gates/chunk-gate.test.ts`.
- So the B1 "SW-owned credential" isolation claim is **false at the isolation level**, and B2 is not clean isolation.
- Required of the ADR: a new row "credential reachable from offscreen/worker contexts", a requirement that a token never cross into offscreen contexts, and an `indexedDB` ban in the offscreen lint.

## 3. Anchors verified at `edd31d2c` (read with `git show`)

| Anchor | Content read |
|---|---|
| `apps/extension/src/fetcher.ts:6-7`, `91-93` | known-limit comment on `redirect: "follow"`; `credentials: "omit"`, `redirect: "follow"`, `referrerPolicy: "no-referrer"` |
| `apps/extension/src/githubApi.ts:76-77`, `79`, `103`, `69-70` | `credentials: "omit"`, `redirect: "follow"`; `cache: "no-store"` when `fresh`; `fail("not-found")`; comment on `cache-control: public, max-age=60` |
| `apps/extension/wxt.config.ts:22-23` | `permissions: ["offscreen"]`, `host_permissions: ["https://codeload.github.com/*"]` |
| `apps/extension/src/gates/manifest-lint.ts:95-96`, `423`, `427` | allowed permission lists; `CHUNK_URL_ALLOWLIST` empty; secret and `Authorization` deny pattern |
| `apps/extension/src/gates/extensionPagesCsp.ts:13` | `connect-src https://codeload.github.com https://api.github.com` |
| `apps/extension/src/refResolver.ts:74` | `not-found` mapped to reason `missing` |
| `apps/extension/src/messages.ts:228-233` | `validateSender` |
| `apps/extension/src/store/shardStore.ts:24` | `DEFAULT_DB_NAME = "codebax-shards"` |
| `apps/extension/src/sw/callBudget.ts:46-47` | 24 calls per window, 55 per hour |
| `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md:34` | D4 conditions, automated login prohibited |
| `docs/discovery/adr/0016-missing-external-tsconfig-settings.md:78` | "No new permission is added." |
| `docs/discovery/threat-model-draft.md:11`, `15`, `20` | T4 token storage proposal; T8 cache cross-contamination; open GitHub token model |
| `docs/discovery/RESULTS.md:187` | MVP 1.0 scope, private repos to 1.1 with fine-grained PAT |
| `apps/website/site-content/docs/user-guide/index-storage.md:26` | Refresh and Clear buttons text (path differs from the short name `index-storage.md` used in the review request) |

Path notes found while verifying: the published privacy text is `apps/website/site-content/docs/security-and-privacy.md:71` ("It does not work with private repositories and never asks for a GitHub token"); `docs/engineering/security-and-privacy.md` does not exist.

## 4. Criterion status for the review item of CIB-43

| Criterion | Status | Basis |
|---|---|---|
| Independent review of ADR-0021 at `edd31d2c`, Option A | **PASS on record (AI-advisory)**, blocking=0 | reviewer `ada77879c90302b20`, section 1 |
| Same review for Options B and C | **Blocking on record**, at least 2 findings | P11 redirect, offscreen/worker credential reachability |
| Option D | **Rejected on record** | founder rule D4 |
| Independent human or Codex review | **NOT_RUN** | the `qa-handoff` Codex run cannot run in this sandbox |
| ADR-0021 acceptance | **Not done** | status stays PROPOSED; owner decision |

## 5. NOT_VERIFIED, by the reviewer

- F1 to F5 (the ADR's follow-up findings): not verified closed.
- GitHub scope and fine-grained PAT web claims: not re-fetched.
- Real-browser and live-GitHub behaviour: not exercised.
- A3 real network capture: **NOT_RUN**; it matters only for B and C.
- The in-product "missing" label for a private repository, and user demand: not verified.
