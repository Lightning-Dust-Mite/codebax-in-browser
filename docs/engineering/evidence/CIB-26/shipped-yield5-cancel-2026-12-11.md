# CIB-26 cancel latency re-measured on the shipped 5 ms yield tree, 2026-12-11

Scope: PR #565 (`EXTRACT_YIELD_MS` 25 to 5 in `apps/extension/src/tar.ts`) merged into `mvp-1.1` as merge commit `059fce350e843efb78e8d6b805e415705197e52b`. PR #565 listed "the effect on the shipped tree" as NOT_VERIFIED. This note records a rebuild of exactly that merge commit and a re-run of the cancelLoad harness (`tools/chrome-e2e/cancelLoad.mjs`, `tierATiming.mjs cancelLoad`, same harness worktree and parameters as the experiment jobs). No product, harness or lane code was changed. No ticket-level verdict is given; CIB-26 stays open.

Acceptance wording (Jira CIB-26): "cancel <=250 ms ack". The harness metric `dueToAckMs` is the timer due time until the content script saw the reply to `indexCancel` (a cancel-to-ack time, not cancel-to-stopped).

## 1. Setup

| Item | Value |
|---|---|
| Tree | `origin/mvp-1.1` at `059fce35` (detached worktree `cbx-ext-yield5`); `EXTRACT_YIELD_MS = 5` confirmed in `apps/extension/src/tar.ts:113` |
| Build | `pnpm install --frozen-lockfile`, then `pnpm build` in `apps/extension` (wxt build + copyPyEngine + notices + check-built gates all passed); output `apps/extension/.output/chrome-mv3` |
| Extension tree sha256 (harness `treeSha`) | `7c35a1293cb556320d6fa45e1954a1699c3594445bc4d6e5b99858e18d257ce7`, 10 files, label `as-built`; background chunk `abf39663ad27bf1a9c60d5a81a5ca04d34e8882f975aff8ecb25fc6146189db8`, lazy chunk `13f34dcc19f2f29ed6d5fa040809d46a9563b5078ee210b27b3f6c2b5e4179d3` |
| Same tree as experiment arm A | The tree sha equals the A (5 ms) arm of the experiment (`7c35a129`), so the shipped tree is byte-identical to the measured arm |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64; Chrome 143.0.7499.4; offline mode with local TLS fixture; 8,157,094 byte extract tarball, 20,000 files |
| Plan | 30 runs: download +100/250/500/1000/2000 ms and extract +150/300/500/750/1000 ms, 3 reps each, 6 s pace (same as `cib26-cancel-after-yield`) |
| Lane jobs | `cib26-shipped-cancel` (ports 9565/9566), `cib26-shipped-ctl` (ports 9593/9594); baseline control `cib26-ctl-base` was reused (not re-run) |

## 2. Cancel latency (`cib26-shipped-cancel`)

Report: `outcome: complete`, 30 of 30 executed, 30 of 30 in phase, `outOfPhaseRuns` 0, `phaseDisagreementRuns` 0, `unmeasurableOffsets` empty. Invariants: `allEndedCancelled` true, `allSlotsFree` true, `offscreenNeverCreated` true, `ok` true. All 30 runs `ackOutcome: acked`.

| Phase and offset | n in phase | dueToAckMs min / median / max |
|---|---|---|
| download +100 | 3 of 3 | 6.5 / 16.6 / 16.9 |
| download +250 | 3 of 3 | 3.6 / 5.2 / 6.5 |
| download +500 | 3 of 3 | 15.1 / 15.4 / 23.6 |
| download +1000 | 3 of 3 | 2.8 / 8.6 / 16.6 |
| download +2000 | 3 of 3 | 9.8 / 14.0 / 14.8 |
| extract +150 | 3 of 3 | 93.8 / 95.8 / 106.8 |
| extract +300 | 3 of 3 | 89.0 / 94.3 / 101.5 |
| extract +500 | 3 of 3 | 90.1 / 94.8 / 107.9 |
| extract +750 | 3 of 3 | 93.5 / 97.5 / 99.2 |
| extract +1000 | 3 of 3 | 85.5 / 102.1 / 103.4 |

Whole report: 30 in-phase values, maximum 107.9 ms (extract +500), count over 250 ms = 0, completeness 10 of 10 planned offsets complete.

Statuses (this tree, this fixture, this machine, n=3 per offset):

| Criterion | Status |
|---|---|
| 250 ms ack, every planned in-phase offset complete and every value <=250 ms | PASS as measured (30 of 30, max 107.9 ms). Scope limit: n=3 per offset, one machine, one fixture. This is not a ticket-level verdict |
| Extract-phase ack on the merged 25 ms tree (earlier, `cib26-cancel-after-yield`, tree `43912dbb`) | for comparison only: 377.7 to 419.6 ms at +150/+300/+500, ack-timeout at +750/+1000 (per PR #565 and the earlier evidence note) |
| Offscreen document never created, all slots freed | PASS as measured |

## 3. Extraction cost of the 5 ms yield (uncancelled controls)

Controls use `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5`: the cancel fires at +3000 ms, after extraction has finished (phase `indexing`), so each extract-phase run yields one uncancelled extraction. Report outcome is `incomplete` by design (the +3000 offset is out of phase); the invariants are `ok: true`. Extraction duration is measured two ways, both from the same runs.

Method M (the method used in PR #565): worker phase marks, `indexing` mark `perfMs` minus `extracting` mark `perfMs`.
Method P: polled status transitions (`transitions[].atMs`, `indexing` minus `extracting`; coarser, includes poll granularity).

| Job | Tree | n | Method M values (ms) | M median | P median |
|---|---|---|---|---|---|
| `cib26-ctl-base` (25 ms, earlier session) | `43912dbb` | 5 | 1021.0, 1161.1, 1166.4, 1305.2, 1307.2 | 1166.4 | 1184 |
| `cib26-shipped-ctl` (5 ms shipped, this run) | `7c35a129` | 5 | 1703.8, 1846.8, 1810.0, 1754.1, 1777.8 | 1777.8 | 1804 |
| `cib26-ctl-A` (5 ms, earlier session, same tree) | `7c35a129` | 5 | 1438.2, 1502.2, 1531.4, 1600.7, 1579.6 | 1531.4 | 1586 |
| `cib26-ctl-base15` (25 ms, earlier session; the PR #565 baseline) | `43912dbb` | 15 | 1147.7 to 1352.9 | 1285.7 | 1307 |

Comparisons by median, Method M:

- shipped 5 ms (n=5, this run) versus `cib26-ctl-base` (25 ms, n=5): 1777.8 vs 1166.4 ms, +52.4%.
- shipped 5 ms (n=5, this run) versus `cib26-ctl-base15` (25 ms, n=15, the PR #565 baseline): 1777.8 vs 1285.7 ms, +38.3%.
- earlier same-tree 5 ms control `cib26-ctl-A` (n=5) versus `cib26-ctl-base` (n=5): 1531.4 vs 1166.4 ms, +31.3%. PR #565 reported +15.5% (1485.1 vs 1285.7, n=15 each).

Methods M and P agree within about 3% in every job, so the choice of method does not explain the differences. The differences between sessions are larger than the method gap: the same tree measured 1531 ms (`cib26-ctl-A`, earlier) and 1778 ms (this run). During this run the host showed load averages around 7 on 12 logical CPUs with other node processes at about 100% CPU, so this control is confounded by machine load and by being run in a different session from the baseline. The sample is n=5, not the n=15 used in PR #565.

Statuses:

| Item | Status |
|---|---|
| Extraction cost of the 5 ms yield stays within the architect's proposed 10% design guard | FAIL as measured in this run (+52.4% versus n=5 baseline, +38.3% versus n=15 baseline). The guard is a design guard, not a ticket criterion; the cost is reported as a number |
| Extraction cost is quantified to the precision of the +15.5% figure in PR #565 | NOT_VERIFIED. This run is n=5, in a loaded session, and not interleaved with the baseline |
| Owner acknowledgement of the trade-off (KEEP, SIMPLIFY or REVERT) | NOT_RUN here; it is the owner's decision recorded on PR #565 |

An interleaved baseline and 5 ms control at n=15 on an idle machine would resolve the cost number; that was not run.

## 4. What this note does not establish

- NOT_VERIFIED: other hardware, headed Chrome, low-end devices, other tarballs, Firefox, Safari.
- NOT_VERIFIED: larger tarballs (extraction cost scales with the number of yields).
- NOT_VERIFIED: n larger than 3 per cancel offset; a p95 over 3 samples equals the max.
- NOT_VERIFIED: harness wrapper overhead on timings (same wrappers in all builds, as in the earlier notes).
- No ticket-level PASS or FAIL is issued.

## 5. Raw data and provenance

Raw JSON in this repository. The user home directory is replaced by `~` and the prefix `/private/tmp` is shortened to `/tmp`; the `/tmp/cbx-cib26-cancel/<job>/` paths inside the files are retained as recorded and are not repository paths:

- `docs/engineering/evidence/CIB-26/shipped-yield5-cancel-2026-12-11/cib26-shipped-cancel/{cancel-load.json,raw.json}`
- `docs/engineering/evidence/CIB-26/shipped-yield5-cancel-2026-12-11/cib26-shipped-ctl/{cancel-load.json,raw.json}`
- `docs/engineering/evidence/CIB-26/shipped-yield5-cancel-2026-12-11/cib26-ctl-base/{cancel-load.json,raw.json}` (copy of the earlier 25 ms baseline control, n=5)
- `.../cib26-ctl-base15/{cancel-load.json,raw.json}` (the n=15 25 ms baseline; source of the 1285.7 ms median)
- `.../cib26-ctl-A/{cancel-load.json,raw.json}` (earlier same-tree 5 ms control, n=5, 1531.4 ms)

Original files on the author's machine: `/private/tmp/cbx-cib26-cancel/{cib26-shipped-cancel,cib26-shipped-ctl,cib26-ctl-base,cib26-ctl-base15,cib26-ctl-A}/cancel-load.json`. Lane jobs: `cib26-shipped-cancel`, `cib26-shipped-ctl` (the first registration of the control had a shell word-splitting error in its env arguments, the harness rejected the offsets within a second and no data was produced; it was re-registered under the same name with correct arguments and ran once). Cancel job ran 2026-12-11 07:13 to 07:17 local; control ran 07:27 to 07:28 local.
