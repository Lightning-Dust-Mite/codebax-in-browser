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
- CIB-227: job events exist (`src/sw/indexMessages.ts`, `indexJobs.ts`, `indexRegistry.ts`; one job at a time, `busy`, `rate-limited`, `stale`, `failed(not-stored)`). Open and blocked by design: the Options page cannot message the worker (`src/gates/options-gate.ts` fails the build on `chrome.`/`sendMessage`, the worker only accepts status/cancel from a github.com frame-0 tab) and the registry keeps no repo/SHA/path for retry or link-back. Needs an ADR-0011 amendment reviewed independently; a new sender may be a trust-boundary change and would then go to the Founder as one packet.
- CIB-229: building blocks exist in `tools/chrome-e2e` (net capture, idle cost, shots, a11y, kill/quota/cancel journeys); no installed-browser test opens `options.html` yet. All rows REAL, NOT_RUN.
- CIB-230: cache limit exists (CIB-42); incompatible snapshots are already never served (key includes config fingerprint, analyzer and schema version); counters live only in worker memory; no per-repo disable; Python is a build flag, not a runtime preference.

## Interface note for the Cloud session (CIB-224/225/228/232)

- OSS defines a versioned local contract `LocalDashboardV1` (read-only, extension-only): per repo `{repoId, latestSha, language, bytes, indexedAt, lastUsedAt, state}`; totals `{bytes, budget, snapshots, repos}`; current job `{state, unit, done?, total?, reason?}`. It carries no source text and no opaque identifiers.
- Status words OSS can produce: `ready`, `partial`, `stale` (incompatible analyzer/schema only, never "tip moved"), `interrupted`, `failed`, `unknown`. `queued` is not produced (there is no queue). `revoked` has no OSS meaning and stays Cloud-owned.
- Cloud consumes versioned OSS assets one way. OSS ships no Cloud code, endpoints, credentials or identity, makes no idle requests, no telemetry, adds no permission or `host_permissions` (manifest stays `offscreen` + `codeload.github.com`).
- Ownership: OSS = extension UI, the local contract, extension-side handoff for CIB-228 (browser-native flow, no credential in URL/DOM/logs); Cloud = backend, identity, entitlement, hosted renderer, deployment. No duplicate implementation; changes to the contract go through a short comment on CIB-225 plus this file.
- The Cloud campaign state lists "extension and device E2E" as owned by this session; it stays NOT_RUN until CIB-229 runs on an installed browser.

## Next actions (in order)

1. CIB-226 PR 1: derive latest SHA, language and dates per repo in `src/options/view.ts` (S), measure the options chunk against the 16 KiB gzip budget.
2. CIB-226 PR 2: installed-browser options journey (seed, clear A, restart, B remains; zero network on open) (M).
3. CIB-227: ADR-0011 amendment (docs), then worker accessor and Options sender, then the job panel. Amendment: `docs/discovery/adr/0011-addendum-options-job-channel.md` (IMPLEMENTED at unit level; real-browser rows NOT_VERIFIED; the job words also include `indexing` and `cancelled`).
4. CIB-229 proof; CIB-230.
5. Cross-version: keep mvp-2.0/2.1/3.0 synced from mvp-1.1 (next substantive sync after these PRs).

## Not verified / not run / blocked

- NOT_RUN: every installed-browser row of CIB-226/227/229 (REAL); live canary schedule (needs a workflow file on `main`: Founder decision for that part only); aggregate-on-every-PR job and daily canary workflow (planned, CIB-220).
- NOT_VERIFIED: size headroom of the options chunk against the provisional 16 KiB gzip budget; post-merge CI on mvp-2.x/3.0.
- Blocked: nothing external for CIB-226; CIB-227 waits on its own ADR review; Cloud-side items wait on Cloud contracts and Founder decisions (credentials, spend, production).
