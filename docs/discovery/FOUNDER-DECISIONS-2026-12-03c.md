# Founder decisions of 2026-12-03, packet C (CIB-33)

Third founder decision packet of 2026-12-03, recorded after `FOUNDER-DECISIONS-2026-12-03.md` (packet A), `FOUNDER-DECISIONS-2026-12-03b.md` (packet B, rows B1-B12) and `docs/corpus/PROTOCOL.md` A12. Source: the founder message "CIB — FOUNDER DECISIONS AND BACKGROUND TASK LIFECYCLE CORRECTION". Ticket: CIB-33 (read-only). This file is the repository record of the packet; it adds no founder decision of its own. Rows are numbered C1-C8 to avoid confusion with packets A and B. Evidence label of this document: Accepted (founder decisions as received); the statements marked "Status" or "Audit findings" are host-local observations by the recording agent on 2026-12-03, not founder decisions, and the audit is NOT_VERIFIED by this repository (it happened on the founder's host and left no artifact here).

Each decision lists: id, decision, scope and limits, conditions, and who may change it. Unless a row says otherwise, the founder alone may change or revoke a decision; "agent" means the engineering agent acting under the delegation in B10. Result vocabulary: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED; no row below is a verification result.

## C1. PR #107 security-lint correction

- **Decision:** APPROVED WITH CONDITIONS. Correcting the security lint for verified false positives is allowed; it is not a weakening of the gate.
- **Scope and limits:** correct only false positives that were verified. Do not patch or obfuscate the upstream compiler output.
- **Conditions (all required):** independently verify each finding against the actual emitted bundle; prefer syntax- or AST-aware validation over textual matching; if a narrow allowlist remains, scope it to the approved compiler and the exact artifact identity, verify each exception is inert, use no global suppression, and keep strict checks on executable `eval`, `Function`, unauthorized imports and network access; comprehensive negative-control and mutation tests; independent security review at the exact final head; actual build inspection AND browser CSP verification before merge.
- **Who may change it:** founder only (security criteria, see B10).

## C2. T3 CI workflow

- **Decision:** CONDITIONALLY APPROVED.
- **Conditions (all required):** minimum read-only permissions; pinned third-party actions; pinned upstream revisions; reproducible installs; artifact hashes and provenance; no secrets exposed to untrusted processes; no privileged pull-request execution; process or OS isolation; bounded time and resources; free CI only; no automatic release and no paid provisioning; no weakening of existing checks.
- **Scope and limits:** hosted CI does not replace real-browser or real-device measurement (consistent with B9).
- **Effect:** once the conditions are met the agent proceeds through independent review and merge without a further founder decision.
- **Who may change it:** founder only (CI definitions, spending and security criteria).

## C3. PR #117 (overlay Node smoke) and isolation

- **Decision:** the merge of PR #117 at `2fe7ae6` is preserved. Node `vm` and the Node permission model are defense-in-depth and NOT complete security boundaries (Node's official security model). Actual containment must rely on an OS-level boundary.
- **Scope and limits:** no exhaustive-containment claim may be made from the probe corpus. The unsafe no-network-sandbox flag must not be used in routine execution; normal automated execution stays fail-closed. If the diagnostic option is retained, it must be excluded from normal campaign execution and protected by explicit authorization. Do not spend unlimited effort making `node:vm` a boundary.
- **Conditions:** review the threat model, filesystem boundaries, environment, credentials, network, process isolation, resource caps and residual risks. Do not run malicious or untrusted workloads on the founder's ordinary host without adequate isolation; use existing isolated test infrastructure where appropriate.
- **Status (measured by the recording agent, not a decision):** the follow-up in PR #118 (CIB-29, merged to main at `39866a2`) removed the `--unsafe-no-net-sandbox` option, so the harness refuses to run without `sandbox-exec`, and rewrites the security model of `py-engine/OVERLAY-NODE-SMOKE.md` as a threat-model table. Label: Implemented in PR #118 (merged); the sandbox behaviour was verified only by one run at the #117 revision, and no bundle was run for #118.
- **Who may change it:** founder only (security criteria, see B10).

## C4. Python analyzer continuation (CIB-22, CIB-29)

- **Decision:** continue. Jira task CIB-75 was created for the typeshed path defect.
- **Scope (work to complete):** overlay path-handling fixes; definitions and references APIs; rebuild with a new recorded hash and repeat the inspection; T5b wiring; real-browser Worker integration; structured-clone and transfer behaviour; cancellation; MV3 CSP; analyzer network isolation; browser memory; native/browser parity; held-out accuracy; Gate B.
- **Limits:** the 7-file Node smoke is NOT release evidence (Implemented evidence from one machine only; see `py-engine/OVERLAY-NODE-SMOKE.md`). Every item above stays NOT_VERIFIED until measured in a real browser.
- **Who may change it:** the agent for sequencing and engineering detail (B1, B10); founder for gate criteria.

## C5. Background-task audit and deduplication

- **Decision:** background tasks are audited and deduplicated; the audit was performed on 2026-12-03.
- **Audit findings (host-local, read-only inspection followed by termination of campaign-owned stale items; NOT_VERIFIED in this repository):**
  - 4 duplicate Shell waiters polling `until [ -f $TMPDIR/loop.done ]`. The marker never existed and no producer was alive. `run2.log` and `run3.log` held two old admission REFUSE lines that had already been consumed.
  - 2 stuck heredoc shells blocked on `cat` stdin from already-merged push commands (PRs #96 and #99).
  - 1 orphan `tail -F` of a finished V1 run log (it ended `alldone`).
  - All of these were children of this campaign's session with their cwd in campaign worktrees, and all were terminated after verification.
  - An unrelated 5-day-old Chrome process tree (not parented to the session) was left untouched.
  - The real producers were gone, so no consumer was preserved.
  - The LaunchAgent `com.codebax.campaign-resume` is loaded.
- **Who may change it:** founder only.

## C6. Idempotent continuation

- **Decision:** enforce idempotent continuation as specified in `docs/engineering/CAMPAIGN-CONTINUATION.md`.
- **Requirements:** one stable job identity per logical job; one logical completion consumer; atomic completion records; idempotent result processing; locking and duplicate-resume prevention; recovery after context compaction and after normal session completion; orphaned-producer detection; bounded waiting and retry; cleanup; STOP respected; admission, security, authorization and review boundaries respected. Sleeping duplicate shell tasks are not productive activity.
- **Conditions:** verify an actual unattended cycle when it can safely be done (NOT_RUN until then); keep the circuit breaker and restart limits.
- **Who may change it:** founder only.

## C7. Engineering quality

- **Decision:** strict TypeScript, typed Python, modular and testable code, reproducible infrastructure, and visual documentation where it materially helps (per `DOC-CONVENTIONS.md`).
- **Conditions:** documents clearly distinguish actual security boundaries, defense-in-depth, Proposed and Verified evidence. Documentation must not block development.
- **Who may change it:** the agent for tooling and style details (B10); founder for the principles.

## C8. Campaign continuation

- **Decision:** continue the whole campaign: TypeScript and Python browser integration, desktop navigation UI, mobile UX and feasibility, semantic indexing, security and privacy, performance validation, maintainability and the remaining release scopes.
- **Scope and limits:** heavy work stays sequential on the Intel Mac. A task blocked for more than 1 hour, or failing the same way more than 5 times, is suspended with evidence while independent work continues. Reconcile Jira and `CAMPAIGN_STATE.json`. Continue until all approved tasks are complete and the mandatory release gates genuinely pass; no progress-report-and-stop. `READY_FOR_RELEASE` stays false until the mandatory acceptance passes (B12).
- **Who may change it:** founder only.

## Reconciliation in this repository

- This file adds no change to budgets, gates or earlier decisions; B1-B12 stand.
- `docs/discovery/py-engine/OVERLAY-NODE-SMOKE.md` carries the threat-model table for C3 (merged in PR #118 at `39866a2`).
- `docs/engineering/CAMPAIGN-CONTINUATION.md` is the specification referenced by C6; it is not changed by this file.
- Jira (CIB-33, CIB-75) and `CAMPAIGN_STATE.json` live outside this repository and are not changed by this file.
