# Founder decisions of 2026-12-04 (CIB-29 and campaign)

Durable record of the founder decisions of 2026-12-04, following the convention of `FOUNDER-DECISIONS-2026-12-03*.md` (packets A, B, C). Source: the decisions as relayed to the author agents by the campaign coordinator on 2026-12-04 (the PR G dispatch for D1; the coordinator's review message on PR #148 for the list of D2 to D5). This is a faithful summary, not the founder's own text: no founder message is stored in the repository. The wording of D1 is the part the PR G author received in full. For D2 to D5 the author received only the subject of each decision, so their rows below state that subject and mark every detail NOT_VERIFIED; the coordinator must replace those rows with the founder's wording before this file is treated as complete.

Result vocabulary as in the other packets: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED. Unless a row says otherwise, the founder alone may change or revoke a decision.

## D1. ADR-0010 Option A: one offscreen Python worker construction site

- **Decision:** APPROVED. Authorise exactly ONE identity-bound Python dedicated-worker construction site in the existing offscreen document: `new Worker("/pyWorker.js")` (ADR-0010 decisions 5 and 10, Option A).
- **Scope and limits:** not a general weakening of the `Worker` ban.
- **Conditions (all required):** preserve the exact construction-site and argument validation; exactly one approved shape; separate offscreen, worker, engine and typeshed lint profiles; artifact hash identity; strict reachability boundaries; no arbitrary Worker URLs; no remote code; no additional construction sites; no network; no new manifest permissions; the existing CSP; negative-control and mutation tests.
- **Routing:** Python routing stays OFF (no service-worker routing, no Python analysis claim) until real-browser verification (PR I2) passes. The PR that implements the site must not enable or claim Python support.
- **Not decided here:** browser behaviour, CSP load of the worker and network containment remain NOT_VERIFIED; the default extension CSP gives the worker no network containment and none may be claimed.
- **Who may change it:** founder only (gate and security criteria, packet B10 and C1).

## D2. Network-isolation investigation directive

- **Decision:** a directive to investigate network isolation (relayed by subject only).
- **Details (scope, deliverable, conditions):** NOT_VERIFIED, not received by the PR G author. To be completed by the coordinator.

## D3. Scratch-branch cleanup and standing safe-cleanup authorization

- **Decision:** cleanup of scratch branches approved, together with a standing authorization for safe cleanup (relayed by subject only).
- **Details (what counts as safe, which branches, limits):** NOT_VERIFIED, not received by the PR G author. Until completed, the global rule applies: no deletion of files, branches or worktrees without explicit confirmation or a cited, exact authorization.

## D4. Native-panel at-scale automation: NOT approved as proposed

- **Decision:** NOT APPROVED as proposed (relayed by subject only).
- **Details (what was proposed, what may be proposed instead):** NOT_VERIFIED, not received by the PR G author. To be completed by the coordinator.

## D5. Status-message policy

- **Decision:** a policy for status messages (relayed by subject only).
- **Details:** NOT_VERIFIED, not received by the PR G author. To be completed by the coordinator.
