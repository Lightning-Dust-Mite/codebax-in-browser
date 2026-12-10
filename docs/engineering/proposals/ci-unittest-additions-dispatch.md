# Proposal: add the dispatcher tests to the campaign unittest step (CIB-57)

`.github/workflows/ci.yml` is a protected path, so this change cannot edit it. The step "Campaign continuation tests (Python)" runs only
`test_campaign_resume`:

```yaml
      - name: Campaign continuation tests (Python)
        run: |
          cd tools/campaign
          PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 -m unittest -v test_campaign_resume
```

Proposed (an owner edit in a reviewed PR):

```yaml
          PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 -m unittest -v test_campaign_resume test_lane test_dispatch test_tick
```

* `test_dispatch` is the new module (43 tests; fake clock, fake process table, tmp lane home, no real subprocess, about 0.5 s). It imports
  `FakeClock`, `FakeProcs` and `FakeLauncher` from `test_lane`, so `test_lane` must be present (it is, and is itself not in CI yet; see
  `HEAVY-LANE-SCHEDULING.md`, owner action 1).
* The tests set `CODEBAX_LANE_HOME` and patch `lane.DEFAULT_HOME` to a tmp directory; they read nothing under `~/.cache` or
  `~/lightning-dust-mite`.
* Until the workflow is edited, run locally: `cd tools/campaign && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 -m unittest -v test_campaign_resume test_lane test_dispatch`.

* Update 2026-12-09 (live-path audit): `test_tick` (the `tick.py` tests) joins the list. The two modules were unit-tested only on a developer
  machine and never in CI, which is how a queue-file shape mismatch survived (see `DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md`).

* Update 2026-12-10 (premature-stop root cause, CIB-55/CIB-57): `test_stop_gate` (the facts-based stop check, 20 tests) joins the list:
  `... unittest -v test_campaign_resume test_lane test_dispatch test_tick test_stop_gate`.
