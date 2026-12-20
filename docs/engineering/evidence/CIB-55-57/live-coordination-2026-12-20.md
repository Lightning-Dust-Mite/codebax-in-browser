# CIB-57 live host coordination, durable executor and recovery, 2026-12-20

Follows `continuation-hardening-2026-12-19.md`. Status words: PASS, FAIL, NOT_RUN, NOT_VERIFIED, LOCAL_EQUIVALENT_PASS. Nothing here is a
live overnight result, and nothing is required-CI PASS for the new tests: hosted CI runs only `test_campaign_resume` for `tools/campaign`
(plus ruff check, ruff format check and pyright over the tree). Every behaviour below was exercised against fakes: a fake admission
checker, a Python stand-in for the A/B run, fake `ioreg`, `docker` and `gh`, a throwaway HOME and campaign directory.

## Changes (pull requests against `mvp-1.1`)

| Item | Change | State at writing |
|---|---|---|
| 1 | `host_guard.py`: host and resource identity gate wired into tick, reclaim, lane, dispatch (#774) | merged |
| D1 | A draft PR no longer owns its task (#775) | merged |
| 2 | `workload_executor.py`, `workload_watch.py`, `backoff.py`, the `cib30-touch-ab` spec, launchd template, tick and stop_gate wiring (#776) | open, hosted CI green |
| g | `dispatch.recover_claims`: expired and lost-marker claim recovery, run by tick | this change |

## 1. Host identity before host-local acts: LOCAL_EQUIVALENT_PASS

`HostGuard` requires a readable IOPlatformUUID (a hostname never acknowledges), pins the first verified host and its architecture in the lane
home and refuses a different machine or architecture; Docker needs a local endpoint with a pinned daemon id. A refusal is `NOT_ACKNOWLEDGED`,
the host-local act is skipped, and the reason is recorded once in `host-guard.jsonl`. The gated acts and their exit codes are the table in
`docs/engineering/HOST-AWARE-COORDINATION.md`. Child-process tests (`S5HostGuard`) show the pin, a second "machine", an unreadable identity
that recovers, the refusals of `reclaim.py`, `lane.py run` and `dispatch.py sync --apply`, and a `docker` shim that is not called when the
host is not acknowledged. NOT_VERIFIED live: nothing was run on the real campaign directory; the first live run pins whichever machine runs
it. Not gated on purpose: `lane.py add/pause/resume` (operator commands), `stop_gate`'s read-only admission query, taking a task claim (only claim RECOVERY, which judges local pids, is gated, see (g)).

## 2. Durable single-owner executor and watcher: LOCAL_EQUIVALENT_PASS

Properties pinned by tests (unit tests in `test_workload_executor`, `test_workload_watch`; real child processes in `test_executor_recovery`):

- one owner (lock = pid + process start + boot token); a second launcher exits 75; a dead holder, a reused pid and a lock from an earlier boot
  are stale; it refuses (78, marker) while the legacy launcher process, a node run of `storeQuotaRun.mjs`, a Chrome with the harness's own
  signature (`--remote-debugging-port` and a temp `--user-data-dir` named `cbx-quota-profile-*`) that is not its own child, or an unpaused
  lane job exists. Matching is by argv shape (interpreter plus first script word), never a substring: an idle Chrome with a default
  profile, an editor or a grep that mentions the name never blocks (fix of a host-dependent flake, 2026-12-21);
- a run starts only after two consecutive ADMITs; a regression between them starts nothing; a disk-gate refusal mid-run aborts the run and
  quarantines its partial output, any other mid-run refusal is recorded and the run continues (decision documented in the module);
- resume at the lowest missing VALID run; invalid, truncated, incomplete and arm-missing files are moved to `quarantine/`, byte-identical;
- deadline expiry is recorded durably (`DEADLINE_EXPIRED`), writes one marker that the stop gate counts, shows as an `executor_attention` next
  action until `renew`, and repeats nothing on relaunch; renewal resumes the workload to completion;
- a surviving child of a killed executor is waited for, never overlapped; a reboot (lock and child from another boot) is detected;
- the watcher notifies each distinct event once (persisted keys, so a restart or re-arm repeats nothing), nothing for unchanged state;
  `gh` and `git` failures are retried with backoff and then skipped without losing the baseline; a killed watcher is re-armed by tick.

Not shown (NOT_RUN): a live A/B run with the executor, a real reboot, launchd installation of the template, a real Claude session being
woken by the marker and renewing, the stop hook's 10 s timeout against the extra tick work. Mid-run abort on the disk gate is a policy chosen
here, not verified against a real heavy run's effect on free disk.

### Cutover (a person, after review)

1. Choose `out_dir` in `executors/cib30-touch-ab.json` (the legacy data directory, to continue it; the executor validates and quarantines).
2. Retire `ab_launcher.sh` deliberately (the executor refuses while it runs); keep the lane job `cib30-touch-ab` paused.
3. Fill and bootstrap `docs/engineering/launchd/com.codebax.workload-executor.plist.template`.
4. Side effect for the coordinator: the live `quiet_watch.sh` exits by design when a non-draft PR opens or mvp-1.1 moves, so each of these
   pull requests ends it once; it must be re-armed (or replaced by the executor's watcher).

## D1 and (g): LOCAL_EQUIVALENT_PASS

- D1: merged as #775 on the coordinator's relayed instruction (no durable founder record). Behaviour change: a draft-only WAITING_DEPENDENCY,
  DEFERRED or dependency-cycle task now yields `ALLOW nothing_eligible` instead of `BLOCK in_flight`; a READY task held only by a draft is no
  longer claimed by it. `stop_gate.py` is not a protected path and was not touched by that change.
- (g) expired claims and lost markers: before, a claim whose worker died without a marker hid the task for `CLAIM_TTL_S` (6 h) and was never
  recorded. Now tick frees it at once (LOST_MARKER, one failure counted toward the existing quarantine) or records and frees an expired one
  (CLAIM_EXPIRED, no failure), each once under `flagged` as `claim:<id>`. A job record older than the claim never condemns a re-offered task
  (found by `S6ClaimRecovery` before the fix: the corpse of the previous attempt re-triggered recovery on every tick).
  Recovery judges local pids, so it is host-gated: tick skips it (warning) on a host `host_guard` does not acknowledge, and
  `dispatch.py recover-claims` is report-only unless `--apply`, which is refused (exit 3) on such a host; on an unacknowledged machine every
  live claim would otherwise read as dead. The judgement is made inside the state lock from the current marker and job files; a job record
  without a numeric `started` never counts; a late marker for an already-recovered loss is not a second failure. Limits: the registered
  pid must be the worker itself (a wrapper that exits early frees the claim while the worker runs), and a worker that never registers a
  job is bounded only by CLAIM_TTL_S (re-offered every 6 h, no failure count).
  Late markers: every recovered claim keeps a window (claimed_at to the re-offer, last 8 per task) in its `flagged` entry. A failed marker
  finishing inside an unused LOST_MARKER window is discounted once and uses the window up, so a worker whose loss was already counted is
  not counted again, whatever number of losses came in between. A marker with no usable `finished_at` takes the most recent open window
  (the tradeoff is deliberate: under-counting is bounded by the number of lost workers, a premature quarantine needs a human). A genuine
  failure of a manual rerun outside `claim()` that finishes inside an open window is discounted as well. A marker that finished before the
  current claim never frees that claim.

## Commands and results

`cd tools/campaign && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 -m unittest discover -s . -p 'test_*.py' -q`: exit 0; 483 tests at the
base (#770), 528 after #774, 486 after #775 alone, 586 with #776 merged on both, 540 at the head of the claim-recovery change.
`ruff check .` and `ruff format --check tools/scorer tools/campaign` (ruff 0.14.10): exit 0. pyright 1.1.414: NOT_RUN locally (it needs an npm
download); hosted CI ran it and caught four typing errors in the #774 tests, fixed in that PR.

## Needed protected-path changes (not made)

- `.github/workflows/ci.yml`, step "Campaign continuation tests (Python)": run `python3 -m unittest -v` over every `test_*.py` in
  `tools/campaign` (for example `python3 -m unittest discover -s . -p 'test_*.py'`). Until then none of the tests above run in hosted CI.
