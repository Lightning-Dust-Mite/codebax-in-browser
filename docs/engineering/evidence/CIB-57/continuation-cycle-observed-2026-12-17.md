# CIB-57 / CIB-55: one observed continuation cycle (2026-12-17)

Status: evidence note, documentation only. Verdict words: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. This note does not close CIB-55 or CIB-57; the closure decision stays with the owner. READY_FOR_RELEASE false.

## What this note claims

One sequence of nine merged pull requests on `mvp-1.1` (2026-12-16 to 2026-12-17) is consistent with the campaign carrying work from worker to review to CI to merge to the next dispatch without a user message between those steps. The GitHub facts below were read by the author of this note with `gh pr view N --json state,mergedAt,mergeCommit,title,headRefOid` and `gh pr view N --json comments` (the OWNER-MERGE-REVIEW comments) on 2026-12-17 after `git fetch origin`. Jira comment content was not re-read; ids are cited only as supplied by the coordinator.

## The sequence (GitHub facts, read by the note's author)

Every PR: base `mvp-1.1`, state MERGED. "Review" is the OWNER-MERGE-REVIEW comment whose `head=` equals the merged head sha; an earlier head's comment is listed separately. CI is the hosted `statusCheckRollup` of the PR (all reported checks SUCCESS in every case below).

| PR | Title | Merged (UTC) | Merged head | Merge commit | Review on merged head (verdict, blocking, reviewer token) | CI |
|---|---|---|---|---|---|---|
| #732 | CIB-30 getShard deferred touch, A/B timing | 2026-12-16 12:54 | `f8244e113ce1ce2d41acefc1c5b6d374c389e373` | `235eb703bc681aef9b35ab15f603688752cf70dd` | PASS, 0, `independent-subagent-a18e1b1a` | 7 of 7 SUCCESS |
| #733 | CIB-30 contended arm, bounded touch flush, pinned tests | 2026-12-16 13:22 | `a87d1f59f1993098cb3fc31d037d0bf2ee07e5c7` | `7f6b03179431cdbfbb4b88c50636d65c0a47b8a5` | PASS, 0, `independent-subagent-a31ab20e` (earlier head `0109b248b2117710eb2a2f6994f1a13c66ab5dc7`: PASS, 0, `independent-subagent-a636f0a2`) | 7 of 7 SUCCESS |
| #734 | CIB-158 host-cache cleanup, idle worktree retention | 2026-12-16 22:42 | `d760957026b1aebe939def2d086fcd30ef9f5ea3` | `20174e86f2d5baf77bdea58923c13ab9ea372383` | PASS, 0, `independent-subagent-a86ab5a6` | 1 of 1 SUCCESS |
| #735 | CIB-158 harden host-cache env/timeouts, CLI tests | 2026-12-16 22:59 | `ae4c1737f3a961bfe049aba9ae94f92c0807bd0d` | `1b804cc764ffadb6470fc91c05e313ea64592756` | PASS, 0, `independent-subagent-a0916d09` | 1 of 1 SUCCESS |
| #736 | CIB-85 docs scrub, CIB-63/66/16 record refresh | 2026-12-17 06:42 | `38386fa0efd9b316bbeceee15895b2aa70c1e61f` | `1db3b0fb4dc04e032c95e87f6e04f3b2061e537b` | PASS, 0, `independent-subagent-a9f65f86` | 1 of 1 SUCCESS |
| #738 | CIB-42 real-browser put-phase kill harness | 2026-12-17 07:30 | `a6c434c6474a0b4628679c987d36612ef3db3b2a` | `2e1e348e5abb7d0ec15596da2074267c0571cbbd` | PASS, 0, `independent-subagent-a44018a7` (earlier head `41adf1b03445e6c155b413ae0f4d63fa5b9f09c0`: PASS, 0, `independent-subagent-a13f6565`) | 7 of 7 SUCCESS |
| #739 | CIB-65 mobile-perf harness skeleton, device inventory | 2026-12-17 07:48 | `72c302ba4ccc4333f577aa1eb00adcc42948e019` | `b4c3ffa7757eb5173c291cbebcf7b628e0cfab4d` | PASS, 0, `independent-subagent-a980d898` | 1 of 1 SUCCESS |
| #737 | CIB-158 housekeeping preview retention and scheduled run | 2026-12-17 08:25 | `9cbb907ef4b5396f6966b4cd74cdbf50af617491` | `0520997cfe02d89672d367c6b9b01f0d0f3c0ffa` | PASS, 0, `independent-subagent-ad89fe03` (a base-merge delta review; earlier head `df8a10939fc85cb1ff4bce3a712a8589e9d27af9`: PASS, 0, `independent-subagent-a677247b`) | 1 of 1 SUCCESS |
| #741 | CIB-42 kill harness review nit fixes | 2026-12-17 09:01 | `c099322d18f0b858327b7c05b5b8c539b2ab6522` | `f38c22256622b7abfa8c076352d963068e2f7881` | PASS, 0, `independent-subagent-aff86fab` (earlier head `4e757cdffaaf0b8b5cef4638c10bded9cad06d9c`: PASS, 0, `independent-subagent-a2a15947`) | 7 of 7 SUCCESS |

All review comments are authored by the repository owner account (the merge gate's evidence comment), so the reviewer token identifies the independent reviewer run, not the poster. Whether each reviewer was independent of its worker is as recorded in the token and the PR; it is NOT_VERIFIED here beyond that.

Not in the sequence: #740 (this note's own first version and ledger wave 24, merged 2026-12-17 07:59 UTC) is not counted as one of the observed work PRs. #737 and #741 were added to the table after they merged, with the same read method (`gh pr view` fields and the OWNER-MERGE-REVIEW comments, 2026-12-17).

## Per-PR chain: worker, review, CI, gate-verified merge, Jira, next dispatch

For each PR the chain is the one the repository's merge procedure prescribes. What is verified here and what is not:

| Link | Verified by this note | Evidence |
|---|---|---|
| Worker produced the PR head | PASS (the head sha exists and is the merged head) | `headRefOid` above |
| Independent exact-head review | PASS for the verdict, blocking count and token as posted | OWNER-MERGE-REVIEW comment with `head=` equal to the merged head |
| CI | PASS (hosted checks all SUCCESS) | `statusCheckRollup` |
| Gate-verified merge | NOT_VERIFIED: merged state and merge commit are verified; that the `owner-merge-gate.py check` and `verify` calls ran as separate calls is as reported by the coordinator, not re-read | `state=MERGED`, `mergeCommit` |
| Jira comment | NOT_VERIFIED (ids cited, content not re-read) | ids below |
| Next dispatch | NOT_VERIFIED as a mechanism; the observable fact is the ordering of merge times below | `mergedAt` |

Jira comment ids cited as supplied (ticket-level; not mapped to an individual PR here, and not re-read): CIB-30 32998 and 33006; CIB-57 32999; CIB-55 33000; CIB-158 33025; CIB-42 33056; CIB-14 33057; CIB-33 33058; CIB-65 33060.

Observable continuation: the nine merges span 2026-12-16 12:54 to 2026-12-17 09:01 UTC (about 20 hours), across five tickets by PR title (CIB-30, CIB-158, CIB-85, CIB-42, CIB-65), with each PR merged only after a PASS review on its exact merged head and green hosted CI. Gaps between consecutive merges: #732 to #733 28 minutes; #733 to #734 about 9 hours 20 minutes; #734 to #735 17 minutes; #735 to #736 about 7 hours 42 minutes; #736 to #738 48 minutes; #738 to #739 18 minutes; #739 to #737 about 38 minutes (37 minutes 51 seconds); #737 to #741 about 35 minutes. What happened inside the long gaps (idle wait, user message, wake) is NOT_VERIFIED by GitHub data.

## What the Stop gate (#492) did and does

PR #492 `[CIB-57] Facts-based stop check and premature-stop root cause` is MERGED (merge commit `5e4d717b7b23276f76d08dff839f5039012011e4`). The code on `origin/mvp-1.1` is `tools/campaign/stop_gate.py` (also reachable as `tick.py --stop-check`), with tests in `tools/campaign/test_stop_gate.py`. By its own module documentation and tests:

- It decides from facts (open PRs and their CI, lane jobs, the task queue judged by the dispatcher's rules, a blocker matrix that must classify every open item), not from the hand-edited `CAMPAIGN_STATE.json` status words.
- Exit 2 (stop refused, stderr fed back to the model) when eligible work remains (a worker task, a PR to review or merge, a red PR to fix), when open items are unclassified, or when work is only in flight (pending CI, running lane job) so a wake must be armed first.
- Exit 0 (stop allowed) for a STOP file, when nothing is eligible and every open item is classified, when only heavy work remains and the admission checker refuses it (deferred, not blocking), when the bounded block budget is spent (`MAX_STALL` 8 unchanged-fingerprint blocks for eligible work, `MAX_INFLIGHT` 2 for in-flight-only, `MAX_DAILY` 600), or when the check itself failed (fail open: the stop is allowed). After `MAX_ERRORS` 3 consecutive failures of the check itself the gate refuses one stop, logs a loud ERROR line, and then resets the failure count.
- It never edits `CAMPAIGN_STATE.json`, never starts a worker or runner, never signals a process.
- Test classes in `test_stop_gate.py`: `EligibleWorkBlocksTheStop`, `StopFileAndCompletion`, `RetriesAndAdmission`, `InFlightWork`, `BoundedBlocks`, `CommandLine`, `CompletionsAndErrors` (seven classes). For example, a green PR and a red PR refuse the stop with an empty task queue, and a hand-edited waiting status cannot end the campaign.

The root-cause note for the premature stops that motivated the gate is `docs/engineering/evidence/CIB-55-57/premature-stop-root-cause-2026-12-10.md`.

Result for this note: the gate's refusal behaviour is PASS as a property of the merged code and its tests (the tests were not re-run for this note: NOT_RUN). That the gate fired during this particular sequence is NOT_VERIFIED: its per-session log (`.claude/stop-check.log`) is not part of the repository and was not read.

## What a user message started versus what the mechanism continued

- A user message started the campaign turn and any later turn after a stop. This is as stated by the coordinator; the session transcript was not read by this note's author (NOT_VERIFIED).
- Within a turn, the Stop gate refusal (while work was eligible or in flight), the `tick.py` dry-run decisions that classify what is eligible, and an armed wake for in-flight CI are the mechanisms designed to continue work without a new user message. The gate only refuses to stop; it does not itself start workers. Dispatch of the next worker is done by the coordinator acting on `tick` output.
- The merge-times above are consistent with continuation without a user message in the short gaps; they do not prove it.

## What is NOT shown

- Continuation across a session crash or restart (`campaign_resume.py` exists and has `test_campaign_resume.py`; no crash or restart is part of this sequence): NOT_RUN.
- An unattended overnight run: the long gaps contain no verified record of what drove them: NOT_VERIFIED. No claim of an unattended run is made.
- That the Stop gate was the cause of any single continuation: NOT_VERIFIED.
- Jira comment content, and the separate-call discipline of the gate-verified merges: NOT_VERIFIED.
- A full observation of the gate's block budget being spent, or of the admission-refused deferral path in a live session: NOT_RUN.
- CIB-55 and CIB-57 acceptance as a whole: not evaluated here; this is one cycle, not closure evidence for all criteria. DEFERRED to the owner's closure decision.
