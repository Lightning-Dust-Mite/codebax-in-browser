# Founder decisions of 2026-12-04 (CIB-29 and campaign)

Durable record of the founder decisions of 2026-12-04, following the convention of `FOUNDER-DECISIONS-2026-12-03*.md` (packets A, B, C). Source: the founder message of 2026-12-04, relayed to the author agents by the campaign coordinator (D1 in the PR G dispatch; D2 to D5 in the coordinator's messages on PR #148, which state that the text is the founder's own message). The file is the repository's durable record of it; the founder message itself is not stored in the repository.

Result vocabulary as in the other packets: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED. Unless a row says otherwise, the founder alone may change or revoke a decision.

## D1. ADR-0010 Option A: one offscreen Python worker construction site

- **Decision:** APPROVED. Authorise exactly ONE identity-bound Python dedicated-worker construction site in the existing offscreen document: `new Worker("/pyWorker.js")` (ADR-0010 decisions 5 and 10, Option A).
- **Scope and limits:** not a general weakening of the `Worker` ban.
- **Conditions (all required):** preserve the exact construction-site and argument validation; exactly one approved shape; separate offscreen, worker, engine and typeshed lint profiles; artifact hash identity; strict reachability boundaries; no arbitrary Worker URLs; no remote code; no additional construction sites; no network; no new manifest permissions; the existing CSP; negative-control and mutation tests.
- **Routing:** Python routing stays OFF (no service-worker routing, no Python analysis claim) until real-browser verification (PR I2) passes. The PR that implements the site must not enable or claim Python support.
- **Not decided here:** browser behaviour, CSP load of the worker and network containment remain NOT_VERIFIED; the default extension CSP gives the worker no network containment and none may be claimed.
- **Who may change it:** founder only (gate and security criteria, packet B10 and C1).

## D2. Network isolation

- **Decision:** investigate enforceable browser-level network isolation beyond static denylist inspection.
- **Scope:** evaluate narrowly scoped CSP and worker-specific isolation where supported. Preserve the legitimate, previously authorized GitHub snapshot acquisition in the service worker.
- **Limits:** do not expand permissions, weaken the CSP or break authorized functionality.
- **Claims:** distinguish enforced security boundaries, static-analysis heuristics, artifact identity checks and observed runtime behavior. Do not claim complete network containment from a finite set of negative tests. Record the evidence and the remaining limitations.
- **Lifecycle:** continue independent implementation meanwhile.

## D3. Scratch branch cleanup and standing safe-cleanup authorization

- **Decision:** the scratch branch `scratch/CIB-29/py_engine_scan` is authorized for safe disposal after verifying ownership, unique commits, PR, worktree and process dependencies, and evidence preservation.
- **Standing authorization:** safe cleanup of equivalent campaign-owned temporary branches, worktrees, logs and build artifacts, after the same checks. Never unrelated user files, branches or work. No repeated approval is needed for verified-safe routine cleanup.
- **Executed 2026-12-04:** branch deleted, tip `d72c879`; all 3 commits were superseded by the merged #137, #143 and #145.

## D4. Native-panel experiment: smoke run diagnosis; at-scale automation NOT APPROVED as proposed

- **Decision:** process and diagnose the results of smoke run 47158233326. Do not treat workflow success as a successful semantic experiment. Investigate selectors, activation, rendering and timing, unsupported navigation, and real GitHub limitations. Use recorded evidence, offline fixtures and small authorized probes. Do not scale an invalid method.
- **At-scale GitHub UI automation: NOT APPROVED as proposed.** No thousands of automated github.com UI queries merely to satisfy the corpus-size target. First establish method validity and compatibility with the current official GitHub terms, acceptable-use policy and limits. Prefer official APIs, existing lawfully collected evidence, offline replay, controlled fixtures and small justified probes.
- **Conditions:** automated website login is prohibited. Respect access restrictions and rate limits. No evasion, identity or IP rotation, or alternate-route retries. Stop immediately on access-denial, rate-limit or challenge signals. Founder authorization does not override GitHub's terms.
- **If no defensible at-scale experiment exists:** document the limitation, update the ADR and Jira, and keep the claim NOT_VERIFIED or DEFERRED.
- **Effect on other work:** this must not block unrelated product work. Preserve the accuracy and security gates.

## D5. Status-message policy

- Do not repeat identical progress messages while a CI run, reviewer, background task or admission condition is unchanged.
- One verified completion-notification mechanism per logical job.
- Execute other independent tasks while waiting.
- Report only on a meaningful state change, new evidence, completion or failure, a genuine blocker, or a required founder decision.
- Reconcile task states and deduplicate waiters.

## D7. CIB-25 Option A: page-observed SHA validation

- **Source:** the founder's answer to an interactive question in the coordinating session, 2026-12-04, relayed by the coordinator. The file is the repository's durable record; the founder message itself is not stored in the repository. D6 (narrow `chrome.runtime.sendMessage` in `lazy.js` for the validated shard request only) is not recorded here: it belongs to the PR that is blocked on it (#153).
- **Decision:** Option A APPROVED, with strict identity guarantees: an optional UNTRUSTED page-observed commit SHA hint; never authoritative; hint plus cached SHA alone is not proof; fail closed; bounded revalidation, dedup, per-tab and aggregate budgets; no polling; handle missing, malformed, forged, mismatched and stale hints; invalidate stale in-flight and cached state; regression and mutation tests (TTL branch update, force push, stale page, forged hint matching stale cache, SPA navigation, concurrent tabs, out-of-order, rate limit, missing hint); update the ADRs, threat model, protocol contracts and CIB-25 criteria; rate-limit-aware management; preserve the branch-resolution cache where safe; verify repository, commit, file and index identity; preserve latency, memory, bundle and security properties.
- **Release gate:** wrong-commit navigation stays strictly release-blocking. No waiver.
- **Design default (not founder-decided):** H != T (hint differs from the fresh branch tip) refuses with `stale`.
- **OPEN founder items (not decided):** (1) navigation on stale branch pages (H != T): default refuse with `stale`, confirmation or alternative open. (2) Conditional on the PR 6 real-Chrome spike: if the embedded data is stale after soft navigation, accept fail-closed (default) or authorize an additional DOM source or permalink flow.
- **Design:** `docs/discovery/adr/0013-displayed-snapshot-identity.md` (PROPOSED). Nothing is implemented; all behaviour is NOT_VERIFIED.
- **Who may change it:** founder only.

---

## Second decision packet (P2)

Durable record of the founder's second packet of 2026-12-04. To avoid a clash with the existing entries D1 to D7 above (which are other decisions), the items of this packet are numbered **P2-1 to P2-9**. The existing entries are unchanged.

- **Source:** the founder's message in the coordinating session on 2026-12-04, an interactive instruction relayed to the author agents by the campaign coordinator. The message itself is not stored in the repository; this file is the durable record, and the quoted sentences below are the key wording as relayed. Where a row says "paraphrase" the wording is the author's summary of the relayed text.
- **Status vocabulary:** as above (PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED). Nothing in this packet changes a result; no item here marks any criterion PASS.
- **Who may change it:** the founder only, unless an item says an engineering team decides.

### Mapping: P2 item, packet label, Jira

The founder's packet used its own labels D1 to D9. They collide with the D1 to D7 of this file, so this file uses P2-n. Jira tickets CIB-77 to CIB-80 refer to the packet labels D3 to D6.

| P2 item | Packet label | Subject | Jira |
|---|---|---|---|
| P2-1 | D1 | Conditional ASK design for the merge gate | CIB-76 (the ADR-0014 work) |
| P2-2 | D2 | Manual authorization validation | CIB-76 follow-up |
| P2-3 | D3 | Runtime messaging (narrow architecture; `lintChunk` host authorization) | CIB-77 |
| P2-4 | D4 | Stale page behaviour | CIB-78 |
| P2-5 | D5 | Soft navigation | CIB-79 |
| P2-6 | D6 | Source text retention | CIB-80 |
| P2-7 | D7 | Shared configuration coordination | none (coordination) |
| P2-8 | D8 | Product development continues | none (campaign) |
| P2-9 | D9 | Jira reconciliation | none (campaign) |

The order of the four tickets against D3 to D6 follows the dispatch (CIB-77 to CIB-80 in ascending order); the coordinator confirms the pairing in Jira. The Jira links for P2-1, P2-2, P2-7, P2-8 and P2-9 are the author's best placement, not stated by the founder.

### P2-1 (packet D1). Conditional ASK design for the merge gate

- **Decision:** APPROVED as a design decision. It is NOT approval to deploy to production, and validation and shared-configuration review come first.
- **Cases:** Case A, routine and eligible: the native classifier decides. Case B, sensitive and eligible: a genuine native ASK. Case C, mandatory engineering conditions unsatisfied (red CI, missing or stale independent review, incorrect head SHA, missing mandatory evidence, invalid gate results, operations that cannot be bound): DENY.
- **Key wording (relayed):** case C is a DENY and "never a human-overridable approval"; the hook never returns allow.
- **Not decided here:** deployment, the exact shared configuration, and every interactive behaviour (NOT_VERIFIED, see ADR-0014 section 13).
- **Where recorded:** `docs/discovery/adr/0014-human-authorization-workflow.md` section 13 (13.6).

### P2-2 (packet D2). Manual authorization validation

- **Decision:** automate first; then run ONE consolidated, concise manual session using harmless, isolated operations.
- **Priorities (in the founder's order of emphasis):** mobile and Remote Control delivery; subagent authorization; single-operation approval; rejection; exact-head binding; automatic continuation after approval.
- **Status:** NOT_RUN. The procedure is ADR-0014 section 13.5 (M1 to M6 essential, M7 optional) and section 9.

### P2-3 (packet D3). Runtime messaging

- **Decision:** the narrow runtime-messaging architecture remains valid and is not to be re-asked.
- **The `lintChunk` edit** remains an outstanding host-authorization issue. Respect the denial; no workaround. Keep the integration task open with the shared-configuration owner.
- **Containment:** keep the temporary containment (#181) until the integration, negative controls, security review and real-browser verification are all complete.
- **Status:** BLOCKED on the host authorization of the `lintChunk` edit; the integration is NOT_VERIFIED.
- **Implementation status, appended 2026-12-08 (CIB-77; the decision text above is unchanged):** the `lintChunk` edit merged in PR #247 and the real send was wired in PR #243, both 2026-12-06; the status line above is superseded by that. Independent exact-head reviews on record: PR #247 head `4dee2e1` and PR #243 head `de58081` (`security-review-CIB-77-runtime-messaging.md`). Fixture-page round trip in hosted Chrome: PASS (`docs/engineering/RUNTIME-MESSAGING-ROUNDTRIP-CIB-77.md`); live github.com NOT_RUN. The containment condition "integration, negative controls, security review and real-browser verification all complete" is therefore met except: live-site verification NOT_RUN, a review of the current tip NOT_VERIFIED, and the CIB-77 criterion "runtime port narrowed to the shard request type" NOT MET (needs a source change and a scope decision, ADR-0009 note of 2026-12-08). Whether the founder accepts a fixture-page round trip as the real-browser verification is not recorded here.

### P2-4 (packet D4). Stale page behaviour

- **Decision:** fail closed by default. The extension never navigates with an index for a different commit or a different file. A stale page gets a lightweight, non-intrusive stale indication with a refresh action. No automatic reload, and the reading position is not disturbed.
- **Future option:** a later exact-SHA historical navigation may be evaluated separately, if its correctness is demonstrated.
- **Effect on the open items of ADR-0013:** this RESOLVES open founder item 1 of ADR-0013 section 10 (navigation on stale branch pages, H != T): refuse with `stale`. Item 2 (an additional DOM source or permalink flow) is not authorized by this packet; fail-closed stays (see the ADR-0013 addendum of 2026-12-04). The D7 row above is not edited; this entry supersedes its "OPEN founder items" line by reference.

### P2-5 (packet D5). Soft navigation

- **Decision:** the technical choice is delegated to the engineering team, using measured spike evidence.
- **Must preserve:** SPA navigation correctness, same-URL commit-change detection, stale-response rejection, and resource lifecycle.
- **Must document:** the selected approach and the rejected alternatives. Ask the founder only for a genuinely material product trade-off.
- **Outcome so far:** the spike and the selection are recorded in the ADR-0013 addendum of 2026-12-04 (PROPOSED there; observed facts are from one anonymous Chromium run).

### P2-6 (packet D6). Source text retention

- **Decision:** data minimisation is the default. Do not persist raw source-line text for convenience. Persist only the semantic index, snapshot identity, symbol metadata and navigation locations.
- **Allowed:** bounded temporary source material for indexing, with an explicit lifecycle, cleanup, quota and privacy guarantees. Prefer on-demand retrieval for previews and hover.
- **Future:** any persistent source-text feature needs explicit justification, a documented retention policy, deletion controls and a separate approval.
- **Effect:** this RESOLVES the open line-context retention item of ADR-0012 section 8 (store the line text or not): do not store it.
- **Policy text:** `docs/engineering/DATA-RETENTION.md`, which also records an open compliance item about CBXH hover strings.

### P2-7 (packet D7). Shared configuration coordination

- **Decision:** continue coordinating with the shared-configuration owner; verify ownership and receipt independently. The founder is not the messenger. Keep CIB product work separate from the shared authorization infrastructure.

### P2-8 (packet D8). Product development

- **Decision:** continue the whole CIB roadmap: MVP 0.0, 1.0, 1.1, mobile feasibility and candidate 1.2, 2.0, 2.1 and 3.0. Managed cloud SaaS remains parked.
- **Preserve:** correctness, latency, memory, bundle size, security, privacy, maintainability, accessibility and quality.

### P2-9 (packet D9). Jira reconciliation

- **Decision:** audit Jira against the implementation and the evidence. Do not close a ticket because a PR merged. Distinguish implementation complete, integration complete, verification complete, blocked and release-ready. Report by capability and by release criteria.
- **`READY_FOR_RELEASE` stays false.**

## Third decision packet (P3, 2026-12-05)

Durable record of the founder's third packet, dated 2026-12-05, appended to this file (the P2 packet above is the convention: one dated section, items numbered by packet). The items are numbered **P3-1 to P3-9**. Earlier entries (D1 to D7, P2-1 to P2-9) are unchanged.

- **Source:** the founder's message of 2026-12-05 in the coordinating session, relayed to the author agents by the campaign coordinator. The message itself is not stored in the repository; this file is the durable record and summarises it without adding to or softening it.
- **Status vocabulary:** as above (PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED). Nothing in this packet changes a result; no item here marks any criterion PASS.
- **Who may change it:** the founder only, unless an item says an engineering team decides.

### Mapping: P3 item, subject, Jira

| P3 item | Subject | Jira |
|---|---|---|
| P3-1 | Runtime messaging and cross-file navigation design | CIB-77 |
| P3-2 | Lazy-chunk budget candidate | none stated (ADR-0009) |
| P3-3 | Indexing progress and cancellation | none stated |
| P3-4 | Soft navigation | CIB-79 |
| P3-5 | Find Usages latency | none stated |
| P3-6 | Built-output licence check in CI | none stated (the check module merged in PR #195; the CI step is PR #205) |
| P3-7 | Shared authorization infrastructure | none (coordination) |
| P3-8 | Priority: a working developer build | none (campaign) |
| P3-9 | Resource admission and continuation | none (campaign) |

Only the P3-1 to CIB-77 and P3-4 to CIB-79 pairings follow from the task that requested this record (CIB-77 to CIB-80); the other Jira links are not stated by the founder.

### P3-1. Runtime messaging and cross-file navigation design

- **Decision:** the previously approved narrow runtime-messaging architecture remains approved. ALSO approved: a narrowly scoped cross-file navigation design using `location.assign`.
- **Requirements:** only the approved typed messaging capability; only validated same-repository, exact-commit GitHub navigation targets; no arbitrary URL navigation; no external redirects or untrusted protocols; validate repository, commit SHA, file path and line; reject stale, malformed, ambiguous or unverified results; require the intended trusted user interaction; preserve all other security restrictions; add negative controls and an independent security review.
- **Proof:** a static call-count restriction alone is not sufficient proof of runtime safety.
- **Scope of the approval:** this is product-design approval, NOT host-level Edit authorization. Respect existing classifier denials; do not bypass, disguise or reroute denied operations.

### P3-2. Lazy-chunk budget

- **Decision:** CONDITIONALLY approved: 8192 B gzip as the CANDIDATE deferred lazy-chunk budget. It is a candidate, not an applied budget.
- **Before applying any change:** verify the actual build size; compare the 4096 B budget, the 8192 B candidate and a second on-demand chunk; measure loading latency, memory and runtime costs; evaluate maintainability and complexity.
- **Preserve:** all bootstrap and dormant-runtime budgets and the desktop and mobile acceptance criteria. Prefer the simplest maintainable design supported by measured evidence. Do not arbitrarily increase other budgets.
- **Record and authorization:** document the final decision in ADR-0009. Obtain operation-specific authorization before modifying protected gates.

### P3-3. Indexing progress and cancellation (REQUIRED)

- **Decision:** REQUIRED. A minimal functional UI is acceptable for a developer preview.
- **Requirements:** show state and phase; real progress when measurable, never invented percentages; support cancellation and preserve the cancellation-responsiveness requirements; release resources after completion, cancellation and failure; show honest partial coverage and unavailable indexes.
- **Not required:** a polished UI before developer-preview integration.
- **Preview fixtures:** a preview using prebuilt fixtures may be used for early interaction testing but must be labelled accordingly.

### P3-4. Soft navigation

- **Decision:** the technical decision is delegated to engineering: the safest, lightest, most maintainable solution supported by executable evidence.
- **Must preserve:** SPA navigation correctness, same-URL commit-change detection, stale-response rejection, resource cleanup, navigation history and reading position, and exact snapshot identity.
- **Waiver:** there is no wrong-commit navigation waiver.

### P3-5. Find Usages latency

- **Decision:** preserve the existing requirements. Distinguish and measure independently: cold resolution, indexed navigation, first-page usages retrieval and subsequent pagination.
- **Means:** use lazy loading, pagination, local caching and request coalescing where correctness permits. Never sacrifice snapshot identity or semantic correctness.
- **Trade-offs:** if a material trade-off remains, present measured alternatives with exact proposed acceptance thresholds.

### P3-6. Licence check in CI

- **Decision:** APPROVED to integrate the merged built-output licence check (#195) into CI.
- **Conditions:** first validate it against actual built artifacts; positive and negative controls; preserve every existing CI step, security requirement, permission, trigger and secret-handling policy; do not weaken the check to obtain green CI.
- **Scope of the approval:** the CI integration only. It is not blanket workflow authorization and not PR merge approval.

### P3-7. Shared authorization infrastructure

- **Decision:** continue coordinating with New Config Common. Preserve the Case C DENY and the approved conditional ASK design (P2-1). Complete the automated validation and consolidate the essential manual tests.
- **Not approved:** production hook deployment.
- **Process:** do not repeatedly request the same unresolved authorization.

### P3-8. Priority: a genuinely working developer build

- **Decision:** the priority is a genuinely working developer build: TypeScript Go to Definition, Python Go to Definition, Find Usages, modifier-click navigation, usages panel integration, indexing progress and cancellation, real-browser verification, and an installable developer build for founder testing.
- **Not to be prioritized:** do not indefinitely prioritize peripheral mock-only enhancements. Continue useful integration preparation while respecting blocked-operation boundaries.

### P3-9. Resource admission and continuation

- **Decision:** respect host-resource admission limits and use free hosted CI. Do not override heavy-work admission or terminate unrelated processes.
- **Hardware:** record real-device verification as pending when hardware is unavailable.
- **Continuation:** continue independent work; automatically consume completed results and resume dependent work when legitimately unblocked.
- **`READY_FOR_RELEASE` stays false** until all mandatory release criteria genuinely pass.

### Status of each P3 item at 2026-12-05

Verified against `origin/main` at `6a436c3` (merge of PR #203) and the repository's PR and branch list on 2026-12-05. A status is not a result; none of these is PASS.

| P3 item | Status at 2026-12-05 | Evidence checked |
|---|---|---|
| P3-1 | Approved at design level; gate edits NOT authorized and NOT applied; integration NOT_VERIFIED | `chunk-gate.test.ts` on main still treats `location.assign` as `navigate`; the chunk containment of ADR-0009 (2026-12-04) is unchanged |
| P3-2 | Candidate only; 4096 B stays in force; no measurement recorded; ADR-0009 decision pending | `LAZY_CHUNK_BUDGET_GZ_BYTES = 4 * 1024` in `size-gate.ts` on main |
| P3-3 | No user-facing progress or cancel UI on main (engine-level cancellation code exists); the UI is not started | not found on main |
| P3-4 | In progress as an engineering decision; the ADR-0013 addendum of 2026-12-04 is PROPOSED | see P2-5 |
| P3-5 | In progress / NOT_RUN: the four latencies are not measured separately on main | no such measurement recorded |
| P3-6 | CI step PR #205 open, not merged (independent review and merge gate pending); see PR #205 | PR #195 (the licence-check module) is merged; no licence step was in the workflows on main when checked; see PR #205 for the CI step |
| P3-7 | In progress (coordination); production deployment NOT approved; manual validation NOT_RUN | see P2-1, P2-2, P2-7 |
| P3-8 | In progress; installable developer build and real-browser verification NOT_VERIFIED | no real-browser result recorded on main |
| P3-9 | Standing rule; real-device verification pending; `READY_FOR_RELEASE` is false | no device result recorded |

## Fourth decision packet (P4, 2026-12-06)

Durable record of the founder's decisions of 2026-12-06, appended to this file (the P2 and P3 packets above are the convention: one dated section, items numbered by packet). The items are numbered **P4-1 to P4-4**. Earlier entries (D1 to D7, P2-1 to P2-9, P3-1 to P3-9) are unchanged; where a P4 item amends one, it says so and the earlier row is not edited (as P2-4 does for D7).

- **Source:** the founder's decisions of 2026-12-06 in the coordinating session, relayed to the author agents by the campaign coordinator. The message itself is not stored in the repository; this file is the durable record and summarises it without adding to or softening it. The measurements cited come from hosted CI logs, summarised in the campaign's working documents (a decision packet, an architect plan and an audit summary), which are not stored in the repository.
- **Status vocabulary:** as above (PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED). Nothing in this packet changes a result; no item here marks any criterion PASS.
- **Who may change it:** the founder only.

### Mapping: P4 item, subject, Jira

| P4 item | Subject | Jira | Recorded in |
|---|---|---|---|
| P4-1 | Lazy-chunk delivery: Option A (single chunk) | CIB-77 | ADR-0009, "Decision (2026-12-06, CIB-77)" |
| P4-2 | Python routing hold (amends D1) | CIB-77 (related to CIB-26) | ADR-0010, "Amendment 2026-12-06 (CIB-77)" |
| P4-3 | Navigation conventions: external targets | none stated | ADR-0004, "Note 2026-12-06" |
| P4-4 | Package-size reporting | none stated | ADR-0009, "Package-size reporting requirement" |

The Jira pairing follows the task that requested this record (CIB-77, with the CIB-26 area for the Python flag work); the founder did not state other Jira links.

### P4-1. Lazy-chunk delivery: Option A

- **Decision:** Option A, a single deferred lazy chunk, is chosen for MVP 1.0. It supersedes Option B (core chunk plus an on-demand chunk) as the preferred design.
- **Budget:** the candidate upper bound for the lazy chunk is 17920 B gzip, **subject to** actual build verification and the existing protected-operation authorization. The size-gate constant edit is **not made and not yet authorized**; 4096 B stays in force.
- **Measured basis (hosted CI, inert stubs, so sizes under-state the product):** main `lazy.js` 9760 raw / 4060 gz; composed A single chunk 15369 gz / 44120 raw; B core 7237 plus advanced 10055 = 17292 gz, +1923 over A; bootstrap 2151 to 2173 B. Method: measured x 1.15 rounded up to 256 B. No real-browser first-use, memory or parse measurement exists (NOT_VERIFIED).
- **Preserve:** the bootstrap, dormant and aggregate budgets. Do not load the semantic engines or advanced functionality eagerly because the budget is larger.
- **B:** kept as a future optimization candidate; reconsider only on measured first-use latency, memory or mobile benefit. The decision is not reopened without materially new evidence.
- **Protected operations:** the narrow runtime messaging, the exact-commit `location.assign` and the trusted-user `location.reload` are approved at product-design level (P2-3, P3-1). Host-level authorization of the gate edits is separate and **NOT granted**; the gate patch is pending. This item does not authorize any gate edit.
- **Effect on P3-2:** the 8192 B candidate is superseded as the working candidate by the measured comparison; P3-2's "before applying any change" conditions still apply to 17920 B.

### P4-2. Python routing hold (amends D1)

- **Decision:** the routing line of D1 ("Python routing stays OFF until real-browser verification") is amended. Python routing is approved in explicitly designated development and E2E builds that contain the validated Python engine; OFF in engine-less builds; not unconditional in production.
- **Production enablement still requires:** real-browser verification, engine artifact identity, CSP and worker-boundary verification, snapshot and analyzer identity, Python and TypeScript isolation, resource lifecycle and cancellation, the mandatory accuracy and security criteria, and licence compliance. All NOT_VERIFIED or NOT_RUN today.
- **Approved:** the build-derived flag (PR #229). **Evidence status:** the fake-engine routing tests (PR #230) are routing evidence, not Pyright accuracy evidence.
- **Developer ZIP:** a Python-capable developer ZIP through hosted CI, preferably by extending the `pyright-overlay-build` workflow. A protected workflow edit needs its own authorization; none is granted here. Artifact classes: TS-only, Python-capable development, E2E verification, release-ready.
- **Preview and licences:** a developer preview is allowed before Gate B with no release or IDE-grade accuracy claim. The engine and bundled-dependency licence audit is required before external distribution; until then, controlled development and verification only.
- **`READY_FOR_RELEASE` stays false.** The rest of D1 is unchanged.
- **Detail:** ADR-0010, "Amendment 2026-12-06 (CIB-77)".

### P4-3. Navigation conventions preserved (external targets)

- **Decision:** the ADR-0004 conventions are preserved. External targets (stdlib, site-packages, typeshed, `node_modules`, `lib.d.ts`) are shown honestly as external or unresolved and never mapped to an invented repository location. Navigation into external libraries is a separate future enhancement, not part of MVP 1.0.
- **Where recorded:** ADR-0004, "Note 2026-12-06" (the rule already existed as general rule 5; the note makes the no-invented-location and future-enhancement points explicit).

### P4-4. Package-size reporting

- **Decision:** measure and report separately: bootstrap, lazy chunk, Python engine, TypeScript engine, typeshed and analyzer data, compressed ZIP, unpacked size, and runtime memory and loading costs. Do not conflate install size with dormant or first-use cost.
- **Scope:** a reporting requirement only. No new numeric budget is set. Unmeasured values are NOT_VERIFIED.
- **Where recorded:** ADR-0009, "Package-size reporting requirement".

### Status of each P4 item at 2026-12-06

Verified against `origin/main` at `f26df19` (merge of PR #229, which includes PR #230). A status is not a result; none of these is PASS.

| P4 item | Status at 2026-12-06 | Evidence checked |
|---|---|---|
| P4-1 | Decided and recorded; budget candidate not applied; gate edit NOT authorized | size gate unchanged on main (`LAZY_CHUNK_BUDGET_GZ_BYTES` 4096 B); the comparison PRs were drafts not to be merged |
| P4-2 | Decided and recorded; no Python-capable installable build exists; Gate B NOT_RUN; licence audit NOT_RUN | PR #229 and PR #230 merged; no workflow step zips a Python-capable extension build (`chrome-e2e.yml` zips the TS-only build) |
| P4-3 | Preserved; ADR-0004 note added | ADR-0004 general rule 5 and the dependency-symbols open item |
| P4-4 | Requirement recorded; no report format or measurement exists yet | none |
