# Automatic work dispatch for the campaign (CIB-57)

Founder requirement: eligible heavy workloads are found and registered automatically; light and medium workers keep flowing while a
heavy job runs; a completion event dispatches the successor; a blocked task never blocks unrelated tasks; an empty PR queue never ends the
campaign; an obsolete watcher cannot stall the campaign indefinitely.

Implementation: [`tools/campaign/dispatch.py`](../../tools/campaign/dispatch.py) (stdlib only), the declarative registry
[`tools/campaign/workloads.json`](../../tools/campaign/workloads.json), tests
[`tools/campaign/test_dispatch.py`](../../tools/campaign/test_dispatch.py). It builds on
[`lane.py`](../../tools/campaign/lane.py) ([HEAVY-LANE-SCHEDULING.md](HEAVY-LANE-SCHEDULING.md)) and
[`campaign_resume.py`](../../tools/campaign/campaign_resume.py). It starts no process and signals no process. Registering a job into the
lane is the only write to lane state, and only `sync --apply` does it.

## 1. Audit: what was missing (evidence as of 2026-12-09)

The chain is `state -> eligibility -> lane registration -> worker dispatch -> completion consumption`. Each link, what existed, and what
was missing:

| Link | Existed | Missing (finding) |
|---|---|---|
| state | `CAMPAIGN_STATE.json`: `tasks` (53 entries, only `id`, `status`, `note`), `versions`, `blocked_on`, `pending_founder_decision`, `campaign_status` | F2: no `deps`, `weight`, `version` or decision ids per task, so "what is next" cannot be computed. No record of a resolved decision: neither `cold-click-run-definition` nor `pinned-live-python-repo` appears anywhere in the state. `versions` lags the branches (MVP1.1 shows `not-started` while `mvp-1.1` has merged PRs). 13 tasks are `RUNNING`, 23 `WAITING_DEPENDENCY` with no dependency recorded. |
| eligibility | nothing | F3: nothing decided which heavy workload may run, or which light/medium task is next. |
| lane registration | `lane.py add` (manual), one job `gateb-sim` registered by hand | F4: no other heavy workload is ever registered (the lane registry held exactly one job). `lane.py` has no discovery. |
| worker dispatch | `campaign_resume.py` starts ONE headless session per unconsumed marker (launchd `WatchPaths`) | F5: the session gets a generic prompt; nothing computes WHICH task next, so worker slots stay idle. |
| completion consumption | `campaign_resume.py consume` moves a marker to `processed/`; the lane marks a job `done` after its `done_check` | F6: nothing reads a lane `done` or a marker as a trigger for a successor; completion is only announced. |

Further findings from reading the code and the live state (read only):

* **F1 (lane): the live `gateb-sim` `done_check` can never pass.** It was registered through `lane.py add --done-check '...'`, which
  `shlex.split`s the string into an argv that the lane runs WITHOUT a shell. The stored argv starts with `PYTHONPATH=.` and carries `|`,
  `grep` and `awk` as literal arguments, so the probe raises `FileNotFoundError` and returns 1 every time (reproduced in
  `test_gateb_done_check_is_not_a_shell_command_and_is_flagged_and_can_never_pass`). After the last replicate the job would keep taking
  empty 60-minute slices indefinitely. The live job is NOT changed here. Proposed replacement for the coordinator (a person decides):
  `["sh", "-c", "<the same pipeline with the directory as \"$1\">", "sh", "<dir>"]` (see the next paragraph for the exact script and its parsing rules; the first draft shown here would not match the real status line).
  `workloads.json` now carries the corrected form (follow-up of CIB-57, 2026-12-09): `["sh", "-c", "PYTHONPATH=. python3 sim_run.py status --results-dir \"$1\" | awk '...'", "sh", "<results dir>"]`. The results directory is a positional argument, so a path with spaces or shell metacharacters is never interpolated into the script. The awk step exits 0 only when exactly one `replicates done` line exists and it is `replicates done D/T` (optionally followed by the real `; cpu hours so far N.NN`) with D a number without leading zeros, T a positive number and D equal to T. It exits 1 for no line, two or more lines, no `$3`, `0/0`, `03/3`, trailing fields, or non-numeric parts. NOTE: the real `status` line ends the ratio with `;` (`replicates done 3/3; cpu hours so far 1.50`), so the previous pipeline (`split($3,a,"/")` with `a[2]` = `3;`) could never reach done even with the shell fixed; this form accepts the real line. `validate` reports no warning for it. `sync` stays insert-only: against the already registered live job it reports `done_check` as `drift` and changes nothing; the coordinator fixes the live job separately.
* **F7 (launcher): `campaign_status` is `waiting_operator`, which is not in `RESUMABLE = (active, waiting)`.** The launcher has
  logged `skip: campaign_status='waiting_operator' is not resumable markers=[...]` repeatedly (`.claude/completions.log`, 2026-12-06), so
  a completion marker never starts a session while the status carries that word. This change does NOT widen `RESUMABLE` (the guarantee
  is pinned by tests and is a founder-stop safety). The fix belongs in the state: `status` prints the derived status, and the coordinator
  sets `campaign_status` to `waiting` while the derived status is `active` or `waiting`.
* **F8 (watchers): the recorded `admission_watcher` (pid 24870) is dead and has no expiry and no start time.** `dispatch.py watchdog`
  reports it `OBSOLETE` (`no_expiry`, `target_dead`) against the live state. The record carries no `lstart`, so a live pid with that
  record would be `unverifiable_identity`, never assumed alive and never signalled.
* **F9 (lane API):** `lane.registry()` rewrites `jobs.json` on exit even for a reader (`describe` goes through it). Every dispatch read
  path therefore uses `lane.load`; only `sync --apply` enters `registry()` (tested: a read path that enters it fails the test).
* **F10 (deployment):** the live launcher is a COPY in `<campaign>/.claude/hooks/campaign_resume.py` (plus the launchd plist
  `com.codebax.campaign-resume.plist`). A change to `tools/campaign/campaign_resume.py` reaches the running launcher only after someone
  redeploys that copy. Until then the plan file is not written for resumed sessions. A redeploy must copy `campaign_resume.py`,
  `dispatch.py`, `lane.py` and `workloads.json` together (they import each other) and set `CODEBAX_REPO` to the checkout that `{REPO}`
  means, because a copy under `.claude/hooks/` is not inside the repository.
* **Port ledger (explicit ports in the registry):** 9361 `golden-typescript-g1`, 9362 `golden-python-g1`, 9363 `golden-python-live`,
  9364 `mobile-g3`, 9591 `live-soft-nav`. `liveSoftNav.mjs` itself accepts only 9500-9599 (and refuses 9361, 9362, 9461, 9471, 9481), so
  it cannot use the 9361-9399 block; 9591 is free in the registry and in that script's refusal list. The Firefox harnesses (geckodriver
  `--port 0`, a loopback HTTPS server on port 0) and the bench (collector port 0, Chrome without a remote-debugging port) take
  ephemeral ports. A test pins that no registry port is forbidden or used twice.
* **F11 (ports):** `golden/cli.mjs` defaults to `--port 9350`, a forbidden port. Every golden entry in the registry names an allowed one
  (9361-9364) and the validator rejects a forbidden port or a golden command without `--port`.

### Heavy workloads found in the repository

| Workload id | Command (cwd) | Class | Gate |
|---|---|---|---|
| `gateb-sim` | `sim_run.py run --admission --procs 4 --max-minutes {minutes}` (`cbx-gateb-v3-simrun-fast/tools/scorer`) | batch, 60 min | none; already in the lane; `sync` only compares |
| `golden-typescript-g1`, `golden-python-g1` | `tools/chrome-e2e/golden/cli.mjs --layer g1 --lang ...` | interactive, 20 min | built extension |
| `golden-python-live` | `... --layer g2 --lang python` | interactive | decision `pinned-live-python-repo` |
| `chrome-e2e-python` | `tools/chrome-e2e/run.mjs` with `PY_VERIFY=1` (the hosted `chrome-e2e-python` job, run locally) | interactive, 45 min | built extension, SW bundle, `CHROME_BIN` |
| `firefox-e2e` | `tools/firefox-e2e/run.mjs` | interactive | Firefox and geckodriver binaries, `firefox-mv3` build, version MVP1.1 synced |
| `cold-click` | `coldClickRunner.mjs --resume --runs 200 --stop-after {units}` | batch, 30 min, 12 runs | decision `cold-click-run-definition`; state file (first run by hand, without `--resume`) |
| `vitest-full` | `pnpm test` | batch, 30 min | installed `node_modules` |
| `mobile-g3` | `golden/cli.mjs --layer g3` | n/a | UNAVAILABLE: the G3 command is a NOT_RUN placeholder that exits 3, which the lane would count as a crash |
| `firefox-product-run` | `tools/firefox-e2e/productRun.mjs` (CIB-152: the built product background in real Firefox, loopback, slow 65 s snapshot) | interactive, 20 min, `max_failures` 1 | Firefox and geckodriver binaries, `firefox-mv3` build, version MVP1.1 synced; the harness refuses an existing scratch directory, so a failed run needs `~/.cache/codebax-dispatch/firefox-product-run/scratch` removed by hand |
| `live-soft-nav` | `tools/chrome-e2e/liveSoftNav.mjs` (CIB-78/79 live run on github.com, anonymous API) | interactive, 20 min, `max_failures` 1, exit 3 refused | decision `live-github-run-approved` (never auto-registered), `CHROME_BIN`, built `chrome-mv3`. `--max-calls 18` is the per-run API budget cap; the script also stops on a larger rate-limit drop. One-shot `done_check`: `report.json` exists, has steps and no `error` (delete it to allow a new approved run) |
| `v2-reclaim-control`, `-control-keepalive` (lifecycle-matched alive control for `-keepalive`), `-normal`, `-keepalive`, `-close-during`, `-cancel` | `node tools/bench/dist/run-v2.js --mode <mode> --cycles 10` (CIB-16/CIB-20 V2 offscreen reclamation; typed harness, headless) | batch, 30 min each | `CHROME_BIN`, `CODEBAX_PYRIGHT_DIR` (a directory with `worker.js`), built bench (`pnpm --filter @codebax/bench build`). `done_check` is `test -s` on the mode's result file in `tools/bench/dist/`. Not registered: CIB-20's 100-navigation run, which does not fit one window and is not resumable |
| `cib26-cancel-measure`, `cib26-cancel-before-yield` | `env EXT_DIR=... SW_BUNDLE=... OUT_DIR=... PORT=... TLS_PORT=... node tools/chrome-e2e/tierATiming.mjs [--before-yield] cancelLoad` (CIB-26 cancel-to-ACK against the 250 ms budget; download offset 100 ms, extract offset 3000 ms, 5 repetitions; local fixture) | batch, 30 min, `max_failures` 2 | `CHROME_BIN`; `cib26-cancel-measure`: `CODEBAX_CANCEL_SW_BUNDLE` (the built `chrome-mv3` build is `EXT_DIR`); `cib26-cancel-before-yield`: `CODEBAX_CANCEL_BEFORE_YIELD_EXT` and `CODEBAX_CANCEL_BEFORE_YIELD_SW_BUNDLE` (an operator-built pre-tar-yield build, `9e9f21f6`). Ports 9371/9372 and 9373/9374 (Chrome / fixture TLS, env assignments, not `--port`). `done_check` is `test -s` on `~/.cache/codebax-dispatch/<id>/cancel-load.json`. One run is one sample, not a variance statement |
| `cib144-g2-live` | `golden/cli.mjs --layer g2 --lang typescript --port 9365` (CIB-144 live G2 on github.com `sindresorhus/ky`, about 12 of the shared 60 per hour anonymous API calls) | interactive, 20 min, `max_failures` 1 | decision `live-github-run-approved` (never auto-registered), `CHROME_BIN`, built `chrome-mv3`. One-shot: `done_check` is `test -s` on `~/.cache/codebax-dispatch/cib144-g2-live/golden-report.json` |
| `cib30-touch-ab` | `sh -c` loop over `storeQuotaRun.mjs --arm all --out <run N>.json`, six runs per slice, finished runs skipped (CIB-30 LRU-touch A/B, real Chrome for Testing, loopback only) | batch, 30 min, `max_failures` 2, PAUSED (`"paused": true`) | `CHROME_BIN`. Inserted into the lane paused, so it never starts by itself: `lane.py resume cib30-touch-ab` only after the scratchpad `ab_launcher.sh` process has exited. `done_check`: `run1.json` to `run6.json` all `outcome complete` under `~/.cache/codebax-dispatch/cib30-touch-ab/out` |
| `cib42-recovery-kill` | `tools/chrome-e2e/recoveryKillRun.mjs --out ...` (CIB-42 real-browser SIGKILL recovery, all put phases) | batch, 40 min, `max_failures` 2 | `CHROME_BIN`. `done_check`: results file `outcome complete` |
| `cib25-live-14b` | `tools/chrome-e2e/liveWrongCommit.mjs --port 9592 --max-calls 36` (CIB-25 row 14b live wrong-commit check, anonymous API) | interactive, 30 min, `max_failures` 1, exit 3 refused | decision `live-github-run-approved` (never auto-registered), `CHROME_BIN`, built `chrome-mv3` with Tier A. One-shot: `report.json` has a PASS or FAIL overall verdict |
| `gateb-v4-timing-pilot` | `gateb_v4_timing_pilot.py --reps 2 --v2-reps 10 --max-cpu-seconds 240` (CIB-58 timing only, `tools/scorer`) | batch, 10 min, `max_failures` 1 | the script file. `done_check` is `true` (one clean slice) |
| `golden-firefox-lane` | `golden/firefoxLane.mjs` (CIB-109) | n/a | UNAVAILABLE: every scenario is NOT_RUN or NOT_VERIFIED until a WebDriver card driver exists, so it exits 3 (`--plan` too); remove `unavailable_reason` then |

## 2. Data flow

```text
CAMPAIGN_STATE.json (read only)        DISPATCH-QUEUE.json (optional: deps, weight, version, blocked_by)
DISPATCH-DECISIONS.json (explicit)     DISPATCH-VERSIONS.json (explicit dev-ahead sync signal)
         |                                          |
         +--------------+---------------------------+
                        v
        tools/campaign/workloads.json  ->  dispatch.py discover  (eligible | excluded + the decision/file/variable that blocks)
                        |
          heavy        v                                   light / medium
   dispatch.py sync --apply                         dispatch.py next-tasks --slots N [--claim]
   (INSERT absent names only)                       (earliest version, priority, file order; each task judged alone)
                        v                                          v
   ~/.cache/codebax-lane/jobs.json                    worker sessions (the coordinator starts them)
   lane.py run (foreground, one runner)                          |
                        |                                          v
                        +---- lane job done / failed        marker  .claude/completions/<id>.json
                                      \\                       /
                                       v                      v
                           dispatch.py consume  (each event once, flock + one atomic write)
                             -> task/workload done, on_done successors released, claims freed
                             -> next plan: register_into_lane, next_tasks, derived campaign status
                                       |
              .claude/dispatch/state.json (ledger)      .claude/dispatch/plan.json (advisory)
                                                                   ^
              campaign_resume.py run (real launch only) writes it and names it in the resume prompt
```

## 3. Files and formats

* `tools/campaign/workloads.json` (git tracked, `schema_version` 1). Per workload: `id` (the lane job name), `argv`, `cwd`, `weight`
  (`heavy|light`, the lane's), `priority` (`interactive|batch`), `window_min`, `grace_min`, `units`, `version`, `requires_decisions`,
  `requires_files`, `requires_env`, `done_check` (argv, no shell), `on_done` (workload ids released on completion), `refused_rcs`,
  `max_failures`, optional `unavailable_reason`. Variables: `{LDM}`, `{REPO}`, `{HOME}`, `{ENV:NAME}`; the lane's `{minutes}` and
  `{units}` stay for it. `dispatch.py validate` checks the schema: unsafe names, a forbidden port (9333 9339 9340 3333 9350), a golden
  command without `--port`, a secret-looking `KEY=value` in argv (the lane stores argv in `jobs.json`), unknown or cyclic `on_done`.
* `<campaign>/DISPATCH-DECISIONS.json`: `{"decisions": {"<id>": {"status": "resolved", "resolved_by": "founder", "source": "<reference>"}}}`.
  Written by a person or the coordinator after the founder answered; `dispatch.py` never writes it. An absent record, any other status, a
  `resolved_by` other than `founder`, or a missing `source` is UNRESOLVED. A record is as trustworthy as whoever wrote it: dispatch cannot
  tell a founder answer from a forged record, so the `source` field must point at the durable founder message.
* `<campaign>/DISPATCH-QUEUE.json`: `{"tasks": [...]}` overlaid on `CAMPAIGN_STATE.json` `tasks` (same `id`). Optional fields: `weight`
  (`light|medium|heavy`, default `medium`), `version`, `deps` (task or workload ids), `blocked_by` (decision ids), `requires_synced`
  (versions), `priority` (int, lower first), `external_blocker` (text). A `DONE` status in either source is final.
* `<campaign>/DISPATCH-VERSIONS.json`: `{"MVP1.1": {"base": "MVP1.0", "synced": true}}`. The dev-ahead signal is explicit and is NOT
  derived from the `versions` map.
* `<campaign>/.claude/dispatch/state.json`: the consumed-event ledger, done ids, released successors, claims, failure counts and
  flagged watchers. `<campaign>/.claude/dispatch/watchers.json`: optional list of watcher specs (`id`, `pid`, `start`, `command`,
  `started_at`, `expires_at` or `max_wait_s`, `waits_on {kind: marker|workload|task|decision|never, id}`). The state file's
  `admission_watcher` and `.claude/admission/*/watcher.json` are read too.

## 4. Rules

* **Eligibility (workload):** not done; not `unavailable_reason`; every `requires_decisions` resolved; a successor (named in another
  workload's `on_done`) only after its predecessor's completion event; version rule; `requires_env` set; `requires_files` exist.
  `discover` lists every reason for every excluded workload, naming the decision, file or variable.
* **Version rule (dev-ahead isolation):** the current version is the first `in-progress` entry of `versions`. A task or workload of any
  other version needs `synced: true` in `DISPATCH-VERSIONS.json` (fail closed); `requires_synced` lists extra versions that must be
  synced. When no version is `in-progress`, nothing counts as dev-ahead and only an explicit unsynced record blocks (NOT_VERIFIED
  against the version-branch policy of the coding-agent-environment checkout). `next-tasks` orders by version (earliest first), then
  `priority`, then file order.
* **`next-tasks`:** selects `READY` tasks, and `WAITING_DEPENDENCY` tasks whose recorded `deps` are all done. Heavy tasks are never
  handed to a worker slot (they go through the lane). `RUNNING`, claimed (within 6 hours, no completion event), quarantined (3 failed
  worker runs), decision-blocked, dependency-blocked and version-blocked tasks are skipped with the reason; the rest are unaffected.
  Selection does not read the lane, so light work flows while a heavy slice runs.
* **`sync`:** DRY RUN unless `--apply`. It inserts only names ABSENT from the lane registry (a done, paused, failed or running job is
  `present`), under the registry flock, with `fair_start` virtual time. It never edits an existing entry, `running`, `backoff` or
  `lane.lock`, and creates no runner. A registered job whose definition differs from the registry is reported under `drift` and left
  alone.
* **Launch plan:** `campaign_resume.run` calls `dispatch.write_plan`, which first runs `consume` (the marker that triggered the launch
  has not been through it yet) and then writes `.claude/dispatch/plan.json`. The resume prompt names the plan and the exact
  `consume`, `next-tasks --claim`, `sync` and `sync --apply` commands; the loop is closed by the session running them, not by a daemon.
* **`consume`:** events are `lane-done:<job>`, `lane-failed:<job>:<last_end>` and `marker:<id>:<finished_at>` (pending and processed
  markers). Each is applied once: success marks the subject done, releases `on_done` successors, frees the claim; failure frees the claim
  and counts toward quarantine. The ledger and all effects go into ONE atomic write under flock, so a crash before it loses nothing and
  the rerun applies the event. Markers are never moved (the launcher's ledger and `campaign_resume.py consume` own them). A second
  `consume` changes nothing.
* **Campaign status (the empty-PR-queue rule):** the PR queue is deliberately not an input.
  `active` = something can run (an executable task, a running or in-flight task, an eligible workload, a live lane job).
  `complete` = every task done and every workload done or unavailable.
  `blocked_external` = nothing can run and EVERY remaining item waits on an external prerequisite (an unresolved founder decision,
  `external_blocker`, `WAITING_OPERATOR`); the reason names each prerequisite. `waiting` = everything else. Only `complete` and
  `blocked_external` are terminal, and `blocked_external` is the only one that needs a stated prerequisite.
* **Watchdog findings:** `no_expiry`, `expired`, `target_dead`, `pid_reused` (pid plus start time differ), `unverifiable_identity` and
  `no_pid` (start time missing: never assumed alive), `pgrep_f` (anti-pattern: `pgrep -f` reads other processes' command lines),
  `pgrep_f_self_match` (the pattern occurs in the watcher's own command line, so it matches itself and never ends; the `[x]yz`
  bracket trick is not a self-match), `unsatisfiable_condition`, `already_satisfied`, `unknown_target`. Verdict `OBSOLETE` for any hard
  finding, `UNVERIFIABLE` when only identity is missing. `--mark` records first-seen in the dispatch state. Nothing is signalled.

## 5. Operating procedure

```sh
cd <dedicated worktree pinned to the revision under test>   # NOT the main checkout (detached at an old revision, never edited);
                                                            # {REPO} in workloads.json resolves to it (--repo or $CODEBAX_REPO override)
python3 tools/campaign/dispatch.py validate
python3 tools/campaign/dispatch.py discover           # why each workload is eligible or not
python3 tools/campaign/dispatch.py sync               # dry run: what would be registered, drift, lint
python3 tools/campaign/dispatch.py sync --apply       # after review: register (insert only)
python3 tools/campaign/lane.py status                 # the lane runner (lane.py run) is still started by a person or a session
python3 tools/campaign/dispatch.py next-tasks --slots 3 --claim
python3 tools/campaign/dispatch.py consume            # after a marker or a lane job finished; prints the next plan
python3 tools/campaign/dispatch.py watchdog [--mark]
python3 tools/campaign/dispatch.py status
```

Global flags: `--campaign DIR` (default `$CODEBAX_CAMPAIGN_DIR` or `~/lightning-dust-mite/codebax-in-browser`), `--lane-home`, `--registry`,
`--repo`, `--decisions`, `--queue`, `--version-sync`.

* Run `sync` from a worktree that will stay: `cwd` of every registered job is resolved at registration time and the jobs write their
  output there. Jobs with `done_check: ["true"]` (every golden, `chrome-e2e-python`, `firefox-e2e`, `vitest-full`) run once per
  registration: the lane has no remove command and `consume` marks them done for good, so running them again on a new revision is a
  manual step (a new lane home, or a person editing the lane registry), not something `sync` does.
* When the founder answers a decision, record it in `DISPATCH-DECISIONS.json` (with the source), then run `sync --apply` again.
* A new completion path: a worker finishing a task runs `campaign_resume.py mark-done <campaign> <task-id> <rc>`; the marker's id (or
  its `task`/`workload` field) names the task or workload it completes.

## 6. Failure modes

| Situation | Behaviour |
|---|---|
| `dispatch.state.json` corrupt | `consume` and every state reader refuse (exit 2); the ledger is never reset. A person repairs or removes it. |
| Registry invalid | every command except `validate` exits 2 naming the problem. |
| Lane registry unreadable | read paths treat the lane as empty and report it; `sync --apply` raises and writes nothing. |
| Planning error in `campaign_resume.run` | logged as `dispatch plan not written: <type>`; the session still starts. |
| Marker for an unknown subject | recorded as consumed and ignored (listed under `ignored`). |
| Worker crashed (no marker) | the claim expires after 6 hours and the task is handed out again. |
| Task fails 3 times | quarantined (skipped with the reason) until a person clears the failure count in the state file. |

## 7. What is NOT verified

* NOT_RUN: `sync --apply` against the live lane and `dispatch.py consume` against the live campaign. The coordinator runs `sync` after
  review; nothing here registers into `~/.cache/codebax-lane`.
* NOT_VERIFIED: that the launchd launcher picks up the plan. The live copy under `.claude/hooks/` must be redeployed (F10).
* NOT_VERIFIED: the real `lane.py run` loop with the registered jobs. Fairness is tested with the lane's own `run_loop`, a fake clock,
  fake launcher and fake processes, not with real children.
* NOT_RUN: the verification-lane entries (`firefox-product-run`, `live-soft-nav`, `v2-reclaim-*`) were validated and gated by tests only;
  none of them was started, and no `sync --apply` was run. The `done_check` of `live-soft-nav` is tested against sample reports, not a real one.
* NOT_VERIFIED: that the bench `--cycles 10` and the 20-30 minute windows are right for these harnesses on the measurement host (taken from
  the harness defaults and `V2-RESULTS.md`), and that `CODEBAX_PYRIGHT_DIR` is the directory the bench expects (taken from `run-v2.ts`).
* NOT_VERIFIED: that the workload commands themselves still run on the current revisions (the registry names them; no workload was
  started). `chrome-e2e-python` needs a locally built overlay extension and SW bundle that no automated step produces.
* NOT_VERIFIED: task ids named in `deps`/`blocked_by` match the ids the founder and Jira use; the queue file is hand-maintained until
  the state file carries those fields.
* The decision record is trusted as written (section 3).
* The version rule is a conservative reading (section 4), not derived from the coding-agent-environment version-branch policy.

## 8. Shared infrastructure (proposal only; that repository was not touched)

Pieces generic enough to propose upstream to New Config Common (`~/coding-agent-environment`): the pid-plus-start-time watcher audit
(`check_watcher`, incl. the `pgrep -f` self-match detector), the exactly-once completion-event ledger (`consume`: flock plus one atomic
write), the explicit-record decision gate (`read_decisions`), and the "no stale lane done_check" lint. Repository-specific and should
stay here: `workloads.json`, the version rule, the task-queue overlay and the campaign status words.
