# Dispatch live-path audit (CIB-57, 2026-12-09)

Founder report: the campaign repeatedly idles although continuation, fair heavy-lane scheduling and automatic dispatch were implemented
and unit-tested. This audit follows the real path end to end on the live campaign (campaign dir `~/lightning-dust-mite/codebax-in-browser`,
lane home `~/.cache/codebax-lane`, checkout `cbx-v2-product`) and fixes what it finds. Status words: PASS, FAIL, NOT_RUN, NOT_VERIFIED.
All live evidence below is from read-only commands or from `tick.py` runs described in section 5; the running lane job
`v2-product-path-session-control` and its runner (pid 38023) were never touched.

## 1. Root causes

| # | Question | Finding (evidence) | Fixed here |
|---|---|---|---|
| 1 | Who refreshes the status vocabulary, when? | Nobody. `CAMPAIGN_STATE.json` (written 21:11) and `DISPATCH-QUEUE.json` (written 12:52) are both hand-edited by the coordinator session. No code reads PRs, CI, lane state or result files back into a status. They disagreed on several tasks (for example CIB-19: `WAITING_RESOURCE` in the state, `BLOCKED_BY_DECISION` in the queue), and `merge_tasks` let the file that happened to be read second win. | Partly. Status now comes from the newer file, and `tick` derives PR ownership and lane completion from facts on every run. The two files stay hand-written; `tick` does not edit them. |
| 2 | Why was the queue invisible? | `DISPATCH-QUEUE.json` is a bare JSON list of 148 tasks; `load_all` only accepted `{"tasks": [...]}`. The 38 `EXECUTABLE_NOW` tasks never reached `select_tasks`: `next-tasks` judged only the 53 state entries. | Yes (PASS, unit and live). |
| 3 | Why were `RESIDUAL_SLICES` tasks "not dispatchable"? | `SELECTABLE` was `READY` and `WAITING_DEPENDENCY`. The campaign's real vocabulary (`EXECUTABLE_NOW`, `RESIDUAL_SLICES`, `WAITING_RESOURCE`, `VERIFICATION_PENDING`, `DECIDED`, `DONE_BUT_OPEN`, `DEFERRED`, `BLOCKED_*`, `WAITING_OPERATOR`, `EPIC_CONTAINER`) was never mapped. A task with residual work is exactly a new slice. | Yes. `READY`, `EXECUTABLE_NOW`, `RESIDUAL_SLICES` start a worker; every other status maps to an owner and a prerequisite (`STATUS_ROUTE`); an unknown status is reported as `unknown`, never skipped silently. |
| 4 | Version vocabulary | Queue says `1.0`, state says `MVP1.0`. With the queue loaded, every task would have failed closed as "dev-ahead, no sync record". | Yes (`normalise_version`). |
| 5 | Heavy tasks | `task_problems` excluded every `weight: heavy` task from workers permanently (CIB-16, 19, 20, 21 ... are heavy residual tasks). They vanished from every plan. | Yes. A heavy task may take one worker slot per selection and is flagged `heavy_admission_required`; the worker contract already requires `memory-admission.py` before heavy steps. |
| 6 | Why "eligible workloads never registered"? | Mostly not true. `dispatch.py sync` on the live state: `to_register: []`; every eligible workload is already in the lane (`gateb-sim`, `golden-typescript-g1`, `vitest-full` done; `golden-python-g1` paused after 1 failure at 07:39; `v2-product-path-session-control` running). What was true: (a) a finished lane job stayed "eligible" until a `consume` run saw its event, so `status` printed `active` forever with nothing runnable; (b) no one ever ran `consume` (18 `lane-done` events were unconsumed); (c) a paused job (`golden-python-g1`) sat for 15 hours with nobody assigned. | (a) and (b) yes; (c) is now a row in the blocker matrix (owner `coordinator`); `tick` never auto-resumes a failed job. |
| 7 | Why was `lane.py run` not alive between jobs? | `run_loop` returns when nothing is pending ("nothing left to run"), and the one live runner was started by hand with `--max-slices`. No supervisor exists. A job registered later therefore waited for a human. | Yes. `tick` starts a detached runner when a job is ready and no live process holds `lane.lock`. Not a daemon: it is started by a tick and exits by itself. Unit-tested only; NOT_VERIFIED live (a runner holds the lock now, correctly a no-op). |
| 8 | Completed CI/PR events | `consume` handled lane and marker events only; nothing read PR/CI. | `tick` reads open PRs and checks (`gh pr list`, read-only) and emits `review_and_merge` (green), `fix_pr` (red); pending CI and draft PRs are matrix rows. Review-evidence presence on a head is NOT checked (NOT_VERIFIED). |
| 9 | `CHROME_BIN` | Unset in the coordinator shell, so every Chrome workload (`live-soft-nav`, `chrome-e2e-python`, the v2 benches) was excluded for a variable with one documented location. | Yes. `ENV_DEFAULTS` supplies `CHROME_BIN` (Chrome for Testing 1200 under `~/.cache/codebax-toolchain/browsers`), `CODEBAX_FIREFOX_BIN`, `CODEBAX_GECKODRIVER_BIN`, only if the variable is empty and the file exists. No secrets. |
| 10 | Single driver | The coordinator session was the only thing that ever called any of this. | `tick.py` is one entry point. It is still a command somebody must run (coordinator loop, `/loop`, cron). No watcher was added, by instruction. NOT_VERIFIED that the coordinator calls it. |
| 11 | CI coverage | `ci.yml` runs only `test_campaign_resume` from `tools/campaign`; `test_dispatch` and `test_lane` run on no CI. Protected path. | Proposal updated: `docs/engineering/proposals/ci-unittest-additions-dispatch.md` (adds `test_tick`). |

## 2. The tick

`python3 tools/campaign/tick.py [--dry-run] [--claim] [--slots N] [--repo CHECKOUT] [--print-matrix]`

Run it from the checkout that owns the lane (the runner it starts is that checkout's `lane.py`) and pass `--repo` of that checkout: job
`cwd` and precondition files resolve against it.

1. Reconcile: `consume` lane and marker completions (idempotent), read open PRs and CI.
2. Register every eligible workload absent from the lane (`dispatch.sync`, insert-only; requires_files, requires_env, decisions and versions
   respected). The lane runner still asks the admission checker before every slice.
3. Start a detached lane runner if a job is pending and no live process holds the lock; an unreadable lock starts nothing.
4. Print `next_actions`: `start_worker` (task, weight, `heavy_admission_required`), `review_and_merge` (PR, exact head), `fix_pr`.
   `--claim` records handed-out tasks so the next tick does not repeat them. A ticket with an open PR is PR-owned and gets no worker.
5. Exit 3 when nothing is executable, printing each exact prerequisite grouped by owner. Always (real runs) writes
   `<campaign>/.claude/dispatch/blocker-matrix.{md,json}` (one row per open ticket, unregistered workload, paused lane job, pending PR, with
   the status source file) and `next-actions.json`. `--dry-run` writes and starts nothing.

Exit codes: 0 executable or running, 2 error, 3 nothing executable.

## 3. Live validation

Read-only first: `python3 tools/campaign/tick.py --dry-run --repo ~/lightning-dust-mite/cbx-v2-product` with `jobs.json` checksummed before
and after (identical, md5 d4fb7b23...). Result: would register NOTHING (every eligible workload is already in the lane); runner not started
(lock held by pid 38023); 18 unconsumed `lane-done` events; next actions `start_worker` CIB-STOPGATE, CIB-20 (heavy, admission required),
CIB-24 and `fix_pr` #369 (CIB-31, `checks` failing). Then one real run: registered nothing (nothing qualified), consumed the 18 events,
wrote the matrix, `jobs.json` unchanged, the running job untouched.

Before: `dispatch.py next-tasks --slots 3` selected `[]` (all 53 state tasks skipped; the 148-task queue not read). After:
`['CIB-STOPGATE', 'CIB-20', 'CIB-24']`, `status` reports 27 executable tasks.

Blocker matrix on the live state (open tickets and workloads): worker 26 (23 not started only for lack of a free slot), dependency 35,
deferred 37, container 16, founder 11, external 9, coordinator 5 (3 `DONE_BUT_OPEN` to close, 1 `DECIDED`, paused `golden-python-g1`), in_pr 5,
operator 4, verification 2, ci 2, resource 1. The campaign is therefore not blocked on the founder: executable work exists.

## 4. Acceptance

| Criterion | Status | Evidence |
|---|---|---|
| Root causes of idling identified | PASS | section 1, each with a live read |
| Queue read in its live shape; statuses mapped; versions normalised; newer file wins | PASS | `test_dispatch` LiveShapedQueue; live `next-tasks` |
| Finished lane job not eligible, `status` not stuck `active` | PASS | `test_dispatch` FinishedLaneJobIsNotEligible |
| `tick` dry run read-only; registration idempotent; runner start/no-start; PR actions; exit 3 plus matrix | PASS (unit) | `test_tick` (13 tests) |
| `tick` against the live campaign | PASS for dry run and a real run with nothing to register | section 3 |
| Runner started by tick on the live lane | NOT_VERIFIED | a live runner holds the lock; spawn is covered with an injected spawner only |
| Real registration on the live lane | NOT_RUN | `to_register` is empty; nothing qualifies |
| Coordinator actually runs `tick` each cycle | NOT_VERIFIED | process, not code |
| PR review evidence, merged-PR to DONE inference | NOT_VERIFIED / DEFERRED | deliberately not inferred; a merged PR is not task completion |
| Lane jobs done at an older head re-run at a new head | DEFERRED | lane jobs are one-shot; golden/vitest are "done" for the head they ran at. A freshness rule needs an owner decision on what invalidates a result |
| Task to workload mapping | DEFERRED | CIB-20 is handed to a worker while the lane runs `v2-product-path-session-control` for the same ticket; the coordinator must check before starting that worker |
| Hosted CI runs these tests | NOT_RUN | protected workflow; proposal only |

## 5. Commands

`python3 -m unittest -q test_dispatch test_lane test_tick` and `dispatch.py validate` from `tools/campaign`; ruff 0.14.10 and pyright
1.1.414 (the CI pins) clean on `tools/campaign`.
