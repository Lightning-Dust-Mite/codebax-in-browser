# Founder decisions of 2026-12-03, packet B (CIB-33)

Second founder decision packet of 2026-12-03, recorded after `FOUNDER-DECISIONS-2026-12-03.md` (packet A, rows 1-12) and `docs/corpus/PROTOCOL.md` A12. Ticket: CIB-33 (read-only). This file is the repository record of the packet; it adds no founder decision of its own. Rows below are numbered B1-B12 to avoid confusion with packet A. Statements marked "Host facts" or "Status" are measurements by the recording agent on 2026-12-03, not founder decisions.

Each decision lists: id, decision, scope and limits, conditions, and who may change it. Unless a row says otherwise, the founder alone may change or revoke a decision; "agent" means the engineering agent acting under the delegation in B10. Result vocabulary: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED; no row below is a verification result.

## B1. Python analyzer

- **Decision:** APPROVED. Primary engine: the official Pyright browser build (pinned 1.1.414, subject to compatibility and security verification) behind our own bounded VFS adapter. Fallback: `ty_wasm`.
- **Scope and limits:** reuse existing engines; no custom full Python semantic engine without compelling evidence. Pyright, ty and the build tooling they need are authorized.
- **Conditions:** licence compatibility; vulnerability checks; pinned, reproducible dependencies; browser CSP compatibility; no network access from the analyzer worker; no execution of repository code; existing memory, latency, accuracy and reclamation budgets apply. CIB-22 and CIB-29 are to be completed, including real-browser integration, native/browser parity, accuracy evaluation and resource measurements.
- **Who may change it:** the agent may select or switch between Pyright and ty_wasm on measurements without another founder decision. Anything outside the two engines, or a custom engine, needs the founder.

## B2. True lazy byte delivery

- **Decision:** APPROVED WITH CONDITIONS.
- **Scope and limits:** prefer separate packaged chunks, a narrowly scoped `web_accessible_resources` allowlist, `use_dynamic_url` where supported, restricted to supported GitHub origins. Must not expose credentials, tokens, private source, index contents, privileged endpoints, unnecessary analyzer assets or arbitrary resources. No remote executable code. No `scripting` permission unless the narrower approach demonstrably fails AND the founder gives further authorization. Lazy execution is distinguished from lazy byte delivery in all claims.
- **Conditions (all required):** threat-model review; browser compatibility checks; manifest validation; forged-message negative tests; resource-exposure tests; CSP validation; bundle inspection; real-browser functional verification. Bootstrap stays <= 5 KiB gz and the desktop initial budgets are preserved; mobile target <= 30 KiB gz total initial JS.
- **Effect:** unblocks CIB-27 `main.ts` wiring, TypeScript lib delivery and the UI work that waited on it (`mobile/ux-spec.md` FP-3, Q-9).
- **Who may change it:** founder only (permissions and security criteria, see B10).

## B3. Safari and Xcode

- **Decision:** CONDITIONAL.
- **Scope and limits:** free necessary tooling may be installed: Xcode, SDKs, Safari conversion and packaging tools, simulator runtimes, Instruments. No Apple Developer membership, accounts, authentication, App Store use or commercial agreements. Exhaust free, unsigned, local simulator routes first; isolate real-device and distribution steps.
- **Conditions:** first verify the Intel Mac hardware and macOS version, compatible tool versions, disk and memory needs, the smallest sufficient install and host admission. The founder personally accepts any licence agreement.
- **Host facts (measured 2026-12-03):** Intel Core i7-8850H, macOS 15.7.9, 117 GiB free of 466 GiB, only Command Line Tools present at `/Library/Developer/CommandLineTools`, no `Xcode.app`.
- **Who may change it:** founder only.

## B4. Firefox and Android tooling

- **Decision:** APPROVED.
- **Scope and limits:** desktop Firefox, Firefox Android test tooling, `web-ext`, `adb` and platform tools, compatible SDK components, and an emulator plus system image when resource-safe. Desktop Firefox feasibility first. Use an existing authorized physical device if available. No purchases, no unnecessary SDKs, no destructive device actions.
- **Conditions:** browser-specific analyzer hosting sits behind shared interfaces; equivalent security and performance gates per browser.
- **Who may change it:** agent for tool selection and versions within scope; founder for purchases, destructive device actions or scope growth.

## B5. Mobile scope

- **Decision:** APPROVED: iPhone, iPad, Android phones, Android tablets and desktop.
- **Scope and limits:** every claim needs browser plus device evidence. Prioritize Safari on iOS/iPadOS and Firefox on Android by feasibility. No assumption of injection into native GitHub apps. Local-first, compatible with a future cloud index provider. No unapproved commercial SaaS.
- **Who may change it:** founder only (material product scope).

## B6. Open questions OQ-1..OQ-9 (measurement plan)

| Id | Resolution |
|---|---|
| OQ-1 | Measure energy, wakeups, sustained CPU and thermal behaviour. No arbitrary battery percentage. No sustained thermal escalation during normal reading. |
| OQ-2 | Inventory the authorized devices. No invented specifications; otherwise the row is NOT_VERIFIED. |
| OQ-3 | Bootstrap <= 5 KiB gz. Mobile total initial JS target <= 30 KiB gz. Deferred code is measured separately. |
| OQ-4 | Tooling approved (B3, B4). |
| OQ-5 | Free routes first; no paid membership. |
| OQ-6 | First references page = 20 positions plus grouping metadata. Line context on demand, measured separately. |
| OQ-7 | Keep the <= 30 MiB incremental idle ceiling. <= 15 MiB on mobile is an optimisation objective until measurements justify making it mandatory. |
| OQ-8 | iPhone, iPad and Android are all targets, subject to feasibility and real-device validation. |
| OQ-9 | Device-aware repository size and resource tiers by measurement; bounded, interruptible experiments; no uncontrolled multi-hour workloads on the founder's personal phone. |

- **Who may change it:** the agent may refine measurement method; making the 15 MiB objective mandatory or relaxing any budget needs the founder.

## B7. UX questions Q-1..Q-9 (mobile UX spec)

| Id | Resolution |
|---|---|
| Q-1 | 20 references per page; line context on demand. |
| Q-2 | A single "Find Usages" action. "References" is an equivalent semantic action, not a duplicate menu item. |
| Q-3 | `axe-core` approved as a dev-only accessibility test dependency, subject to licence and vulnerability checks. |
| Q-4 | The proposed keyboard, pointer and touch gestures are approved as experimental candidates; the agent adjusts them autonomously. |
| Q-5 | Keep same-file scroll-in-place initially; evaluate history entries and shareable anchors by UX testing; the agent chooses reversible behaviour autonomously. |
| Q-6 | Prefer standard browser theme and accessibility APIs; no unnecessary access to GitHub page data. |
| Q-7 | Research all intended mobile platforms; no unsupported compatibility claims. |
| Q-8 | Do not persist Navigate Mode initially; no extra storage permissions. |
| Q-9 | True lazy delivery approved, under the conditions of B2. |

- **Who may change it:** the agent for rows it is told to adjust autonomously (Q-4, Q-5); otherwise founder.

## B8. Mobile UX requirements

- **Decision:** APPROVED. Preserve native gestures (scroll, pinch zoom, selection, copy, native context menus, accessibility gestures). Navigation requires explicit intent. Scope: Navigate Mode, deliberate token activation, Go to Definition, Find Usages, Peek, signature inspection, bottom sheet, history, accessible touch targets, tablet keyboard and pointer support, progress and cancel UX.
- **Limits:** never sacrifice ordinary reading; replace any conflicting gesture. Common semantic and navigation contracts with browser and device adapters; no duplicated mobile product.
- **Who may change it:** founder for the principles; the agent for UI details (B10).

## B9. Resource admission

- **Decision:** swap-based refusals are never overridden. Workload classification is to be audited: not every build, static check or unit test is classified heavy without measurement. Evidence-based classes: lightweight checks, moderate builds and tests, heavy indexing experiments, large browser campaigns, simulator/emulator.
- **Scope and limits:** use free CI for builds, lint, type checks and static artifact inspection; no purchased CI capacity; hosted CI is not a substitute for real-device performance measurement. Continue independent work when one heavy task is refused; never terminate unrelated applications.
- **Who may change it:** founder (refusal override and spending); the agent may refine classification by measurement.

## B10. Delegation

- **Decision:** routine, reversible, low-risk engineering decisions are delegated: analyzer selection among approved engines, interfaces, modules, storage formats, index-provider abstractions, browser adapters, UI details, accessibility, test strategy, development tooling, free necessary dev/test dependencies, compatible patch/minor updates within approved scope, benchmark methodology, build configuration, internal optimisation. Normal licence, vulnerability, compatibility, maintenance, security and performance review applies. Significant architecture is recorded in ADRs.
- **Escalate only for:** new or broader sensitive permissions; credentials or account authentication; legally binding agreements; financial commitments; destructive operations outside scope; material product scope changes; changes to mandatory security or release criteria; genuinely human-only actions.
- **Who may change it:** founder only.

## B11. Atlassian connector

- **Decision:** investigate the deprecated V1 endpoint and migrate to a supported endpoint where possible with existing authorization; never expose credentials or bypass OAuth; report the exact founder action once if a reconnect or login is needed; connector administration never blocks engineering.
- **Status (measured 2026-12-03, not a decision):** the claude.ai-managed connector "claude.ai Atlassian Rovo" runs on the V1 endpoint and only the founder can remove and re-add it from Claude's connector directory. The plugin connector `plugin:atlassian:atlassian` on the V2 endpoint is connected and is what the campaign now uses for Jira.
- **Who may change it:** founder for any connector removal, re-add or login; agent for using the V2 plugin connector.

## B12. Resume and campaign

- **Decision:** record the packet in CIB-33 and successors, the ask ledger, ADRs, the mobile measurement and UX specs and `CAMPAIGN_STATE`; reconcile, do not duplicate. Continue the entire roadmap through MVP 3.0 including the approved mobile requirements. `READY_FOR_RELEASE` stays false until mandatory acceptance passes. MVP 4.0 SaaS and paid provisioning remain outside authorization.
- **Who may change it:** founder only.

## Reconciliation in this repository

- `docs/discovery/mobile/ux-spec.md` section 11 and `docs/discovery/mobile/measurement-plan.md` section 11 carry per-question resolutions; budget numbers are unchanged and no budget is weakened.
- `docs/discovery/adr/0002-addendum-offscreen-permissions.md` and `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` carry short addenda referencing B2; `docs/discovery/adr/0003-python-analyzer.md` references B1. None is rewritten.
- The ask ledger and `CAMPAIGN_STATE.json` live outside this repository (the launcher keeps its ledger under the campaign directory, see `docs/engineering/CAMPAIGN-CONTINUATION.md`) and are not changed by this file.
