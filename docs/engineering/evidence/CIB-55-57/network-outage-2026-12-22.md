# CIB-57 child-process network interruption (hermetic) — 2026-12-22

Status: LOCAL_EQUIVALENT_PASS. This is a simulated outage, not a real uplink drop, and not a live overnight run.

## What was NOT_RUN before

The executor's recovery was shown for a killed launcher, a simulated reboot, a missed deadline and a lost watcher. The case "the run child
loses its network mid-run" was only exercised with mocked `gh`/`git` callables (`test_workload_watch`, `test_tick`), never with a real child
process whose own connection fails.

## What is covered now (`tools/campaign/test_executor_recovery.py::NetworkOutage`)

The run child is a real subprocess started by the real `workload_executor.py`. While a flag file exists in the throwaway HOME the child does a real
`connect()` to a loopback port the test bound and closed, so the local kernel returns `ECONNREFUSED` (asserted), then half-writes its artifact and
exits 1. Nothing leaves the machine; no interface, route, DNS, firewall or proxy is changed; the outage exists only inside the test's child.

1. Transient drop: the half-written artifact is moved to `quarantine/` (never deleted, partial JSON asserted), the failure is counted, the run is
   repeated once the network is back, runs never overlap, all three valid runs finish, one `done` marker.
2. Outage longer than the failure budget (`max_failures=2`): exactly two bounded attempts (no retry storm), no partial file counted as a result,
   state `FAILED` with `attention=failed`, exactly one wake marker (relaunch during the outage is quiet and does not add attempts); after the
   network returns `renew` then `run` finishes with three valid runs and state `DONE`.

## Commands and results

- `cd tools/campaign && python3 -m unittest test_executor_recovery.NetworkOutage -v`: 2 tests, OK (repeated 3 more times, no flake).
- `python3 -m unittest discover -p 'test_*.py'` in `tools/campaign`: 628 tests, OK.
- `uvx ruff check` and `ruff format --check` on the file: clean. `uvx pyright` on the file: 0 errors.

## Still NOT_RUN

A real network drop on a live host, a real reboot, launchd, a real session woken by the marker, an overnight run.
