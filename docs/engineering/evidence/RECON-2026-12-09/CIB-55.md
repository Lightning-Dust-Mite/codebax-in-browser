# CIB-55 reconcile: Campaign Stop hook allowed premature stops (Jira: In Progress)

Read-only reconcile audit. Base `origin/mvp-1.1` at `5f8a2190`. Jira read live 2026-12-09 (description and all comments); nothing transitioned or commented. Docs only: no build, test or browser was run, so PASS here means a committed document, harness result or code path at this revision covers the criterion as written; measurements were executed by their original authors on the dates cited and were NOT re-run. No hosted-CI evidence is relied on. Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Citations were opened and checked at this revision.

The ticket has no separate Acceptance line; criteria below are its written Remediation and Verification statements plus the live-verification comment 31409.

| # | Criterion (verbatim essence) | Status | Evidence | Gap |
|---|---|---|---|---|
| 1 | Cap raised from 40 to 600/day | NOT_VERIFIED in the repository | Hook is campaign-local (`.claude/hooks/campaign-stop-gate.py`, per the ticket) and is NOT tracked in git: `git ls-files` shows no `.claude` path. `docs/engineering/CAMPAIGN-CONTINUATION.md` L10 mentions the campaign Stop hook only in passing | Cannot open the hook source from a committed revision |
| 2 | Stall limit 8 consecutive blocks without progress fingerprint change; decision log `.claude/stop-gate.log`; STOP file / non-active / no READY-RUNNING allow; fail open | NOT_VERIFIED in the repository | Ticket text and Jira comment only | No test, source or log committed. Offline verification is described in the ticket, not reproducible from the repo |
| 3 | Live block across an intermediate stop observed | PASS as a Jira record only | Jira comment 31409 quotes a log line `BLOCK ... stall=1 daily=42`; hosted-CI or committed evidence: none | Single observation; stall limit exercised offline only (the comment says so); the log file is not committed |
| 4 | Known limits stated (cannot wake closed session, context exhaustion) | PASS | Ticket description "Known limits" | none |
| Related | CIB-STOPGATE (ADR-0014, PR #180, base main) | Out of scope: a different ticket id; `docs/discovery/adr/0014-jira-comment-CIB-STOPGATE.txt` is about the human-authorization workflow, not this hook | | Do not conflate |

The Jira Development field lists one merged PR (updated 2026-12-09) but its number is not exposed by the read tool, so the PR could not be matched to a file here.

Transition recommendation: **KEEP_OPEN**. Exact missing item: a committed or owner-attested record of the hook source and its stop-gate.log evidence (or an owner decision that campaign-local, untracked tooling is closed by the Jira live-verification comment alone), plus the stall-limit behaviour observed live (currently offline only).
