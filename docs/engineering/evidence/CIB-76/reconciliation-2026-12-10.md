# CIB-76 reconciliation (2026-12-10)

Read-only reconcile. Base `origin/mvp-1.1` at `acfcc24e`. Jira CIB-76 (status In Progress) read live on 2026-12-10: description and all 5 comments (31694, 31696, 31727, 31999, 32190). Nothing was transitioned, commented or run; no permission, classifier, settings or CLAUDE.md change was made. This supersedes nothing: it re-verifies `docs/engineering/evidence/RECON-2026-12-09/CIB-76.md` (written at `b80ad0b8`) against the current base and adds exact owner actions. All line citations below were opened at `acfcc24e`.

## What the ticket asks for

CIB-76 has no "Acceptance" heading. Its written criteria are the Deliverable list: timeline, successful and failed examples, confirmed root cause if established, unverified hypotheses, proposed remediation, validation plan, regression prevention, applicability to other product sessions. Constraints: no permission-setting change, no weakened oversight, no evasion route; any workflow change validated first in an isolated lab; shared-config recommendations go to New Config Common.

The deliverable is a read-only investigation record. The investigation text itself lives in Jira comments 31694 and 31696 and in `docs/discovery/adr/0014-human-authorization-workflow.md` section 13 (L310-401, status PROPOSED, L3). PR #188 (merged 2026-12-04) is NOT that deliverable: it records founder decision packet 2 (Jira 31999 says so), though it did update ADR-0014 section 13 (case C is deny, L371-401) and added `docs/engineering/DATA-RETENTION.md`. PR #180 (ADR-0014, id CIB-STOPGATE, which does not exist in Jira) is the adjacent ADR.

## Per-criterion status

| # | Criterion | Status | Evidence (file:line @ acfcc24e) | Gap |
|---|---|---|---|---|
| D1 | Timeline | NOT_VERIFIED | ADR-0014 L21, L45, L316, L320 give counts (about 3 denials in about 173, later 177, same-shape calls), stated there as agent estimates | No dated per-call timeline in the repo; full report `regression-investigation.md` is in a coordinator scratchpad, uncommitted (ADR L312) |
| D2 | Successful and failed examples | PASS (summary only) | ADR-0014 L21, L316, L320; Jira 31694 (#165, #166, #171-#173 allowed; #174 twice and #181 denied; identical command shape) | Raw tool inputs and transcripts are outside the repo |
| D3 | Confirmed root cause if established | PASS as "not established" | ADR-0014 L316-322 (no local change between groups; non-determinism is inference; merge denials and `lintChunk` edit denials are separate mechanisms); Jira 31694 | Classifier reasoning is unobservable; parent-to-subagent classifier context is NOT_VERIFIED |
| D4 | Unverified hypotheses | PASS | ADR-0014 L246 (section 9, N1-N5; N5 at L254) and L349 (13.4); Jira 31694 | none |
| D5 | Proposed remediation | PASS (proposal only) | ADR-0014 section 6 (L100-189, ask rules text only), L333, L357, L371 (13.6, P2-1: case C deny, hook never allows); `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md` L72 (P2-1) and L206 (P3-7: production hook deployment NOT approved) | Nothing applied |
| D6 | Validation plan | PASS for plan; NOT_RUN for interactive validation | ADR-0014 section 7 (L193-228, isolated headless lab), manual script M1-M6 (L261); FOUNDER-DECISIONS L73 (P2-2 orders the manual session); L401 lists what is still NOT_VERIFIED | Interactive prompt, per-sha scope, "don't ask again", Remote Control/mobile, GitHub-side head refusal, MCP merge matcher: all NOT_RUN |
| D7 | Regression prevention | DEFERRED | ADR-0014 section 10 (L285) rollout/rollback; capture-only `PermissionDenied` hook candidate (L169) | Not deployed; N5 only partly exercised; GitHub ruleset/CODEOWNERS not applied (ADR L407 "not yet in place") |
| D8 | Applicability to other product sessions | NOT_VERIFIED | Jira 31694 "Shared config (New Config Common) vs CIB" paragraph; FOUNDER-DECISIONS L206 says continue coordinating | No committed hand-off record to New Config Common for gate wording, ask-first rule deployment, CODEOWNERS/branch protection, PermissionDenied capture |
| C1 | No permission change, no weakened oversight, no evasion | PASS (as stated) | ADR-0014 L14 (no answering hooks), Jira 31696 "nothing applied" | Not provable from the repo alone |
| C2 | Workflow change validated first in an isolated lab | PASS | ADR-0014 L195-228, L371-401 | Headless only |

PASS entries cite a committed document; the underlying experiments were run by their original authors and were not re-run here. Revision for every citation: `acfcc24e`.

## Recommendation: KEEP_OPEN

CLOSEABLE only if the owner scopes CIB-76 to "read-only investigation whose output is the proposal". Under that reading the blockers are D1 and D8 only (below) and D5-D7 move to a follow-up ticket. Under the ticket's literal wording (validation plan, regression prevention) it stays open until the owner actions are done. The operator-gated `lintChunk` edit follow-up is tracked separately (CIB-77 per RECON-2026-12-09).

## Exact owner actions (nothing here is performed by this PR)

1. D1: state on the ticket that ADR-0014 section 13 is the durable timeline record, or commit `regression-investigation.md` (owner decision; the file is in a coordinator scratchpad).
2. D8: record a hand-off to New Config Common listing gate output wording, ask-first rule deployment (`scripts/ask-first-apply.sh`, owner-run), CODEOWNERS/branch-protection policy and PermissionDenied capture. Any configuration change belongs to New Config Common, not CIB.
3. D6: founder runs the interactive manual session M1-M6 (ADR-0014 L261), or records it DEFERRED on the ticket with owner and resume trigger.
4. D5/D7: founder decision on remediation (production hook deployment is not approved, P3-7); then either deploy via the owner-run path or open a follow-up ticket and record the criterion DEFERRED.
5. Owner transitions the ticket; this work does not.
