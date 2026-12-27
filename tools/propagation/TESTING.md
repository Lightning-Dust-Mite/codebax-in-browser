# Running the offline propagation tests

Hosted CI (`.github/workflows/ci.yml`) does not run `tools/propagation` tests. This runner is the repo-local entrypoint:

```sh
python3 -B tools/propagation/run_offline_tests.py < /dev/null
```

It runs the release-stage evidence checks, the exact-head label gates and the fake-transport Claude adapter (all required), plus
the source-read and drift tests (`test_orchestrate`, `test_snapshot`, `test_orchestrate_drift`, `test_sync_generate`,
`test_record_stage`) when those files exist in the checkout. No model or hosted service is used and nothing is deleted (tests that
build throwaway git repositories leave them in the system temp directory).

The network guard is in process only: while the tests run, Python `socket` connects and name lookups raise. It is not an OS sandbox.
It does not restrict other I/O and does not cover subprocesses, such as the local `git` the fixture tests start.

Nothing is silently counted as passed. An absent optional module is printed as `NOT_RUN`. A skipped test is printed as `SKIPPED`.
A selected module that defines no tests is `EMPTY` and fails. A module whose tests were all skipped is `ALL_SKIPPED` and is never a
pass, even with `--allow-skips` (which only tolerates some skipped tests next to executed ones). A module name already loaded from a
different file than the selected one is `REFUSED` and fails before any of its tests run. The last line is
`RESULT <PASS|PASS_WITH_SKIPS|FAIL|SKIPPED> exit=<n> modules_selected=… modules_run=… tests=… failed=… skipped=… not_run=… missing_required=… empty=… all_skipped=… refused=…`.
`modules_selected` is the files found for this run; `modules_run` is the modules actually handed to the test runner (a `REFUSED` module is selected but not run). `PASS_WITH_SKIPS` is the exit-0 result when `--allow-skips` accepted some skipped tests.

| Exit | Meaning |
| ---- | ------- |
| 0 | everything selected ran and passed: `PASS` with no skips, or `PASS_WITH_SKIPS` when `--allow-skips` accepted some skipped tests |
| 1 | a test failed or errored (including an import error), a selected module is `EMPTY`, or a module origin is `REFUSED` |
| 2 | usage error, or a required module is missing |
| 3 | tests were skipped (partial skips can be allowed with `--allow-skips`; they are still reported) or a module was `ALL_SKIPPED` |
| 4 | an optional module is absent and `--require-all` was given |

`--list` prints the plan without running anything. The runner's own tests: `python3 -B -m unittest tools.propagation.test_run_offline_tests`.
