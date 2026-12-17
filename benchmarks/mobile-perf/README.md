# benchmarks/mobile-perf (CIB-65 harness skeleton)

Skeleton for the mobile performance, battery and thermal methodology in
`docs/discovery/mobile/measurement-plan.md` (section 11 inventory, section 12 calibration C1).
Node ESM, no dependencies, no browser.

```
node benchmarks/mobile-perf/run.mjs --profile DESKTOP_PROXY --out result.json
node benchmarks/mobile-perf/run.mjs --profile IPHONE_SAFARI --out result.json
node --test benchmarks/mobile-perf/*.test.mjs
```

Result schema `cib65-perf/1`. Status words are only `PASS`, `FAIL`, `NOT_RUN`, `NOT_VERIFIED`.

## What is measured

Only with `--profile DESKTOP_PROXY`: synthetic in-process timing of the harness itself
(clock resolution, a fixed busy-loop's P50/P95/max and jitter, non-monotonic clock count) and a
schema round-trip (serialise, parse, validate; reported as `harness_ok` / `schema_round_trip_ok` booleans, not status words). This is harness validation (calibration step C1).

## What is NOT measured

- No device performance, memory, idle CPU, network, storage, battery/energy or thermal number, ever, from this skeleton.
- No browser is launched; no extension is loaded; no desktop emulation or CPU throttling is used.
- Budgets B1-B10 (`docs/discovery/mobile/data/budgets.json`) are all `NOT_RUN`.
- The self-test numbers describe this harness on the host machine and must not be quoted as mobile evidence.

The eight device field names come from the Jira CIB-65 scope text quoted in `docs/engineering/evidence/RECON-2026-12-09/CIB-65.md`. Every budget and device field (memory, idle_cpu, network, storage, battery_energy, thermal_state,
long_tasks, worker_lifecycle) is `NOT_RUN` with an owner and a trigger: a real device or simulator run,
the CIB-63 / CIB-72 owner step. Device profile names (`IPHONE_SAFARI`, `IPAD_SAFARI`,
`ANDROID_PHONE_FIREFOX`, `ANDROID_TABLET_FIREFOX`, `LOW_RAM_DEVICE`, `MIDHIGH_DEVICE`) are device classes
from the plan (`ANDROID_TABLET_FIREFOX` is a proposed class, not in the plan priority list); naming one does not mean such a device exists (see the inventory table in the plan).
The validator checks shape only: it cannot authenticate that a `REAL_DEVICE` result came from a real device. A `PASS`/`FAIL` budget verdict is rejected by the validator unless `environment_label` is `REAL_DEVICE`,
which this skeleton never emits; on such a result PASS/FAIL must carry a finite non-negative numeric `value`.
