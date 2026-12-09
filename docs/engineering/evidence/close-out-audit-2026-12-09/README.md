# Close-out audit 2026-12-09: CIB-75, CIB-156, CIB-74, CIB-76

Read-only audit. Base: `origin/mvp-1.1` at `73f6a9cd`. Jira was read live on 2026-12-09 (description and all comments); nothing was transitioned or commented. No build, test or browser was run: a PASS below means a merged document, test or code path demonstrably covers the criterion as written, not that anything was re-executed in this audit. No ticket is claimed closed. The decision to close is the owner's.

Rule (doc-wide): a ticket is CLOSE-READY only when every criterion in its Jira Acceptance line is PASS with no unresolved dependency. Scope items outside the Acceptance line are reported separately and do not make a ticket CLOSE-READY or block it, but stay visible as open.

Labels: PASS, NOT_VERIFIED, NOT_RUN, DEFERRED, GAP (no merged evidence found). Closed-ness is judged only against the criteria written in the ticket.

## CIB-75: Pyright overlay analyze() path handling (In Progress)

Queue entry: EXECUTABLE_NOW, evidence PRs 117, 121, 123. Jira comments add PR #126 (hosted smoke), #124, #125, #130, #131.

| # | Criterion | Label | Evidence | Gap |
|---|---|---|---|---|
| 1 | Distinguish `/repo/`, `/typeshed/stdlib/`, external; validate boundaries; reject malformed or out-of-snapshot paths | PASS | `tools/pyright-browser/overlay/paths.ts` (pure classifier: repo, external, invalid); `tools/pyright-browser/test/paths.test.ts` (table of 60+ rows, parity with `isSafePath`, mutant controls); `test/helpers/pathsTable.ts` (rows for traversal L45, `hed/stdlib` L24, percent L38/L40); `test/pathsParity.test.ts`; PR #121 | none |
| 2 | External and unavailable stay external, never a repository navigation target | PASS | `test/navigation.test.ts` "an external location is external with a marker and never a repository target", "treats third-party stubs ... as unavailable", "a repository location wins over an external one"; PR #123 | Jira records adapter gap: external targets carry an extra marker field |
| 3 | Definitions and references API on the overlay | PASS (code and pure-function tests); engine behaviour measured in hosted smoke | `overlay/codebaxEngine.ts` (`definitions` L109/L225, `references` L113/L276, occurrences); `navigation.test.ts` (`toNavTarget`, `toNavReferences`); PR #123, #124, #125 | Jira (PR #123 comment): engine navigation calls had no behavioural unit test; covered only by the hosted smoke (#126). Measured product gaps, not fixed: all string entries unanswered, multi-declaration `Limit`, unresolved httpx import |
| 4 | Analyze path fix (no mangled `hed/stdlib/...` key) | PASS | `paths.test.ts` "a hed/stdlib directory does not collide with a typeshed file (paths are classified, not sliced)"; `pathsTable.ts` L24 | none |
| 5 | Rebuild overlay and record new artifact hash | PASS for the CI build; NOT_RUN for a local Mac rebuild | `tools/pyright-browser/src/node-smoke.ts` L38-41 `PINNED_SHA256`; `docs/discovery/py-engine/OVERLAY-HOSTED-SMOKE.md` L11; Jira comments (PR #123, #126); two hosted builds compared identical (`docs/engineering/PYRIGHT-OVERLAY-CI.md`) | Mac-vs-CI byte identity NOT_RUN |
| 6 | Inspector (with `--manifest`) and Node smoke repeated | PASS (hosted, ubuntu-24.04, PR #126); NOT_RUN locally | `OVERLAY-HOSTED-SMOKE.md`; `src/inspect-cli.ts`, `src/node-smoke.ts`; Jira PR #126: 6 containment denials plus 4 positive controls, 36/36 behaviour cases | macOS sandbox-exec re-run NOT_RUN; hardware benchmarks NOT_RUN |
| 7 | Tests: classification table incl. traversal, doubled separators, case, hed/stdlib, backslashes, percent-encoding; negative controls | PASS | `paths.test.ts`, `pathsTable.ts`, `pathsParity.test.ts` (about 1,600-string corpus), 15 mutants each failing a row (per Jira, PR #121 comment; the mutant describe-block is at `paths.test.ts` L117) | none |
| 8 | Acceptance: no analyze()/definition result contains a path that is not normalised `/repo/` or an explicit external marker | PASS at unit level; hosted smoke supports | as rows 1-4 | the engine entry itself is not unit-tested end to end (Jira PR #123 comment) |
| 9 | Independent exact-head review PASS | PASS (per Jira) | PR #121 reviewed head `51e3eb11`; #123 head `9e9c95ec`; #126 head `3e23c9a1`. These ids come from Jira comments, not re-read from GitHub in this audit | none |

Python overlay bundle hash recorded in merged artifacts: `codebaxEngine.js` sha256 `d5e0bda254e3a530fd2b6f0be40a6e72279bb747d08b1cbc9d3aab880a36c318`, `typeshed-stdlib.js` sha256 `f69ae770715e5156d943410a01cb50eca1c607456343adfd12c67f03d8e9b0f8` (`tools/pyright-browser/src/node-smoke.ts` L38-41; pinned against Pyright 1.1.415). The abbreviated form is in `OVERLAY-HOSTED-SMOKE.md` L11. Whether this is still the current hash on `mvp-1.1` was not re-verified.

Real-browser status: NOT_VERIFIED (Worker, CSP, 250 ms cancel for the Python engine; SharedArrayBuffer/Atomics reachability also NOT_VERIFIED). This is not one of the written acceptance criteria but the Jira audit comment of 2026-12-04 asks that it stay visible.

Other open items from Jira: scorer treatment of `includeDeclaration=false` and null vs `[]` was later decided with evidence (PR #126 comment); fork-PR behaviour of the new job NOT_VERIFIED.

Recommendation to owner: every written criterion is PASS or PASS-hosted-only, with the criteria 5 and 6 local re-runs NOT_RUN. CLOSE-READY only if the owner accepts hosted CI evidence in place of the local Mac rebuild and smoke; otherwise leave open for: local rebuild/byte identity, macOS sandbox re-run, and an engine-level behavioural test. Real-browser behaviour belongs to a separate ticket (CIB-103 lane). Strictly by the rule "every criterion PASS": CLOSE-READY is withheld pending the owner's call on rows 5-6.

## CIB-156: Version dependency DAG and propagation ledger (In Progress)

Queue entry: EXECUTABLE_NOW, evidence PR 312. Jira: PR #312 merged into mvp-1.0 (reconciliation 2026-12-08); comments state criteria were not checked and several are NOT_VERIFIED. Note the Jira title differs from the queue title (Jira: "..., development-ahead sequential release and propagation ledger"). Evidence below is on `mvp-1.1` (`docs/engineering/VERSION-DAG.md`, `PROPAGATION-LEDGER.md`, `VERSIONING-AND-RELEASE.md`), which has the merge-back of #312 plus later edits (commits `f615524f`, `3193b960`, `85fbd0fb`).

| # | Criterion | Label | Evidence | Gap |
|---|---|---|---|---|
| 1 | Numeric order is not ancestry; every edge cites evidence | PASS | `VERSION-DAG.md` section 1 (L11), YAML edges each with `evidence:`; 2.1/2.0 edge `kind: none` L93; `VERSIONING-AND-RELEASE.md` L48 | Several edges are explicitly marked NOT_VERIFIED, inferred from Jira summaries (L80, L92, L100, L104); that is honest labelling, not a gap against this criterion |
| 2 | Development-entry and release-entry separate; MVP 1.2 stays conditional; SaaS deferred | PASS | `VERSION-DAG.md` section 6 (L202-224); 1.2 `CANDIDATE` L57-69 with verbatim CIB-60 condition L68; `saas_mvp-4.0` L131, `state: PARKED` L132 | whether CIB-60 is development or release entry is undecided and treated as the stricter reading (L147) |
| 3 | Release-first, merge-back-second unchanged; READY_FOR_RELEASE per version, false until own gates | PASS | `VERSION-DAG.md` L3, L193, L200, L224, L226; `VERSIONING-AND-RELEASE.md` L96-102 | none |
| 4 | No competing merge mechanism; squash owned by New Config Common | PASS | `VERSION-DAG.md` L231, L264; `PROPAGATION-LEDGER.md` L43 | none |
| 5 | Open questions marked NOT_VERIFIED (sync-PR acceptance by owner gate for non-default bases, sync branch naming, Fix Versions on 2.x/3.0 and language tickets) | PASS | sync PR NOT_VERIFIED `VERSION-DAG.md` L238; branch naming NOT_SET L239; language Fix Versions `fix_versions_live: none` L111; 2.1/3.0 Fix Versions ids not recorded L156 | the questions are still open; the criterion only requires them to be marked. Ledger L59 repeats the sync-PR caveat. Note PL-0002 used a sync branch `mvp1.1/CIB-153/sync/...` so a branch name now has a precedent but is not adopted as a rule |
| 6 | Upstream branch and commit recorded per downstream version once those branches exist | PASS-with-gap for `mvp-1.1` only (the only downstream branch that exists); PL-0002 `dest_commit` is `pending` | `VERSION-DAG.md` L41, L50 (`mvp-1.0@8a0f0155...`); `PROPAGATION-LEDGER.md` PL-0001 (L36), PL-0002 (L37) | PL-0002 `dest_commit` is `pending` and result `PENDING` in the ledger on this base; whether it was back-filled after merge was not checked here. The ticket's own scope also lists reconciling `VERSIONING-AND-RELEASE.md`: DONE (L7, L24, L48, L84, L96-102) |

Other facts: no founder-decision record for 2026-12-08 exists in the repository (DAG L13: it lives in the coordinator workspace `CAMPAIGN_STATE.json`); PL-0001 is a recorded exception (agent created `mvp-1.1`), founder ratification NOT_VERIFIED.

Recommendation to owner: criteria 1-5 are PASS and criterion 6 is PASS-with-gap on `mvp-1.1`. Remaining items are by-design open (NOT_VERIFIED questions, branches not yet created). CLOSE-READY conditional on PL-0002 back-fill (dest_commit and result), with the caveats that (a) the document claims no readiness for any version, and closing the ticket must not be read as closing those open questions (open them as separate tickets, for example the CIB-142 owner for Fix Versions and a ticket for sync-PR gate acceptance); (b) the PL-0002 back-fill is the condition above; (c) the merge of #312 landed on `mvp-1.0` and was carried to `mvp-1.1`: the ticket's version assignment is the owner's choice.

## CIB-74: Visual technical documentation policy and priority diagrams (To Do)

Queue entry: EXECUTABLE_NOW, `evidence: []` (so no PR was recorded in the queue). Git history shows the artifacts are merged: `8dad3052` (conventions), `13bb6342` (handoff note). The Jira ticket has no Development link and its status is still To Do.

| # | Criterion | Label | Evidence | Gap |
|---|---|---|---|---|
| 1 | Policy doc merged (levels 1-3, Markdown canonical, evidence-integrity labels, security and maintainability rules, visual QA) | PASS | `docs/discovery/DOC-CONVENTIONS.md` (Levels L5, GitHub-does-not-execute L16, charts L18, labels L26, Visual QA L28, priority documents, reusable skill) | The PR number is not recorded in Jira or the queue; the PR was not looked up on GitHub in this audit |
| 2 | At least ADR-0009 carries focused diagrams with text descriptions | PASS | `docs/discovery/adr/0009-true-lazy-delivery.md`: 4 mermaid diagrams (L23 byte-loading flow, L35 threat model, L62 sequence, L102 before/after) with prose descriptions, e.g. L31 "What bytes load when" | none |
| 3 | Visual QA performed or limitation recorded | PASS (limitation recorded) | `docs/discovery/handoff/visual-technical-documentation.md` last line: "No visual-technical-documentation example has been rendered or screenshot-checked yet: NOT_RUN" | The QA itself is NOT_RUN; criterion is satisfied only through the allowed "limitation recorded" branch. ADR-0009 itself carries no render/screenshot note (not found) |
| 4 | Handoff note present | PASS | `docs/discovery/handoff/visual-technical-documentation.md` (requirements, examples, CIB lessons); states no global skill or global config changed | Whether New Config Common accepted it is NOT_VERIFIED |
| S | SCOPE NOTE, not an Acceptance line: scope item (2) apply proportionately to new ADRs: lazy delivery, Python engine evaluation, runtime topology, browser adapters, index providers, analyzer lifecycle, mobile UX | NOT_VERIFIED / partial | Mermaid counts by ADR: 0009 four, 0010 (Python analyzer worker) two, ADR-0008 (adapters/providers), 0018, 0019 zero | The ticket says "proportionately", and acceptance names only ADR-0009, so this is not a written acceptance gap. Diagram coverage for browser adapters (ADR-0008, tables only) and mobile UX is thin and the owner may DEFER it to CIB-88. This item stays open; CLOSE-READY below applies to the Acceptance line only |

Recommendation to owner: all four Acceptance-line items (rows 1-4) are PASS (visual QA by recorded limitation). CLOSE-READY applies to the Jira Acceptance line only; the scope note S (diagrams beyond ADR-0009) stays open; the owner should decide whether a recorded NOT_RUN visual QA suffices and whether to link the merge PR in Jira. Status is To Do despite merged work, so a transition and PR link are due when the owner closes it.

## CIB-76: Auto Mode classifier denials of owner-merge and gate edits (In Progress)

Queue entry: EXECUTABLE_NOW, evidence PRs 180, 188. Jira comment 31999 states PR #188 is a founder-packet record that merely carries the CIB-76 title, and PR #180 used the non-existent id CIB-STOPGATE. Commit `72a61195` ("Add CIB-76 hook revision 2 results to ADR-0014") and the ADR-0014 section 13 addendum are the repository record of this investigation. The queue's evidence list therefore overstates PR #188.

Deliverable items per the ticket: timeline; successful and failed examples; confirmed root cause if established; unverified hypotheses; proposed remediation; validation plan; regression prevention; applicability to other product sessions.

| # | Criterion | Label | Evidence | Gap |
|---|---|---|---|---|
| 1 | Timeline | PARTIAL, NOT_VERIFIED in repo | Jira comment 31633 era shows #165/#166/#171-#173 allowed, #174 (twice) and #181 denied; `docs/discovery/adr/0014-human-authorization-workflow.md` L21 | The full report `regression-investigation.md` is in the coordinator scratchpad, not in the repository; the repo carries only the summary in ADR-0014 section 2 and 13 |
| 2 | Successful and failed examples | PASS (summarised) | ADR-0014 L21 and section 2; Jira comment 31694 (7 merges, about 3 denials in 173 calls) | Raw transcripts are outside the repo |
| 3 | Confirmed root cause if established | PASS as "not established" | Jira 31694: classifier non-determinism is the leading hypothesis, unverified; edit denials are a separate cause (non-interactive subagent relaxing a gate) | Parent-to-subagent classifier context NOT_VERIFIED |
| 4 | Unverified hypotheses | PASS | Jira 31694; ADR-0014 section 9 (NOT_VERIFIED, N1-N5) and 13.4 | none |
| 5 | Proposed remediation | PASS (proposal only) | ADR-0014 section 6 (ask rules, text-only), 13.3 and 13.5 (conditional ASK-only hook, revisions 2 and 3), 13.6 decision P2-1 | Nothing applied: ADR status PROPOSED. The founder decision on the hook is recorded as decision P2-1; its application is owner-run |
| 6 | Validation plan | PASS | ADR-0014 section 7 (isolated lab, results 7.2), manual founder script M1-M6 (L261) | Interactive native prompt, remote and mobile prompt delivery, Desktop/IDE: NOT_VERIFIED (section 9) |
| 7 | Regression prevention | PARTIAL | ADR-0014 section 10 (rollout and rollback), capture-only `PermissionDenied` hook candidate (L169-185) | Not deployed; the hook payload for `PermissionDenied` is unchecked (L185) |
| 8 | Applicability to other product sessions; shared config coordinated with New Config Common | PARTIAL | Jira 31694 "Shared config vs CIB" paragraph; ADR-0014 L36 notes the ledger's deployments may be on another account | No in-repo hand-off record to New Config Common found; gate wording, ask-first rule deployment, CODEOWNERS and branch protection are listed as shared but not shown as handed over |
| 9 | Constraints: no setting changes, no weakened oversight, no alternative route | PASS (as stated) | ADR-0014 section 8 rejects `PermissionRequest` allow hooks and automatic retry (L14, L237); Jira 31696 says nothing was applied | Cannot be proven from the repo alone |

Remediation status: the operator-gated `lintChunk` edit denied for PR #153 is still pending per Jira comment 31727 (a follow-up ticket for CIB-27 was created). Remediation is not applied.

Recommendation to owner: not CLOSE-READY. Gaps: (1) deliver `regression-investigation.md` and `cib76-remediation-validation.md` into the repository, or declare ADR-0014 section 13 the durable record; (2) the founder's interactive test M1-M6 is NOT_RUN; (3) no recorded handoff of the shared-configuration items to New Config Common; (4) remediation is proposed only. If the owner treats the ticket's deliverable as the investigation report plus proposal (a read-only ticket), items 1 and 3 are the only blockers and 2 and 4 may be DEFERRED to a follow-up ticket with an owner and trigger.

## Summary

| Ticket | Written criteria PASS | Open | Recommendation to owner |
|---|---|---|---|
| CIB-75 | all PASS (rows 5-6 hosted only) | local Mac rebuild and smoke NOT_RUN; engine behavioural unit test; real browser NOT_VERIFIED | Owner call: CLOSE-READY if hosted evidence is accepted for rows 5-6; otherwise gaps listed above |
| CIB-156 | 5 PASS, 1 PASS-with-gap (criterion 6) | PL-0002 `PENDING` row; by-design NOT_VERIFIED questions need own tickets | CLOSE-READY conditional on PL-0002 back-fill, with the caveats listed |
| CIB-74 | 4 of 4 Acceptance items (visual QA by recorded limitation) | NOT_RUN visual QA; scope note S open (thin diagram coverage beyond ADR-0009) | CLOSE-READY for the Acceptance line only; scope note S stays open |
| CIB-76 | partial | report not in repo; M1-M6 NOT_RUN; no handoff record; remediation unapplied | NOT CLOSE-READY; gaps listed |

Method limits: PR numbers and heads for the CIB-75 reviews are taken from Jira comments, not re-read from GitHub. Evidence cited is on `origin/mvp-1.1` `73f6a9cd` only.
