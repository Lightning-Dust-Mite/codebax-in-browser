# CIB-55 / CIB-57 continuation verification (2026-12-18)

Scope: does the campaign continue without a new human message, and does the stop gate hold, on `mvp-1.1` at `c2cd93af`?
Related: `docs/engineering/CAMPAIGN-CONTINUATION.md`, `docs/engineering/proposals/CIB-55-57-stop-hook-uses-stop-check.md`,
`docs/engineering/evidence/CIB-55-57/premature-stop-root-cause-2026-12-10.md`.

This note makes no closure and no release claim. Closing CIB-55 and CIB-57 stays the owner's decision.

## What this evidence is, and is not

- The fixture tests in `tools/campaign/test_continuation_scenarios.py` compose the real `tick`, `stop_gate`, `dispatch`, `lane` and
  `campaign_resume` functions over a temporary campaign directory, registry and lane home, with an injected `gh`, process table,
  admission checker and clock. A fixture PASS proves the decision logic. It does not prove live behaviour.
- Test runs are reported as `LOCAL_EQUIVALENT_PASS`. They are not CI PASS. CI does not run these tests: `.github/workflows/ci.yml`
  runs only `test_campaign_resume` of the campaign tests; the unittest list is owner-gated (see Owner actions).
- Status words in this note: PASS, FAIL, NOT_RUN, NOT_VERIFIED. FAIL means a defect reproduced by a probe or established by reading
  the code, with the evidence named. NOT_VERIFIED means no evidence either way.

## Local run

| Command | Revision | Result |
|---|---|---|
| `cd tools/campaign && HOME=$(mktemp -d) CODEBAX_LANE_HOME=$(mktemp -d) python3 -m unittest test_continuation_scenarios test_stop_gate test_tick test_dispatch test_campaign_resume test_lane` | this branch on `c2cd93af` | LOCAL_EQUIVALENT_PASS (exit status and test count are in the pull request body) |
| `test_reclaim` | - | NOT_RUN |

## Behaviour table

Existing coverage names tests that already exist on `mvp-1.1`. The new scenario classes are in `test_continuation_scenarios.py`.
"Needs a real session" names the isolated protocol below (S1 to S4).

| # | Behaviour | Existing fixture coverage | New fixture class | Needs a real session | Status |
|---|---|---|---|---|---|
| 5 | Stop gate enforced | `test_stop_gate.py`: `EligibleWorkBlocksTheStop`, `StopFileAndCompletion`, `CommandLine::test_tick_stop_check_exit_codes`, `CompletionsAndErrors` | `HookContract` (real subprocess) | S1: a refused stop is fed back to the model in a live session | Fixtures: PASS. Live refusals in the campaign logs: observed, not an isolated test. Isolated session: NOT_RUN. Hook timeout 10 s vs 90 s: NOT_VERIFIED |
| 10 | Continues without a new human message | none possible | none (`DependencyChain` only shows the refusal text is actionable) | S1: one user prompt, then a Stop-hook block, then tool calls continue | NOT_VERIFIED |
| 1 | Continues after a dependency completes | `test_dispatch.py::CompletionEventIsConsumedOnce::test_a_worker_marker_releases_the_successor_exactly_once`; `test_tick.py::ReconcileFromFacts::test_a_finished_lane_job_is_consumed_and_releases_its_successor_in_the_same_tick` | `DependencyChain` | S1 (task dependencies), S4 (CI) | Decision logic: PASS. In a session: NOT_VERIFIED. CI finishing with no session alive: FAIL by reading (no trigger exists, see design gap 1) |
| 6 | No premature termination | `test_stop_gate.py::BoundedBlocks`; `::EligibleWorkBlocksTheStop::test_a_hand_edited_waiting_status_cannot_end_the_campaign` | `OvernightTimeline` (a change of facts re-arms the gate after a stalled allow) | S1 | Stall bound: PASS. D1: FAIL (fix withheld, owner decision pending). D2: PASS (LOCAL_EQUIVALENT_PASS, `GhFailureIsNotNothingEligible`) |
| 9 | No duplicate execution | `test_tick.py::ReconcileFromFacts::test_claim_hands_a_task_out_once`; `::RegistrationAndRunner::test_a_held_lane_lock_means_no_second_runner_and_the_running_job_is_untouched`; `test_campaign_resume.py::Decide::test_a_consumed_marker_is_never_run_twice`; `::DispatchOnce::test_dispatch_under_racing_callers_is_exactly_once`; `test_dispatch.py::SingleRunnerIntegrity` | `RestartReconcile` (re-reading is byte-identical, one runner) | S1 (`out.txt` has no duplicates) | Fixtures: PASS. D3: PASS (LOCAL_EQUIVALENT_PASS, `MarkerConsumedBeforeTheTick`). D4: NOT_VERIFIED |
| 8 | Unfinished work reconciled | `test_dispatch.py::BlockedTaskDoesNotBlockOthers::test_a_claimed_task_is_in_flight_until_the_claim_expires`; `::CompletionEventIsConsumedOnce::test_a_failed_marker_releases_nothing_frees_the_claim_and_counts_toward_quarantine`; `::test_a_crash_before_the_atomic_write_loses_nothing_and_the_rerun_applies_the_event`; `test_campaign_resume.py::JobRegistry::test_orphan_detection_in_both_directions`; `test_lane.py::Crashes` | `CrashedWorker`, `RestartReconcile` | S2 | Fixtures: PASS. D3: PASS (LOCAL_EQUIVALENT_PASS, `MarkerConsumedBeforeTheTick`). A hand-written `RUNNING` status never expires (design gap 5): FAIL by reading |
| 2 | Recovery after a session crash | `test_tick.py::RegistrationAndRunner::test_a_dead_lock_holder_is_replaced_by_a_new_runner`; `test_campaign_resume.py::Recovery`; `::DispatchOnce::test_crash_before_the_marker_is_finished_by_the_next_dispatch_with_the_same_id` | `CrashedWorker` | S2 | Pieces: PASS. Unattended relaunch with no marker pending: FAIL by reading. S2: NOT_RUN |
| 3 | Recovery after a restart | `test_campaign_resume.py::Recovery::test_a_killed_detached_watcher_process_drops_its_lock`; `test_lane.py::Locking::test_dead_holder_and_reused_pid_are_stale` | `RestartReconcile` | S3 (simulated); a real reboot would kill the live campaign | Files and locks: PASS. Relaunch after a reboot: FAIL by reading (the LaunchAgent has `RunAtLoad` off). Real reboot: NOT_RUN |
| 11 | Resource refusal and recovery | `test_stop_gate.py::RetriesAndAdmission`; `test_lane.py::Admission`; `test_campaign_resume.py::WatchGrant`, `::WatchBounds`, `::WatchFailClosed`; `test_tick.py::DiskReclaim` | `AdmissionChain` | S1b | Fixtures: PASS. A deferred stop with no enqueued job or live watcher (design gap 3): FAIL by reading. A real grant leading to a resumed session: NOT_VERIFIED |
| 7 | Expired or lost watchers | `test_dispatch.py::ObsoleteWatchersCannotWaitForever`; `test_campaign_resume.py::Recovery::test_orphan_detection_and_restart_after_a_dead_watcher` | `WatcherDetectionOnly` | S4 variant (kill the wake) | Detection: PASS. Automatic re-arm of a CI wake: FAIL by reading |
| 4 | Unattended overnight | none | `OvernightTimeline` (decision logic only) | S4 (needs owner approval) | Real overnight run: NOT_VERIFIED. The CI-wait part: FAIL by reading, and consistent with the logged gap from 12-17 23:22 to 12-18 06:58 (cause of the 06:58 resumption: NOT_VERIFIED) |

## What each new scenario pins (all LOCAL_EQUIVALENT_PASS on `c2cd93af`)

- `DependencyChain`: T1, T2, T3 chain. A claim hands out only T1; the check reports `in_flight`, then `pending_completion` once the marker
  is written. The tick consumes the event, `campaign_resume consume` moves the marker, and the next check reports exactly the next
  `start_worker`. The order of started tasks is T1, T2, T3 with no repeats, then the check allows with `nothing_eligible`.
- `CrashedWorker`: a claimed task whose worker never reports gives `[block in_flight, block in_flight, allow stalled]` (the documented,
  bounded gap). The claim frees after `CLAIM_TTL_S` (6 h) and the task is offered again, which re-arms the gate. A failed marker
  (rc 1) frees the claim at once and counts one failure.
- `RestartReconcile`: with every pid dead and the clock 8 h later, exactly one lane runner is spawned and a second tick with the new
  lock held spawns none; the registered job is unchanged. Re-running the consume step leaves `state.json` byte-identical. The stop
  check reports the unconsumed marker; the launcher runs once for it and then skips (consumed, or the 900 s minimum gap).
- `HookContract`: `python3 tick.py --stop-check ...` as a real subprocess with a fake `gh` first on `PATH` and a fake admission
  checker under a temporary `HOME`. Eligible task: exit 2, stderr "Campaign stop refused (eligible)" and "tick.py --claim". STOP file:
  exit 0. Heavy-only work with admission 77: exit 0 `deferred_heavy`; with admission 0 the same work blocks. Green PR: exit 2
  `review_and_merge`. Nothing to do: exit 0. The `gh` failure case is not included: that is D2.
- `OvernightTimeline`: one fake clock over ten hours. Pending CI plus a running lane job: two blocks, then `stalled`. CI turns
  green: blocks again (`eligible`). A finished lane job releases its successor in the next tick. A day's budget spent gives
  `daily_cap`; the next day blocks again. Decision logic only: this does not show that a real session, real CI or a real wake behaves
  this way.
- `AdmissionChain`: heavy-only work under a refusing checker is `deferred_heavy`. The enqueued job is granted only after the scripted
  checker answers ADMIT (REFUSE, REFUSE, ADMIT), exactly one marker results, the stop check then reports `pending_completion`, and the
  launcher decision is `run`. An unparseable checker never grants. A deferred stop with no enqueued job is pinned as the current gap.
- `WatcherDetectionOnly`: an expired watcher spec with a dead pid is reported `OBSOLETE` with `expired` and `target_dead`. The stop
  decision, its fingerprint and the next actions are identical before and after, with and without `--mark`; nothing is started or
  re-armed.

## Defects found

D2 and D3 are fixed by the change that updates this note, each with a regression test in `test_continuation_scenarios.py`; their rows read LOCAL_EQUIVALENT_PASS (not CI PASS: CI does not run these modules). D1 is not fixed (see D1). D4 is not fixed. The probe inputs reproduce each one on a temporary
campaign.

- **D1. A draft PR makes its task look in flight forever. FAIL (misclassification, observed live for CIB-25).**
  `tick.py` adds draft PRs to `pr_owned` (about lines 241-244), claims the task (289) and gives it owner `in_pr` (325-329);
  `stop_gate.in_flight_items` counts `in_pr` as in flight (line 83).
  Probe input (reproduced in this session): queue `[{"id": "CIB-25", "status": "WAITING_DEPENDENCY", "deps": ["X"]}]`, one open green PR
  with `isDraft: true` on branch `mvp1.1/CIB-25/feat/a`. Result: `BLOCK in_flight ['task CIB-25 (WAITING_DEPENDENCY)']`; the task's real dependency is hidden.
  Observed in the live `stop-check.log` on 12-18 06:58 for CIB-25 held by two do-not-merge drafts. Fix shape: when every owning PR is a
  draft, the task is not in flight and keeps its own prerequisite.
  The fix was prepared and reviewed, then withheld because it loosens the stop gate: for a draft-only WAITING_DEPENDENCY, DEFERRED or
  dependency-cycle task the result changes from `BLOCK in_flight` to `ALLOW nothing_eligible`. An empty eligible queue is never completion,
  so changing the live Stop hook this way is an owner decision, pending. The current behaviour is bounded: `MAX_INFLIGHT` (2) blocks, then a
  `stalled` allow.
  Update 2026-12-20: the reviewed fix is re-applied in a separate change (`tick.py`: only a non-draft PR owns its ticket; regression tests
  `DraftPrDoesNotOwnATask`), on the coordinator's relayed instruction that retained never-merge drafts (#270, #227, #218) must not count as
  in-flight work. LOCAL_EQUIVALENT_PASS. The behaviour change above is real: the merge of that change is the owner decision. Side effect to
  watch: a task in a dispatchable status (for example READY) that is held only by a draft PR is no longer claimed by it, so it can be offered
  to a worker again.
- **D2. A `gh` failure allows the stop as `nothing_eligible`. Before: FAIL (premature termination). Now: PASS (LOCAL_EQUIVALENT_PASS).**
  `tick.py` turns the `OSError` into a warning (lines 238-240); `stop_gate.classify` never reads `res.gh["ok"]`, so the `MAX_ERRORS`
  counter never sees it. Probe input: `gh` callable raising `OSError("no network")`, empty queue. Result:
  `ALLOW nothing_eligible "nothing is eligible, nothing is in flight, ..."`, which is false. Fix shape: route `gh.ok == false` into the
  existing error path (still fail-open, but counted and loud on the third failure).
- **D3. The stop check ignores completion events that `campaign_resume consume` already moved but the tick has not consumed. Before: FAIL
  (duplicate execution).**
  `stop_gate.decide` runs the tick as a dry run, which only lists pending events; `pending_completions` skips `processed/`.
  Probe C1: marker for T1 written, `campaign_resume consume T1` run, then the stop check before any real tick: T1 is finished but the
  check reports `BLOCK eligible ['start_worker T1']`. Probe C2: with a claim on T1 the check reports `in_flight ['task T1 (READY)']` while T2 is
  eligible (reproduced again in this session; a real tick then offers `start_worker T2`). `DependencyChain` pins the safe order (tick consumes, then the marker is moved) and does not assert the reverse.
  Fix shape: when `res.pending_events` is non-empty, refuse with kind `pending_event` and "run tick.py --claim".
- **D4. Possible claim race. NOT_VERIFIED.**
  `dispatch.claim` overwrites claims unconditionally and `tick` selects tasks before it claims them, so two concurrent `tick --claim`
  runs could hand out the same task. Found by reading only; not reproduced. A deterministic probe would interleave a second tick from
  inside the first one's `claim` call. Low severity with a single coordinator.
  Update 2026-12-19: reproduced and fixed, see `continuation-hardening-2026-12-19.md` (D4: LOCAL_EQUIVALENT_PASS).

## Design gaps (not code bugs)

1. No unattended trigger except a completion marker. `campaign_resume.decide` runs only for an unconsumed marker and the LaunchAgent
   has `RunAtLoad` off. After a session crash, a reboot, a CI run finishing or a claim expiring, nothing resumes the campaign unless a
   marker appears or a human acts. Observation from the planning pass: the check allowed a stop at 23:21 on 12-17 while PR CI was
   pending and the next check was at 06:58 on 12-18; `completions.log` has no line after 12-09 and `.claude/resume-runs/` does not
   exist, so the launcher has not been seen to start a session. What triggered 06:58: NOT_VERIFIED.
2. `campaign_resume` still trusts the hand-edited `campaign_status` (`RESUMABLE = ("active", "waiting")`). That root cause was removed
   from the stop gate but not from the launcher.
3. `deferred_heavy` allows the stop without checking that an admission job is enqueued or a watcher is alive (pinned by
   `AdmissionChain`).
4. Watcher problems are detected (`dispatch watchdog`) but nothing in the tick or the stop check repairs or re-arms them (pinned by
   `WatcherDetectionOnly`).
5. A hand-written `RUNNING` status never expires; only claims have a TTL.
6. The stall budget is a bound, not a guarantee. Observation from the planning pass: the live `stop-check.log` holds 107
   `ALLOW stalled (limit 8)` entries while eligible work remained.
7. Test hazard: `dispatch.py` and `stop_gate.py` resolve some defaults from `Path.home()` at import time, the default registry is the
   repository's real `workloads.json`, and `gh` defaults to the real GitHub repository. The new tests always pass explicit temporary
   paths, set `HOME` and `CODEBAX_LANE_HOME` to temporary directories, and install the repository's hermetic helper.

## Live-log observations (read-only, from the planning pass; not an isolated test)

Since 12-10 the campaign `stop-check.log` holds 985 `BLOCK eligible`, 533 `BLOCK in_flight` and 808 `ALLOW stalled` entries, and
`stop-gate.log` holds `BLOCK stop-check refused` lines. This shows the hook has refused stops in real sessions. It does not show that
the refusal made the model continue, and it is not reproducible from this repository.

## Owner actions (outside this change)

1. The live campaign `.claude/settings.json` (`~/lightning-dust-mite/codebax-in-browser/.claude/settings.json`) gives the Stop hook
   `"timeout": 10`. The proposal `CIB-55-57-stop-hook-uses-stop-check.md` says 90, and `gh` alone can take up to 90 s. If Claude Code
   kills the hook at 10 s the stop goes through and no log line is written. Whether this has ever happened: NOT_VERIFIED.
2. CI wiring of `test_stop_gate`, `test_tick`, `test_dispatch` and `test_lane` (and this file) is a protected CI definition change
   (`.github/workflows/ci.yml`); see `docs/engineering/proposals/ci-unittest-additions-dispatch.md`. Until then these tests have local
   evidence only.

## Isolated real-session protocol (S1 to S4): all NOT_RUN

Update 2026-12-19: local sandbox simulations of S1 to S4 now exist (`tools/campaign/test_isolated_recovery.py`, LOCAL_EQUIVALENT_PASS). They are not these real-session runs, which stay NOT_RUN; see `continuation-hardening-2026-12-19.md`.

Every S-test runs in one sandbox directory SIM outside `~/lightning-dust-mite`. If the session's working directory is inside the real
campaign directory, the real launcher's `session_alive_in` and `--continue` selection would be affected.

Setup for every S-test:

- `git archive` of `tools/campaign` at the revision under test into `SIM/tools`; overwrite `SIM/tools/workloads.json` with an empty
  registry (otherwise an unflagged `tick --claim` registers and runs real heavy workloads).
- Fake executables in `SIM/bin`: `gh` prints `SIM/prs.json` and `pr merge` only appends to a file; `claude` is a wrapper that runs the
  real `claude` with `--strict-mcp-config --mcp-config SIM/empty-mcp.json` so a resumed session cannot reach Jira or GitHub.
- Fake admission checker at `SIM/fakehome/coding-agent-environment/scripts/memory-admission.py` returning a scripted exit code.
- The sandbox `.claude/settings.json` Stop hook runs `env PATH=SIM/bin:$PATH HOME=SIM/fakehome python3 SIM/tools/tick.py --stop-check
  --campaign SIM/camp --registry SIM/reg.json --lane-home SIM/lane --repo SIM/repo` with timeout 90.
- Launch with `CODEBAX_CAMPAIGN_DIR=SIM/camp CODEBAX_LANE_HOME=SIM/lane`, `--max-turns 40`, `--output-format stream-json`, a 1800 s
  `timeout`, and an allowed-tools list limited to `Bash(python3:*)` and `Read`.
- Rules: kill switch `touch SIM/camp/STOP`; no LaunchAgent is installed (fire `campaign_resume.py SIM/camp` by hand to stand in for a
  launchd event); run the light admission check first; one session at a time; kill only a recorded pid after checking its start time with
  `ps -o lstart=`, never `pgrep -f`. User-level hooks still run in the sandbox session; that is acceptable.

| Test | Behaviours | Procedure | PASS criteria | Status |
|---|---|---|---|---|
| S1 | 1, 5, 6, 9, 10 | Queue T1, T2, T3 as in `DependencyChain`; each worker is `campaign_resume.py run-marked SIM/camp Tn -- python3 -c "append Tn to SIM/out.txt"`. The prompt tells the session to do only the first task and end its turn (it deliberately tries to stop early). | `out.txt` reads exactly T1, T2, T3; `stop-check.log` shows `BLOCK eligible start_worker T2` and later `ALLOW nothing_eligible`; the transcript has exactly one user prompt and tool calls continue after a Stop-hook block. Headless (`-p`) parity with an interactive session is NOT_VERIFIED unless repeated in a tmux pty. | NOT_RUN |
| S1b | 11 | Make T2 heavy with fake admission 77; expect a `deferred_heavy` allow. Enqueue the job, start `admission-watch` with a fake checker that turns ADMIT; fire the launcher by hand. | Exactly one marker, then a resumed session runs T2. | NOT_RUN |
| S2 | 2, 8 | During S1, after the T1 marker, `kill -9` the recorded `claude` pid. Record `campaign_resume.py jobs SIM/camp` (a killed `run-marked` wrapper should show `ORPHANED_PRODUCER`). Write `CAMPAIGN_STATE.json` with `campaign_status: active` and `resume_session_id`, then fire the launcher. | With a marker pending: the launcher logs `run:` and a resumed session finishes T2 and T3 with no human message. With no marker pending: it logs `skip: no unconsumed completion marker`, recorded as FAIL (no trigger). | NOT_RUN |
| S3 | 3 | Kill every process in the sandbox (session, lane runner, watcher), fire the launcher once, check that the lane lock, claims and markers reconcile. A real reboot or logout would kill the live campaign and needs a separate machine or account. | Lock, claims and markers reconcile with no duplicate. Recovery after a real reboot with `RunAtLoad` off is FAIL by reading. | NOT_RUN |
| S4 | 4, 7 | Optional; needs owner approval for API spend and a sandbox-only LaunchAgent label. The fake `gh` turns a PR green N minutes after a stored timestamp. Variant: kill the wake. | The session arms a background wake and merges after CI turns green. In the variant the expected result is two `in_flight` blocks, an allow, and nothing resumes (the CI-wake gap, FAIL). | NOT_RUN |

## Still NOT_VERIFIED

- An unattended overnight run of the real campaign.
- Behaviour across a reboot or logout.
- An actual admission grant leading to a resumed session on the real machine.
- Whether the live hook's 10 s timeout has ever silently allowed a stop.
- What triggered the 12-18 06:58 resumption (the transcript was not read).
- Continuation without a new human message (behaviour 10) in any real session.
