# CIB-57 child-process network interruption (hermetic) — 2026-12-22

Status: LOCAL_EQUIVALENT_PASS. This is a simulated outage, not a real uplink drop, and not a live overnight run.

## What was NOT_RUN before

The executor's recovery was shown for a killed launcher, a simulated reboot, a missed deadline and a lost watcher. The case "the run child
loses its network mid-run" was only exercised with mocked `gh`/`git` callables (`test_workload_watch`, `test_tick`), never with a real child
process whose own connection fails.

## What is covered now (`tools/campaign/test_executor_recovery.py::NetworkOutage`)

The run child is a real subprocess started by the real `workload_executor.py`. While a flag file exists in the throwaway HOME the child does a real
`connect()` to a loopback port that the test keeps bound but never listens on until cleanup (no port-reuse race). That connect cannot succeed and
never leaves the machine: on this macOS host the kernel drops it, so the child's 0.5 s timeout fires (ETIMEDOUT/"timeout"); Linux would refuse it
(ECONNREFUSED). The test accepts either. The child then half-writes its artifact and exits 1. No interface, route, DNS, firewall or proxy is
changed; the outage exists only inside the test's child.

Every attempt, failed or not, writes one unique start/end pair (keyed by its pid) to `net-intervals.log`, including the failure path. The tests
assert exactly one start and one end per attempt, that the attempt count equals the attempt log, `start <= end`, and that no attempt starts before
the previous one ended. (The first revision, 4cf7dbc6, reused the `runs.log` intervals, which the failing path never wrote, so refused attempts
were not covered; found by independent review.)

1. Transient drop: the half-written artifact is moved to `quarantine/` (never deleted, partial JSON asserted), the failure is counted, the run is
   repeated once the network is back, all attempts (failed ones plus the three valid runs) are paired and never overlap, and there is one `done`
   marker.
2. Outage longer than the failure budget (`max_failures=2`): exactly two bounded, paired, non-overlapping attempts (no retry storm), no partial
   file counted as a result, state `FAILED` with `attention=failed`, exactly one wake marker (a relaunch during the outage is quiet and adds no
   attempt); after the network returns `renew` then `run` finishes: five paired non-overlapping attempts in total, three valid runs, state `DONE`.

## Commands and results

- `cd tools/campaign && python3 -m unittest test_executor_recovery.NetworkOutage -v`: 2 tests, OK (repeated 3 more times, no flake).
- `python3 -m unittest discover -p 'test_*.py'` in `tools/campaign`: 628 tests, OK.
- `uvx ruff check` and `ruff format --check` on the file: clean. `uvx pyright` on the file: 0 errors.

## Still NOT_RUN

A real network drop on a live host, a real reboot, launchd, a real session woken by the marker, an overnight run.
