# CIB-105 reconciliation, 2026-12-10

Docs only. Base `origin/mvp-1.1` at `544355fa` (fetched 2026-12-10). Jira CIB-105 (status To Do) and its three comments (32040, 32185, 32265) were read live and read-only; nothing was commented or transitioned. This note supersedes `docs/engineering/evidence/RECON-2026-12-09/CIB-105.md` for criterion 6, which that note recorded as FAIL because the policy document did not exist yet; PR #465 added it.

Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. No browser was run in this reconcile. PASS means a committed document or test satisfies the criterion as written.

## Tracker slice

Question: does `docs/discovery/browser-support-tiers.md` carry a versioned machine-readable matrix? No. That file is the prose discovery source (sections 1-10). The versioned machine-readable matrix is `docs/engineering/browser-support-matrix.json` (`"schema": 1` at L2, `"ticket"` L3, `"base"` L4, `"date"` L5, 13 rows incl. firefox probe rows; PR #380, extended by PR #465). Reading copy: `docs/engineering/BROWSER-SUPPORT-MATRIX.md`. Policy: `docs/architecture/browser-support.md` (56 lines, PR #465). Row count is counted from the file, not the Jira text.

## Guard test (focused, honest count)

Commands, all at `544355fa`, in a fresh worktree:
- `pnpm install --frozen-lockfile --ignore-scripts` exit 0 (lockfile up to date)
- `pnpm exec wxt prepare` in `apps/extension` exit 0
- `pnpm exec vitest run tests/browserSupportMatrix.test.ts` in `apps/extension`: 1 file, 6 passed, 0 failed, exit 0

Only this one guard file exists for the browser matrix (`apps/extension/tests/browserSupportMatrix.test.ts`, tests at L33, L45, L49, L60, L68, L74). `languageCapabilityMatrix.test.ts` is the unrelated language matrix and was not run. The full repo suite was NOT_RUN.

## Acceptance criteria

| # | Criterion (Jira text) | Status | Evidence (file:line @ 544355fa) | Gap / exact owner action |
|---|---|---|---|---|
| 1 | Versioned matrix, machine-readable | PASS | `docs/engineering/browser-support-matrix.json` L2 `schema: 1`, L7-18 status and evidence vocabularies; guard test L33 (versioned, vocabulary), 6/6 pass | none |
| 2 | Sources, artifacts, evidence environment per row | PASS | JSON per-row `source`/`artifact` (e.g. `artifact` arrays at L28, L56, L84-); guard test L49, L60, L68 check artifacts and sources exist | none |
| 3 | Planned vs verified status separated | PASS | JSON `plannedSlot` (e.g. L24) vs `status` (L26); guard L60 forbids SUPPORTED without real artifact | none |
| 4 | Prioritise mainstream delivery | PASS | `docs/architecture/browser-support.md` section 1 (Chromium family MVP1.0 first) and section 4 item 4 (do not block Chrome on speculative platforms); `docs/discovery/browser-support-tiers.md` section 2 (L20-41) | none |
| 5 | Estimate ongoing release/maintenance cost from evidence | NOT_VERIFIED | `browser-support.md` section 5: structural ordering only, states no hours or money measured; tiers doc section 5 (L97-121) | Owner action: run measured lanes (CIB-110/111 per tiers doc) and record hours/cost, or the founder accepts a structural-only estimate (WAIVE/SIMPLIFY recorded on the ticket, not PASS) |
| 6 | Publish policy in docs | PASS (as PROPOSED text) | `docs/architecture/browser-support.md` L3 status PROPOSED; tiers, floors, retirement, evidence rules, sections 1-6 | Independent review of the policy doc NOT_RUN. Owner action: independent reviewer reads the doc on the current head and records a verdict; also close decision D2 (canonical location, tiers doc L165) by recording that `docs/architecture/browser-support.md` is canonical |
| 7 | Min supported versions, retirement/upgrade rules, build/store channels, unsupported states | PARTIAL | `browser-support.md` section 2 (floors: Firefox 147 enforced by gate, Chrome 109 and Safari 15.4/26.2 NOT_VERIFIED), section 4 (retirement rules PROPOSED, `unavailable` state), section 3 (store fees NOT_VERIFIED) | Floors other than Firefox 147 need a real run; store/build channel facts need store-account owner actions (founder: Chrome Web Store, Edge Add-ons, Apple fees are not authorised or verified) |
| 8 | Actual capability probes: Chrome/Edge/Brave/Arc, Firefox, Safari mac/iOS/iPadOS, Firefox Android, Opera/GX, Vivaldi, Zen, Edge Mobile, Vivaldi Android, Samsung, Orion, Chrome mobile | NOT_RUN for all but two | Scoped PASS rows only: `firefox-desktop-product-background` (Firefox 161.0.1) and `firefox-desktop-capability-probe` (page-level). `safari-webkit-engine-probe` NOT_VERIFIED (Playwright WebKit is not Safari). Remaining rows NOT_VERIFIED/NOT_RUN/DEFERRED (JSON statuses) | Needs real browsers/devices: Edge, Brave, Arc installs; Safari needs Xcode (decision D3, tiers doc L166); iOS/Android devices; Tier 2/3 deferred to MVP3.0. Founder or device-owner actions |
| 9 | Engine vs extension compatibility vs market coverage distinguished | PASS | `browser-support.md` L17 and section 3; tiers doc section 1 | Market coverage itself not researched (NOT_VERIFIED) |
| 10 | No paid infrastructure or unsupported claims | PASS | `BROWSER-SUPPORT-MATRIX.md` L5; guard L60; `browser-support.md` section 3 last bullet | none |
| 11 | Reuse CIB-59/61-66 evidence | PASS | tiers doc sources (section 4, L78-96); carried facts labelled NOT_VERIFIED | none |
| 12 | DoD: evidence committed/linked, independent review, real Jira state | PARTIAL | #293, #380, #465, #468 merged with exact-head review per Jira 32185/32265 and coordinator brief; policy doc review NOT_RUN (row 6) | Jira state is real (To Do); no transition proposed |

## Recommendation: KEEP_OPEN

The matrix and policy artifacts are in place and guarded, so the tracker slice (versioned machine-readable matrix) is satisfied. The ticket is not closeable because criteria 5, 7 and 8 are not met and criterion 6 lacks independent review. It could become CLOSEABLE(conditional) only if the founder records one options packet that (a) accepts the structural-only cost estimate and a floors-by-source policy as the MVP0 deliverable and (b) re-scopes probes of the remaining browsers to the owning child tickets (CIB-106 to 114), with criteria 5 and 8 reported DEFERRED, never PASS. Without that decision it stays open. This note never claims Done and READY_FOR_RELEASE is unaffected.

No edit to the matrix was needed; no criterion failed on a mechanical omission.
