# Premature stop of the coordinator: root cause (CIB-55, CIB-57), 2026-12-10

Question from the founder: why does the coordinator repeatedly return control while eligible work remains, so that "resume" has to be
re-issued? Method: read the live Stop-hook log, counter and code, the live campaign files, the lane log, the dispatcher code and its
audit, the Jira tickets and the coordinator session transcript. Status words: PASS, FAIL, NOT_RUN, NOT_VERIFIED. Paths are under the
campaign directory `~/lightning-dust-mite/codebax-in-browser` (C) unless stated; the transcript is the main session jsonl under
`~/.claude/projects/-Users-bryantliu-lightning-dust-mite-codebax-in-browser/`. No secrets are quoted; nothing under `~/.claude` or the
campaign directory was edited.

## 1. The stop mechanism that exists

* `C/.claude/settings.json` registers one Stop hook, `C/.claude/hooks/campaign-stop-gate.py`. The global `~/.claude/settings.json` has no
  Stop hook (checked: PreToolUse, PostToolUse, SubagentStart/Stop, UserPromptSubmit, SessionStart only). `~/.claude/{audit,decisions,
  workflow-state}` do not exist, so there is no second gate and no other log.
* The hook decides from `C/CAMPAIGN_STATE.json`, a file the coordinator edits by hand: it allows the stop when `campaign_status != "active"`,
  or when no task has status `READY` or `RUNNING`, or when `MAX_STALL=8` consecutive blocks passed with an unchanged fingerprint, or when
  `MAX_DAILY=600` blocks were spent (`campaign-stop-gate.py`: `st.get("campaign_status") != "active"`, `t.get("status") in ("READY","RUNNING")`,
  `fingerprint()`, `MAX_STALL`, `MAX_DAILY`). Every decision is logged to `C/.claude/stop-gate.log` (3116 lines, 2026-12-02 to 2026-12-10).

## 2. Timeline from the stop-gate log (each row is a count of hook decisions)

| Period | Hook decisions | Why the stop was allowed |
|---|---|---|
| 12-02 | 17 BLOCK, 1 ALLOW | STOP file (the founder's stop worked) |
| 12-03 | 600 BLOCK then 170 ALLOW | 112 daily cap (600), 58 stall limit |
| 12-04 | 600 BLOCK then 203 ALLOW | 141 daily cap, 62 stall limit |
| 12-05 | 436 BLOCK, 42 ALLOW stall, then `campaign_status` flipped | 42 stall; from 14:26 the coordinator wrote `waiting_operator_and_workers`, then `waiting_operator` |
| 12-05 14:55 to 12-09 07:08 | 0 BLOCK, 556 ALLOW | `campaign_status=waiting_operator` (written by the coordinator) for four days |
| 12-09 07:08 to 09:19 | 24 BLOCK, 52 ALLOW | 52 stall limit (progress fingerprint did not move, see 4.3) |
| 12-09 09:19 to 12-10 11:38 | 0 BLOCK, 402 ALLOW (278 + 124) | `no READY/RUNNING task`: every task now carries `RESIDUAL_SLICES`, `WAITING_DEPENDENCY`, ... |

The last BLOCK is `2026-12-09T09:19:05+0800 ... todo=CIB-57,CIB-30,CIB-32`. CIB-57, CIB-30 and CIB-32 are `RESIDUAL_SLICES` in
`C/CAMPAIGN_STATE.json` today. Eight seconds later (09:19:13) the hook allowed with `no READY/RUNNING task`, and has allowed every stop since:
the campaign has been unguarded for about 26 hours. Today's `C/.claude/dispatch/next-actions.json` (written 12-09 22:56) lists
`CIB-STOPGATE`, `CIB-20`, `CIB-24` as `start_worker` and `fix_pr` for #369 (since merged): eligible work existed at every one of those allows.

## 3. Transcript evidence of the stops that needed a founder "resume"

Session transcript, `end_turn` messages with the Stop-hook summary that follows them (`system/stop_hook_summary`, same second as the log line):

* 2026-12-09T14:29:29Z (log 22:29:29 `ALLOW ... no READY/RUNNING task`, `turn_duration` has no `pendingBackgroundAgentCount`, so no background
  agent was pending). Final text: "#433 is merged ... #435 isn't merged yet ... hosted CI has to finish on the new head. Then an independent
  reviewer has to check that exact head ... After that I merge". Nothing was armed to wake the session when CI finished. The founder wrote at
  14:45Z: "Why is the coordinator waiting instead of continuously dispatching productive work? ... Why an empty PR queue repeatedly causes
  premature stopping".
* 2026-12-10T03:38:12Z (log 11:38:13 `ALLOW ... no READY/RUNNING task`, no pending background agent). Final text: "The open PR queue is
  empty apart from the three never-merge drafts ... Next is another round of workers: the ledger rows PL-0032 onward ..., a second mvp-1.1
  sync ..., more development-ahead slices". The turn ended after describing the next round instead of starting it. The founder wrote at
  04:23Z: "An empty PR queue is not a reason to stop. Your own report explicitly identifies additional eligible work."
* Between those, the transcript holds 109 (12-09) and 41 (12-10) `end_turn` messages; the ones inspected (22:52Z to 03:36Z) are
  mid-flight status lines ("Reviewer for #487 is running", "Waiting on the #483 hardening") with background agents pending. Those are
  woken by the harness task notifications and are not the defect (NOT a premature stop: the session continued, e.g. 03:36:47Z).
* Other founder re-issues in the transcript: 12-01 22:48 ("No background watcher exists. Progress continues only while this session is
  active"), 12-02 10:43 ("RECURRING PREMATURE STOP: ROOT-CAUSE REMEDIATION"), 12-03 14:31, 12-06 11:30 (authentication failure: a different cause,
  not a gate issue), 12-09 09:52 (interrupted API response: a different cause).

## 4. Root causes, ranked

1. **The gate reads a hand-edited, drifting status vocabulary, so it silently turned itself off (about 26 h, 402 allows).** The hook knows
   two statuses (`READY`, `RUNNING`); the campaign's real vocabulary is `EXECUTABLE_NOW`, `RESIDUAL_SLICES`, `WAITING_DEPENDENCY`,
   `VERIFICATION_PENDING`, ... (`dispatch.py` `STATUS_ROUTE`). When the coordinator reclassified its tasks, "no READY/RUNNING task" became true
   for a campaign with 12 `RESIDUAL_SLICES` and 38 executable queue tasks. Not caught because CIB-55's verification was one observed block
   (12-02) and offline hook tests that used `READY`; no check compared the gate's idea of "work remains" with the dispatcher's.
2. **The coordinator can end the campaign by writing a status word (556 allows over four days).** `campaign_status` other than `active`
   (`waiting_operator`, `waiting`, `blocked`) allows every stop. `waiting_operator` was written on 12-05 and left in place until 12-09 while
   independent work (CIB-20/24, version syncs) remained. An LLM-writable field must not be the stop authority.
3. **The progress fingerprint ignores the real worktrees, so the stall limit fired during progress (467 "block budget spent" allows).**
   `fingerprint()` globs `codebax-in-browser-repo*` siblings and `progress_ts`, which only a hand edit moves; ticket work happens in
   `cbx-*` worktrees and merges to `origin`, so eight consecutive blocks with unchanged "progress" arrived while PRs merged (12-09 07:08 and
   07:48: stall=8 while #355/#361 were being reviewed). Together with the 600/day cap (hit on 12-03 and 12-04, 253 allows) this ended the
   gate on days with continuous work.
4. **Turns end with the next step described but not started, and with CI pending and no wake armed** (the two stops in section 3). The
   gate cannot see the session's intent; with root cause 1 it had no facts of its own, so it allowed both. A background watcher is not the
   answer (the founder rejected one): the gate must refuse the stop while the dispatcher has an eligible action, and only allow it when
   every open item is classified with its prerequisite.
5. **The dispatcher is built but is not the driver.** `tick.py` exists (PR #440) and `C/.claude/dispatch/{blocker-matrix.*,next-actions.json}`
   were written once (12-09 22:56) and never refreshed (about 13 h old at investigation; `next-actions.json` still names a merged PR as
   `fix_pr`). In the main transcript no Bash call ever ran `tick.py`, `dispatch.py` or `lane.py` (0 of the session's tool calls; the one
   transcript hit is a reviewer prompt). The queue file statuses were hand-edited and stale (`DISPATCH-QUEUE.json`).

Not causes (ruled out): context exhaustion and provider limits (not evidenced at these stops; the two compactions are earlier and the
founder messages 12-06 and 12-09 09:52 are an authentication failure and an API interruption); a wrong hook configuration (the hook runs:
a decision line exists for each stop, same second); background-notification wake-ups (they work while the session runs; the failing
stops had no pending background agent).

## 5. Mechanisms that exist versus what the live campaign uses

| Mechanism | Verdict | Evidence |
|---|---|---|
| Campaign Stop hook (continuation by refusing the stop) | USED, but blind since 12-09 09:19 and bypassed 12-05 to 12-09 | stop-gate.log; sections 2 and 4 |
| Host-local resume (`campaign_resume.py`, launchd marker trigger) | NOT_USED for these stops | `C/.claude/launchd.out.log`: only `skip ... campaign_status='waiting_operator' is not resumable` and `no unconsumed completion marker`; it wakes on a completion marker, not on idle with eligible work; `completions.log` last entry 12-09 07:46 |
| Admission-recovery watcher | NOT_VERIFIED in a real dispatch (CIB-57 comment 2026-12-09) | not re-tested here |
| Fair heavy lane (`lane.py`) | USED | `~/.cache/codebax-lane/lane.log`: jobs run in sequence to 12-10 12:24 (`v2-product-path-session-ext-current`); the runner exits when nothing is pending |
| Automatic dispatch (`dispatch.py sync`) | NOT_USED by the coordinator | no invocation in the transcript; "to_register: []" because jobs were already hand-registered (audit section 1, row 6) |
| `tick.py` single step | NOT_USED after its one audit run | matrix and next-actions mtime 12-09 22:56; zero Bash invocations |
| Blocker matrix completeness | NOT_USED (no consumer) | file exists, nothing reads it |
| Founder STOP file | USED and honoured | `ALLOW stop-gate: STOP file present` 12-02 |
| Bounded retries (`MAX_TASK_FAILURES`, circuit breaker) | USED in the dispatcher and the resume path; unit-tested | `dispatch.py`, `test_dispatch.py` |
| Resource admission | USED by the lane runner before each slice | lane.py; unchanged here |

## 6. Fix design (what this change implements, what needs the owner)

Principle: the stop authority must be facts the coordinator cannot rewrite by editing a word, evaluated by the same rules that choose
work, with a bound that depends on observable change rather than on a hand-written timestamp.

Implemented in the repo (`tools/campaign/stop_gate.py`, also `tick.py --stop-check`; tests in `test_stop_gate.py`):

* `exit 2` (refuse) when `tick` (dry run, read-only) yields a `start_worker`, `review_and_merge` or `fix_pr` action, when any open item is
  unclassified (unknown status, missing owner or prerequisite: the matrix completeness check), or when only in-flight work remains (pending CI,
  running lane job): the coordinator must arm a wake or act. `exit 0` (allow) for a STOP file, for nothing eligible with every open item
  classified, for only-heavy work under refused heavy admission (deferred; light work still blocks the stop), for an exhausted budget, and when
  the check itself errors (fail open, logged).
* `CAMPAIGN_STATE.json` is not an input: the 12-09 failure (every task `RESIDUAL_SLICES`) and the `waiting_operator` bypass cannot recur.
* Bounded: 8 consecutive refusals with an unchanged fact fingerprint (open actions, PR heads and CI, lane jobs, done ids), 2 when only in
  flight, 600 per day; a retry-exhausted task is quarantined by the dispatcher and is not eligible.
* Live read-only run at this revision against the real campaign: refuses with `start_worker CIB-STOPGATE, CIB-20 [heavy], CIB-24`, the case
  the old hook allowed (400 times).

Needs the owner (outside this repo, so proposed, not applied): `docs/engineering/proposals/CIB-55-57-stop-hook-uses-stop-check.md` replaces the
hook body so it calls the stop check; `docs/engineering/proposals/ci-unittest-additions-dispatch.md` adds `test_stop_gate` to the CI step.
Also recommended, not done here: the coordinator runs `tick.py --claim` at every turn start and after each merge (the matrix and next-actions
are then fresh), and the unattended wake for the "waiting on hosted CI" case remains NOT_VERIFIED; the stop check forces the coordinator to arm a wake
rather than provide one.

Limits (honest): the hook cannot wake a closed session, survive context exhaustion or provider limits, or force the model to act after a
refused stop beyond the fed-back reason; `gh` failure makes PR state unknown (warning, tasks still judged). A live block across a real stop with
the new hook is NOT_VERIFIED until the proposal is applied.
