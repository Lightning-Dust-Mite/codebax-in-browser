# Running the offline propagation tests

Hosted CI (`.github/workflows/ci.yml`) does not run `tools/propagation` tests. This runner is the repo-local entrypoint:

```sh
python3 -B tools/propagation/run_offline_tests.py < /dev/null
```

It runs the release-stage evidence checks, the exact-head label gates and the fake-transport Claude adapter (all required), plus
the source-read and drift tests (`test_orchestrate`, `test_snapshot`, `test_orchestrate_drift`, `test_sync_generate`,
`test_record_stage`) when those files exist in the checkout. Network connects and name lookups raise while the tests run, nothing is
deleted (tests that build throwaway git repositories leave them in the system temp directory), and no model or hosted service is used.

Nothing is silently counted as passed. An absent optional module is printed as `NOT_RUN`, a skipped test is printed as `SKIPPED`, and
the last line is `RESULT <PASS|FAIL|SKIPPED> exit=<n> modules_run=… tests=… failed=… skipped=… not_run=… missing_required=…`.

| Exit | Meaning |
| ---- | ------- |
| 0 | everything selected ran and passed, no skips |
| 1 | a test failed or errored, including an import error |
| 2 | usage error, or a required module is missing |
| 3 | tests were skipped (override with `--allow-skips`; skips are still reported) |
| 4 | an optional module is absent and `--require-all` was given |

`--list` prints the plan without running anything. The runner's own tests: `python3 -B -m unittest tools.propagation.test_run_offline_tests`.
