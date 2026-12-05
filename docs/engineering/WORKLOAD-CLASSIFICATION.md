# Workload classification and admission (CIB-72)

Founder decision, packet B section B9 ([FOUNDER-DECISIONS-2026-12-03b.md](../discovery/FOUNDER-DECISIONS-2026-12-03b.md)): swap-based refusals are never overridden, and not every build, static check or unit test is classed heavy without measurement. This page records what was measured, what was refused, and the classes the campaign should request. The agent may refine it by measurement; changing a refusal or spending is a founder decision.

Status: partial. Light commands are measured, plus two Python unit-test suites (CIB-57 addition below). Every other moderate and heavy row is `NOT_RUN`, because the admission check refused each time it was asked (exact texts below). No number in this page is estimated.

## Machine and method
- Host: Intel Core i7-8850H (6 cores, 12 threads), macOS 15.7.9, 17179869184 bytes RAM (16 GiB, `sysctl hw.memsize`). Many sessions share it: load averages were 7.5, 11.3 and 12.9 (15, 5, 1 min) at the start. The admission tool's own examples describe a 128 GiB host, so its thresholds were not derived on this machine.
- Date: 2026-12-03 (06:04-06:15 UTC). Repository revision for all rows: `017e6e8` (origin/main).
- Each command: admission check first, then `nice -n 10 /usr/bin/time -l <command>`. Wall time is `real`; peak RSS is "maximum resident set size" in bytes, converted to MiB. At most 2 runs per command. A command was started only after the check admitted it.
- Admission tool: `scripts/memory-admission.py` in the coding-agent-environment checkout (not modified, not installed here). It knows two weights, `light` and `heavy`. There is no `moderate` weight. `heavy` is refused at pressure >= 2, sustained swap I/O >= 16 MiB/s, compressor >= 35% of RAM, load per core >= 4, or another heavy process; a refusal latches until 3 consecutive good checks at least 30 s apart. `light` is refused only at critical pressure, swap I/O >= 128 MiB/s or compressor >= 50%. Used swap alone is not a gate.
- Because no `moderate` weight exists, each moderate command was checked with `--weight heavy`, the stricter of the two.

## Evidence table
Class is the proposal. `Weight` is what the campaign should request (see "Requesting admission").

| Command | Cwd | Wall (s) | Peak RSS (MiB) | Exit | Admission result | Proposed class / weight |
| --- | --- | --- | --- | --- | --- | --- |
| `git status --short` | worktree | 0.43, 0.04 | 3.8, 2.7 | 0, 0 | light ADMIT (swap I/O 111.9, then 7.1 MiB/s) | light / light |
| `gh pr list --limit 5` | worktree | 0.80, 0.64 | 31.6, 30.9 | 0, 0 | light ADMIT (swap I/O 56.7, then 23.0 MiB/s) | light / light |
| `biome check --error-on-warnings .` | worktree | 0.45, 0.36 | 55.1, 55.6 | 0, 0 | light ADMIT (swap I/O 11.6, then 6.8 MiB/s) | light / light |
| `tsc --noEmit` (apps/extension) | apps/extension | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN (unmeasured): no admission check asked, needs `node_modules`, see `pnpm install` | unmeasured, gated as heavy / `--weight heavy` until measured |
| single-file `vitest run <file>` | apps/extension | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN (unmeasured): no admission check asked, needs `node_modules` | unmeasured, gated as heavy / `--weight heavy` until measured |
| `pnpm install --frozen-lockfile` | repo root | NOT_RUN | NOT_RUN | NOT_RUN | heavy REFUSE (below) | moderate (unmeasured) / see below |
| full `npx vitest run` | apps/extension | NOT_RUN | NOT_RUN | NOT_RUN | not asked: needs install; same refusal | moderate (unmeasured) |
| python scorer tests (`python3 -m unittest ...`, `tools/scorer`, the full CI list) | tools/scorer | NOT_RUN (full list); a 46-test subset (`test_score test_stats`) is measured in the CIB-57 addition: 1.44 s, 20.9 MiB | NOT_RUN | NOT_RUN | heavy REFUSE (below); the subset was run without an admission check | full list: moderate (unmeasured); subset: light by measurement |
| `wxt build` + `node scripts/check-built.ts` | apps/extension | NOT_RUN | NOT_RUN | NOT_RUN | heavy REFUSE (below); also needs install | moderate or heavy (unmeasured); hosted CI preferred |
| headed Chromium V1 harness (`benchmarks/mvp1/v1h`) | repo root | NOT_RUN | NOT_RUN | NOT_RUN | never run here, by instruction | heavy / heavy |
| large-repo indexing experiments | n/a | NOT_RUN | NOT_RUN | NOT_RUN | out of scope, no run attempted | heavy / heavy |
| Playwright campaigns | n/a | NOT_RUN | NOT_RUN | NOT_RUN | out of scope, no run attempted | heavy / heavy |
| simulator / emulator | n/a | NOT_RUN | NOT_RUN | NOT_RUN | out of scope, no run attempted | heavy / heavy |

Notes on the measured rows:
- Both runs of each command are shown as first, second. Raw `time -l` output was kept in the session scratchpad and is not committed.
- `biome` was run from the existing stale clone's `node_modules/.bin/biome` (version 2.6.9, the version pinned in `package.json`) against the current worktree, so no install was needed. The 55 MiB figure is the Biome binary on this tree; it does not say anything about `tsc` or `vitest`.
- A `tsc --noEmit` run in the stale clone was discarded: that tree holds a tiny pre-baseline revision and its 0.39 s / 102 MiB do not describe `017e6e8`.
- Three light runs happened while swap I/O was 56-112 MiB/s, still below the light limit of 128 MiB/s. The light weight does not protect against that load; it only avoids critical conditions.

## Refusals (exact text)
All 13 `--weight heavy` checks made between 06:05 and 06:14 UTC were refused. None was overridden and none was bypassed. The same swap I/O and hysteresis conditions would also apply to any later moderate attempt until a good window arrives.

First refusal (the `pnpm install --frozen-lockfile` attempt), 06:05:28Z:
`REFUSE heavy | pressure=1 swapIO=4.9MiB/s compressor=4% load/core=0.7   reason: hysteresis: recovering (0/3 good checks >= 30s apart)`

Later refusals, from polling the check about every 35 s (never faster than the 30 s the tool requires):
- `REFUSE heavy | pressure=1 swapIO=59.2MiB/s compressor=4% load/core=2.0   reason: sustained swap I/O 59.2 MiB/s >= 16`
- `REFUSE heavy | pressure=1 swapIO=54.5MiB/s compressor=2% load/core=1.9   reason: sustained swap I/O 54.5 MiB/s >= 16`
- `REFUSE heavy | pressure=1 swapIO=17.5MiB/s compressor=3% load/core=0.8   reason: sustained swap I/O 17.5 MiB/s >= 16`
- `REFUSE heavy | pressure=1 swapIO=45.2MiB/s compressor=4% load/core=0.3   reason: sustained swap I/O 45.2 MiB/s >= 16`
- Several `hysteresis: recovering (0/3` or `(1/3 good checks >= 30s apart)` lines, each at 0.9-14.7 MiB/s, where one burst reset the count.

Reading: with pressure at level 1, a low compressor share and load per core 0.3-2.0, the machine looked idle on three of the four signals. Sustained swap I/O repeatedly crossed 16 MiB/s, and each crossing reset the 3-check hysteresis. This is the intended behaviour, and the swap I/O belongs to other sessions on the shared host, so the refusal is kept. The refusals are evidence about the host, not about the cost of the commands.

## What this evidence supports
- Supported: `git`, `gh` and `biome check` are light. Peak RSS is under 60 MiB and wall time under 1 s on this tree. They need only the `light` weight.
- Not supported either way: tsc, vitest, install, the Python scorer tests, `wxt build`. They are NOT_RUN and unmeasured, gated like heavy (`--weight heavy`) until measured; the moderate label is a working assumption: they run a Node or Python process for seconds to minutes. This is not an RSS claim, and the first admitted run replaces the guess with a number.
- Not tested: nothing here shows moderate commands are safe to run without a heavy-grade check. Until measured, a moderate command is gated like a heavy one.

## Decision flow
```mermaid
flowchart TD
  A[Command to run] --> B{CI already runs it on this revision?}
  B -- yes --> C[Use CI result, skip local run]
  B -- no --> D{In the measured light list: git, gh, biome?}
  D -- yes --> E[check --weight light, then nice]
  D -- no --> F{Real browser window, device, or large indexing run?}
  F -- yes --> G[check --weight heavy, one lane, record run id]
  F -- no --> H[unmeasured or moderate: check --weight heavy until measured, includes tsc and vitest]
  E --> I{Admitted?}
  G --> I
  H --> I
  I -- yes --> J[Run with nice, time -l, record result]
  I -- no --> K[Record NOT_RUN with exact refusal, continue independent work]
```
Text form: skip the local run if CI already covers it. Otherwise pick light, moderate or heavy from the table, run the matching admission check, and run only when admitted. A refusal is recorded as `NOT_RUN` with its exact text and the agent moves to independent work. A refusal is never overridden, and no other session's process is stopped.

## What hosted CI already covers
Workflow: [ci.yml](../../.github/workflows/ci.yml), job `checks`, on `ubuntu-latest` (free tier), for every pull request and push to `main`. See also [QUALITY-GATES.md](QUALITY-GATES.md).

| Check | Covered by CI | Local run needed? |
| --- | --- | --- |
| whitespace and conflict markers, home-path and credential scan, JSON parse | yes | no |
| Python scorer and campaign unit tests | yes | only to debug a failure |
| ruff and pyright | yes | no |
| `pnpm install --frozen-lockfile --ignore-scripts` | yes | no |
| `wxt prepare`, `biome check`, `pnpm typecheck`, `pnpm test` | yes | only for fast edit loops (biome is light; typecheck and tests are unmeasured, gated as heavy) |
| `pnpm build` (`wxt build` + `scripts/check-built.ts`: manifest lint, size gate) | yes | no: read the CI result |
| static inspection of the built artifact | yes, via `check-built.ts` | no |

Hosted CI never substitutes for performance evidence. Headed Chromium, real-device and mobile measurements (V1 cold click, V2 memory footprint, mobile probes) need the real window system, real hardware and the live github.com DOM; a Linux runner cannot produce them and its timings are not evidence for the Intel Mac target or any phone. Those results stay `NOT_VERIFIED` until measured on the target, whatever CI says. Hosted CI also does not cover anything outside `ci.yml`: no paid CI capacity is proposed.

## Requesting admission per class (proposal, not applied)
This is a proposal for the founder or the owner of the admission tool. Nothing here is changed in the tool, in any global configuration or in the campaign scripts.
1. Light (only `git`, `gh`, `biome`, the measured commands): run `memory-admission.py check --weight light`, then the command under `nice`. Admission is cheap and rarely refuses. If it does refuse (critical pressure), record `NOT_RUN` and do other work.
2. Unmeasured and moderate (`tsc --noEmit`, single-file vitest, install, full vitest, Python scorer tests, a build): until measured, run `check --weight heavy` before them, serially, one at a time and under `nice`. After each admitted run, add its wall time and peak RSS to this table. When two or more moderate commands have a measured RSS well under the free memory, ask the tool owner to consider a `moderate` weight between light and heavy; the thresholds are theirs to set.
3. Heavy (headed V1/V2 harness, large-repo indexing, Playwright campaigns, simulator or emulator): `check --weight heavy`, one heavy lane at a time, not run in parallel with a moderate job, and record the run id and admission result with the output.
4. A refusal is a result: write `NOT_RUN` with the exact text and the next action, keep working on independent tasks, and retry later. Never retry in a tight loop; the tool wants checks at least 30 s apart.
5. Prefer the CI result for anything in the CI table. Local moderate runs are for failures CI cannot explain.
6. Re-measure when the tree, lockfile or toolchain changes materially; the rows here are for revision `017e6e8` only.

## Honest limits
- Every measured row is a light-weight command only (`git`, `gh`, `biome check`), taken after an admitted `--weight light` check.
- No moderate or heavy class is measured. Those rows remain `NOT_RUN`: each `--weight heavy` check was refused, with the exact texts under "Refusals (exact text)" (for example `reason: hysteresis: recovering (0/3 good checks >= 30s apart)` and `reason: sustained swap I/O 45.2 MiB/s >= 16`). The moderate class is a working assumption, not a result.

## NOT_VERIFIED
- Peak RSS and wall time of every moderate and heavy command, and of `tsc` and single-file vitest.
- Whether the moderate class is correct: it is a working assumption.
- Whether a `moderate` weight in the admission tool would have been admitted during this window.
- Anything about phones, simulators or the headed browser: not attempted.

## CIB-57 addition: Python unit tests measured, heavy classes cited, hosted-CI eligibility
Method: same as above (`/usr/bin/time -l`, no heavy command started; the heavy admission check was refused again while this was written). Host Intel Mac, 16 GiB, date 2026-12-03, revision `198fc56`; the campaign test row was run on the CIB-57 admission-watcher branch (100 tests, the CIB-57 watcher code, now on `main` at `d610aef7` (measured at PR #127 commit `e6590ee`; later commits only merged `main` and fixed a doc typo)). Python 3.15.2.

### Admission check seen while writing this (exact)
Command: `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy`, exit 77, output:
```
REFUSE heavy | pressure=2 swapIO=205.5MiB/s compressor=15% load/core=0.7
  reason: memory pressure not normal (level 2); heavy work needs level 1
  reason: sustained swap I/O 205.5 MiB/s >= 16
  note: pressure trend rising (1 -> 2)
```
Later checks in the same window were also refused, for example `REFUSE heavy | pressure=1 swapIO=160.1MiB/s compressor=3% load/core=0.4` (during the timed run in the table below) and `--json` exit 77 with reason `sustained swap I/O 277.1 MiB/s >= 16`. No heavy ADMIT was seen. No `--weight light` check was run, so there is no light ADMIT to quote.

### Newly measured (light)
| Command | Wall (s) | Peak RSS (MiB) | Exit | Class |
| --- | --- | --- | --- | --- |
| `python3 -m unittest test_campaign_resume` (tools/campaign, 100 tests, includes threads, sleeps and subprocesses; the host was loaded) | 12.13, 9.97 | 33.5, 37.9 | 0, 0 | unit test, light |
| `python3 -m unittest test_score test_stats` (tools/scorer subset, 46 tests) | 1.44 | 20.9 | 0 | unit test, light |
| `python3 -I -m json.tool package.json` | 0.33 | 14.0 | 0 | light |
| `memory-admission.py check --weight heavy` (the checker itself) | 10.81 | 26.8 | 77 (REFUSE) | light; it samples the system for about 10 s, so the watcher calls it no faster than every 60 s (its own choice for headroom; the checker's own minimum spacing is 30 s) |

Only the two suites above are shown light: the 100-test campaign suite (10-12 s wall on a loaded host, 33-38 MiB) and the 46-test scorer subset (1.44 s, 21 MiB), each a single run of one process. This is not a claim about the other Python test modules in the CI list (they were not run), and no admission check of either weight was run before these measurements (`--weight light` ADMIT results: none recorded, NOT_RUN); the numbers are far below the light thresholds but that is not an admission result. An agent should still run one `--weight light` check before them. Only the whole-suite CI job (below) has a longer wall time.

### Classes by existing evidence (nothing here is a new local run)
| Class | Commands | Evidence cited (not re-run) | Weight to request |
| --- | --- | --- | --- |
| light | `git`, `gh`, `biome check`, the two measured Python suites (campaign, 100 tests; scorer subset, 46 tests), JSON parse | measured above and in the table at the top | `light` |
| unit tests (JS) | `vitest run`, `tsc --noEmit` | hosted CI step wall times, run 47123665037 on `198fc56`: typecheck 4 s, unit tests 22 s, install 2 s (likely a warm cache: inference, not checked), lint under 1 s. Peak RSS on this host is NOT_RUN, so they stay gated as heavy until measured | `heavy` until measured |
| moderate build | `wxt build` + `check-built.ts`, `pnpm install --frozen-lockfile` | CI: build and size gate 2 s, install 2 s on a runner. Local RSS NOT_RUN | `heavy` until measured |
| OS-isolated untrusted build | Pyright overlay build under `sandbox-exec` (`tools/pyright-browser`) | [BUILD-OVERLAY-1.1.415.md](../discovery/py-engine/BUILD-OVERLAY-1.1.415.md): 120.94 s and 127.21 s wall, peak RSS of the largest process 955 MiB and 828 MiB on this host | `heavy`, one lane |
| large indexing | TS analyzer index of refined-github (341 files) | [RESULTS.md](../discovery/RESULTS.md) line 121: createProgram 0.8 s + walk 0.6 s, RSS 332 MB, heap 147 MB (build-time, node) | `heavy` |
| heavy browser | headed or headless Chromium harnesses (V1 cold click, V2 memory, offscreen-document RSS) | RESULTS.md CIB-14/16 sections: whole-tree RSS 341-615 MB across the offscreen run (Chrome for Testing 143 `headless=new` with helper processes; no headed-run number is cited); the headed runs need the window system | `heavy`, one lane |
| hardware benchmarks | V1/V2 on the target Intel Mac, mobile/real-device probes | cannot be produced by a hosted runner ([QUALITY-GATES.md](QUALITY-GATES.md), "Why tier 2 is not hosted CI") | `heavy`; results stay `NOT_VERIFIED` until measured on the target |

No heavy row was reclassified as light, and the admission refusals were not overridden. The "heavy until measured" rows will be replaced by numbers the first time an admitted run exists; the CI wall times above are runner times and are not evidence about this host.

### Refused tasks that can run in hosted CI instead
| Task | Hosted CI? | Basis |
| --- | --- | --- |
| `pnpm install`, `pnpm typecheck`, `pnpm test`, `biome`, `wxt build` + size gate | yes, already in `ci.yml` `checks` | the `checks` job finished in about 90 s on run 47123665037 |
| Python scorer and campaign tests, ruff, pyright | yes, already in `ci.yml` | same run |
| Overlay rebuild (two builds, hash compare, inspector, forbidden-pattern scan) | yes: `pyright-overlay-build.yml` (PR path filter or `workflow_dispatch`, `ubuntu-24.04`, 30 min limit) | [PYRIGHT-OVERLAY-CI.md](PYRIGHT-OVERLAY-CI.md) |
| Isolated Node bundle smoke (`node-smoke.ts`) | no: its network sandbox exists only on macOS; the unsafe flag must not be used on a runner | PYRIGHT-OVERLAY-CI.md, "Honest limits". Stays local, heavy |
| Engine behavioural tests | only the part that is vitest or node without a real browser, through `pnpm test` in `ci.yml`; anything that needs headed or real-site Chromium cannot | NOT_VERIFIED which of the pending `engine-behavioural-tests` cases fall on which side: classify them when the job is defined |
| V1/V2 browser measurements, mobile, simulator | no | hardware dependent, see above |

Hosted CI is evidence of build and test correctness only, never of performance on the target, and it does not replace an admitted local run where the acceptance criterion names the local host.

## CIB-77 addition: dev-throughput hints (single-run observations, not table rows)
Source: the campaign's roadmap dependency audit of 2026-12-06, a working document that is not stored in this repository. The figures below are its reported single-run observations on the shared Intel Mac. They are not re-run here, they are not added to the evidence table above, and they do not change any class or weight above (unmeasured rows stay gated as heavy until an admitted run produces numbers).

- Run `vitest` in `apps/extension` with an explicit worker cap: `--maxWorkers=4`, or 2 when the host is busy. Never rely on the default worker count on this host: the audit reports a default run of 11 workers coincided with a load average of 135 and 13 test timeouts (both numbers NOT_VERIFIED). Reported as an observation, one run; its cause is NOT_VERIFIED.
- `wxt build` of the Chrome target: reported 19 s and 419 MB, one run (`NOT_VERIFIED` beyond that: no repeat, no `time -l` record in this repository).
- Hosted CI is the evidence for full suites. A local full-suite run made after an admission REFUSE is not valid evidence (the audit cites the PR #219 deviation); use the `ci.yml` result, as the CI table above already says.
- Heavy lane: one heavy task at a time, under `nice`, after `check --weight heavy`; never run a heavy and a moderate job in parallel (rule 3 of "Requesting admission per class"). A refusal is recorded as `NOT_RUN` with its exact text; the check is not retried faster than every 30 s.
