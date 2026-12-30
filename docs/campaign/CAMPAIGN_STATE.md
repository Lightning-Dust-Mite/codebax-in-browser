# RefWing OSS campaign state (HVDL-39), reconciled 2026-12-28 against live Jira

Scope: the OSS extension (Lightning-Dust-Mite/codebax-in-browser), version lines MVP 1.0, 1.1, 2.0, 2.1, 3.0, and the OSS side of the Local Dashboard (CIB-221). Nothing here is a release claim: Release GO stays on hold; no publication, no spend, no credentials, no new access. Labels: `LOCAL/PASS`, `MOCK`, `REAL`, `NOT_RUN`, `NOT_VERIFIED`. Hosted CI stays required (public repo).

Executors: this session (RefWing OSS, this machine) and the Cloud session (HVDL-43, the Cloud checkout). No other executor; no work migrates between hosts.

## Live backlog (Jira, read 2026-12-28; all To Do)

| Ticket | Version | Owner | Order | Needs |
|---|---|---|---|---|
| CIB-226 Options: account-free local overview + per-repo inventory | MVP 1.0 | OSS | 1 | UI-only; REAL proof of "clear A leaves B across restart" |
| CIB-227 Options: indexing progress, cancel, retry, safe rebuild | MVP 1.0 | OSS | 2 | ADR-0011 amendment first (Options to worker channel) |
| CIB-229 Installed-browser proof: works without Cloud, stays lightweight | MVP 1.0 | OSS | 3 | REAL run, before/after against the commit before CIB-226 |
| CIB-230 Bounded cache diagnostics, limits, analyzer settings | MVP 1.1 | OSS | 4 | builds on the CIB-227 channel |
| CIB-243 refwing.com website deploy | MVP 1.1 | OSS, PREPARE ONLY | later | publication needs a specific Founder decision |
| CIB-224, CIB-225 deployment contract, shared UX contract | Cloud 0.0 | shared, Cloud drives | by contract | interface note below |
| CIB-228 browser sign-in handoff | Cloud 1.0 | extension side OSS, backend/identity Cloud | after Cloud contract | no credentials in OSS |
| CIB-232 Local/Cloud selection per repository | Cloud 1.0 | shared | after CIB-228 | |
| CIB-231 second source host | Cloud 1.2 | shared | later | |
| CIB-169 reversed JPD relations | n/a | Cloud verifies and corrects; OSS reviews the HVDL-39 side only | | |

Other epics (CIB-222 Cloud deployment, CIB-223 Enterprise) and their tasks belong to the Cloud session and are not planned here.

## Completed evidence preserved (not redone)

- mvp-1.1 merged through the gate on 2026-12-26/27 (each owner-merge-gate verify VERIFIED, exact-head independent review PASS, hosted CI green): #955-#962 (propagation tooling and quality-gate helper), #964 (campaign Stop gate owner session), #966 (hydrated canary judge/runner), #967 (RefWing name), #971/#973/#975 (ledger PL-0431..PL-0507), #972 (golden registry guard), #974 (website name), #976 (push-triggered real-Chrome run). mvp-1.0: #965. Syncs: #968/#969/#970 into mvp-2.0/2.1/3.0 (mvp-1.1 98b24c5f). Details: `docs/engineering/PROPAGATION-LEDGER.md`.
- Founder holds that stay: #948, the #950 local-preview scope, quarantined 7d567fe9 and 09b03ef4 (verified original instruction recorded on CIB-220 comment 34482).

## Gap analysis (code read at mvp-1.1 3524ba98)

- CIB-226: the Options page already shows storage used/budget, snapshot and repo counts, partial flag, refresh, single-repo removal, confirmed clear-all and the cache limit. Open: latest SHA and language per repo (derivable from the stored entry), indexed and last-used dates, freshness and coverage shown as `unknown` when not stored offline (the page must never make a network call), "stale" limited to older analyzer or schema version, accessible labels. No `DB_VERSION` bump, no new permission.
- CIB-227 (first cut merged: ADR addendum #980, implementation #981): the Options page shows the current job and Cancel, Refresh-only, answered by the worker only for its own options page; real-Chrome row `options-index-job-panel-reads-the-worker` PASS. Deferred: one-click retry (Level 2), live polling, Firefox, a running-job Cancel click in a real browser.
- CIB-229: before/after installed-browser comparison recorded in `docs/engineering/evidence/CIB-229/before-after-2026-12-28.md` (88 rows PASS before, 99 PASS after, zip +0.16%); Firefox and the CIB-42 real runs stay NOT_VERIFIED.
- CIB-230 (first cut, local branch `mvp1.1/CIB-230/feat/cache_diagnostics`): Options "Cache diagnostics" section over the CIB-227 channel (hits, misses, hit rate or "no samples", evictions, last build or failure code, storage used, Reset counters); counters live in worker memory only (window = since the worker started); per-repo disable, limit-UI changes and analyzer preferences DEFERRED (needs a persisted setting, `storage` permission = Founder packet); real browser and Firefox NOT_VERIFIED. Details: ADR-0011 addendum section 8.
- CIB-230: cache limit exists (CIB-42); incompatible snapshots are already never served (key includes config fingerprint, analyzer and schema version); counters live only in worker memory; no per-repo disable; Python is a build flag, not a runtime preference.

## Interface note for the Cloud session (CIB-224/225/228/232)

- OSS defines a versioned local contract `LocalDashboardV1` (read-only, extension-only): per repo `{repoId, latestSha, language, bytes, indexedAt, lastUsedAt, state}`; totals `{bytes, budget, snapshots, repos}`; current job `{state, unit, done?, total?, reason?}`. It carries no source text and no opaque identifiers.
- Status words OSS can produce: `ready`, `partial`, `stale` (incompatible analyzer/schema only, never "tip moved"), `interrupted`, `failed`, `unknown`. `queued` is not produced (there is no queue). `revoked` has no OSS meaning and stays Cloud-owned.
- Cloud consumes versioned OSS assets one way. OSS ships no Cloud code, endpoints, credentials or identity, makes no idle requests, no telemetry, adds no permission or `host_permissions` (manifest stays `offscreen` + `codeload.github.com`).
- Ownership: OSS = extension UI, the local contract, extension-side handoff for CIB-228 (browser-native flow, no credential in URL/DOM/logs); Cloud = backend, identity, entitlement, hosted renderer, deployment. No duplicate implementation; changes to the contract go through a short comment on CIB-225 plus this file.
- The Cloud campaign state lists "extension and device E2E" as owned by this session; it stays NOT_RUN until CIB-229 runs on an installed browser.

### CIB-228 proof key v1: client half (module only, not integrated)

- `apps/extension/src/cloud/proofKey.ts` implements the OSS side of the "proof key v1" wire contract: one non-extractable ECDSA P-256 key per install in its own IndexedDB database (`cbx-proof`, race-safe get-or-create), the raw public key export (87 base64url chars), the clock offset and strict `X-Cbx-Time` parsing, the `X-Cbx-Proof: v1.<ts>.<jti>.<sig>` signer and a forbidden-header check. Tests verify every signature with an independent WebCrypto verifier.
- It is imported by no entrypoint, so the default OSS bundle and manifest are unchanged (a test enforces the absence of importers). It makes no network call, holds no origin, and neither stores nor handles the session token.
- NOT done and founder-held (the CIB-228 integration, which needs the manifest/host-permission decision): token storage, offset persistence, the calls themselves, the 401 resync-and-retry-once wrapper, the sign-in UI, manifest and host permission.
- For the integration: after an MV3 service-worker restart the in-memory clock offset is gone and must be re-read; whether to persist it with the token is the integration's decision, not made here. The per-process jti guard is likewise lost on restart (the server accepts each jti once).
- Platform evidence: the installed-Chrome options journey has a row `proof-key-persists-across-restart` (a non-extractable key in IndexedDB is usable with the same public key from the options page and the service worker after a graceful restart). It runs only hosted; locally it is NOT_RUN.

## Next actions (in order)

1. DONE: CIB-226 PR 1 (#978) and PR 2 (#979, real-Chrome journey PASS).
2. DONE: CIB-227 first cut (#980 ADR addendum, #981 implementation). CIB-229 before/after recorded.
3. DONE (first cut): CIB-230 cache diagnostics (#983). Deferred: per-repo disable and analyzer preferences (need a persisted setting; `chrome.storage` adds a permission, a Founder packet). Downstream: #984 to #986 carried CIB-226/227/229/230 to mvp-2.0, mvp-2.1 and mvp-3.0.
4. CB03-T04 remainder (chrome-e2e aggregate job): DEFERRED, not built. (a) The push-triggered real-Chrome run on every mvp-1.1 merge (#976) already gives post-merge evidence (runs 52221263132 and 52238599887 succeeded). (b) An always-reporting PR aggregate only matters if it becomes a required check, which is a branch-protection/admin change outside this session. (c) Removing the PR path filter would add a ~14 min real-Chrome run to docs-only PRs for no stated problem (no speculative engineering). Trigger to revisit: a required-check decision from the owner, or a missed post-merge failure. Ledger batch for #964-#986 is PL-0508 to PL-0520. CIB-243 prepare only.
5. Cross-version: keep mvp-2.0/2.1/3.0 synced from mvp-1.1 (next substantive sync after these PRs).

## Not verified / not run / blocked

- NOT_RUN: Firefox for the Options page and job read; a running index job with a Cancel click in a real browser; the CIB-42 real runs (100 navigations, cancel timing); live canary schedule (needs a workflow file on `main`: Founder decision for that part only); the chrome-e2e aggregate-on-every-PR job (DEFERRED, see Next actions item 4) and the daily canary workflow (planned, CIB-220).
- Measured (PR #981 build gate, not a repo file): options chunk 6,868 B gzip of the provisional 16 KiB budget; bootstrap 2,130 B of 5,120 B. NOT_VERIFIED: post-merge CI on mvp-2.x/3.0.
- Blocked: nothing external for CIB-226/227/229; CIB-230 is next; Cloud-side items wait on Cloud contracts and Founder decisions (credentials, spend, production).
