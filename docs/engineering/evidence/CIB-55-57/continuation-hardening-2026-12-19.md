# CIB-57 continuation hardening, 2026-12-19

Follows `continuation-verification-2026-12-18.md`. Status words: PASS, FAIL, NOT_RUN, NOT_VERIFIED, LOCAL_EQUIVALENT_PASS. Nothing here is a
real-session PASS, and nothing here is required-CI PASS unless the PR's CI says so.

## D4, the claim overwrite race: fixed, LOCAL_EQUIVALENT_PASS

- Reproduced first: `test_dispatch.py::ClaimRace` started two child processes that claimed the same task id after a common start signal. On
  the old code `claim()` returned nothing and overwrote the entry, so both believed they owned it (both tests failed).
- Fix: `dispatch.claim` decides under the existing state flock, keeps a claim younger than `CLAIM_TTL_S`, takes over a stale one, and returns
  only the ids it newly acquired. `dispatch.py next-tasks --claim` and `tick.py --claim` drop the tasks they lost.
- Not covered: the race between two tick runs that both selected before either claimed is now harmless (one loses its claim and drops the
  action), but no live two-coordinator run was made. NOT_VERIFIED live.

## What S1 to S4 now cover (local simulation only)

`tools/campaign/test_isolated_recovery.py` runs the real `tick.py`, `dispatch.py` and `campaign_resume.py` as fresh child processes against a
temporary campaign directory, a fake `gh` on PATH (read-only `pr list` calls are asserted) and a throwaway HOME. LOCAL_EQUIVALENT_PASS.

| Id | Simulated | Not shown |
|---|---|---|
| S1 | Stop check exits 2 (`eligible`) with a task startable; after `tick --claim` and a registered live wake job it exits 2 (`in_flight`) | That a live `claude` session receives the refusal and keeps working with no new human message |
| S2 | `kill -9` of a child holding a claim and the state lock: the job reads `ORPHANED_PRODUCER`, the lock is not wedged, an old claim is handed out again; a young claim is not reclaimed early | A crashed real session being relaunched unattended with no marker pending (still FAIL by reading) |
| S3 | Each step is a fresh process: claim, `mark-done`, tick consume, `campaign_resume consume`, T1 then T2, final `allow nothing_eligible` | A real reboot or logout; the LaunchAgent has `RunAtLoad` off |
| S4 | An expired watcher with a dead pid is reported OBSOLETE, recorded in `flagged`, and the stop stays refused while the PR waits on CI | Automatic re-arm: none exists, so it is detection and escalation record only (FAIL by reading) |

## Still NOT_RUN or NOT_VERIFIED

- Live isolated sessions S1 to S4 of the 2026-12-18 protocol: NOT_RUN.
- Overnight unattended run: NOT_RUN.
- Stop hook timeout 10 s versus a 90 s owner action: NOT_VERIFIED.
- D1: unchanged, fix withheld pending the owner decision; `stop_gate` behaviour was not weakened.
