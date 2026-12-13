# CIB-26 cost guard re-measure for the 45 and 50 ms yields on the #642 tree, 2026-12-13

Scope: slice (b) of the race re-measure (`cancel-race-remeasure-2026-12-12.md`, `cancel-race-l2-2026-12-13.md`). It measures uncancelled extraction cost of the 40, 45 and 50 ms `postTask` yield builds against a 25 ms MessageChannel base of the same tree, with the unchanged 1.10 design guard (paired median ratio, `yield-interval-tuning-2026-12-11.md` section 5). The guard was not weakened or reinterpreted. No retune is decided or implemented here.

## 1. Setup

| Item | Value |
|---|---|
| Tree | `8d3f74b57a1eed0af5c0fbf5aa8e24ab890073e4` (includes the #642 fix); arms differ only by `EXTRACT_YIELD_MS` and, for the base, postTask disabled (`diff-*.patch`; trailing whitespace stripped, so they do not apply byte-exactly) |
| Arms | `base` 25 ms MessageChannel; `fix40`, `fix45`, `fix50` background `postTask` at 40, 45, 50 ms |
| Command | `tools/chrome-e2e/tierATiming.mjs cancelLoad` with `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5` (the protocol of the earlier cost notes; each extract run is one uncancelled extraction of the 8,157,094 byte, 20,000 file tarball), run by `run2.sh` |
| Interleaving | 3 rounds of the four arms, one job at a time, order rotated per round by the runner: round 1 base, fix40, fix45, fix50; round 2 fix50, fix45, fix40, base; round 3 fix45, base, fix50, fix40; all 12 jobs back-to-back (11:45 to 12:05) |
| Pairing | each arm run is paired by slot (repetition index) with the base run of the same round; ratio = arm / base; per round median of 5 pairs, and the overall paired median of 15 pairs (n = 15 per arm; all 60 extract runs in phase) |
| Methods | M: worker marks (`indexing` minus `extracting` `perfMs`); P: polled transitions |
| Chrome / machine | Chrome for Testing 143.0.7499.4, offline with a local TLS fixture, Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64 |
| Idle state | NOT idle: 1 minute load average 2.8 to 3.9 at launches (`progress.txt`); idle machine NOT_VERIFIED |
| Admission | `memory-admission.py check --weight heavy` printed ADMIT immediately before each of the 12 jobs (inside the runner) |
| Free disk | 107 GiB before and after |

Runner manipulation and excluded jobs, disclosed: an earlier attempt on 2026-12-13 ran `base-C1` (09:31) and `fix40-C1` (09:01) outside a complete round and a runner parent was killed once between jobs (it left its in-flight job running, and a DONE marker was set by hand) to rerun the base adjacent to the fix arms. All of those outputs were moved to `stale-*` directories on the machine (`stale-base-C1-0813`, `stale-base-C1-0931`, `stale-fix40-C1-0901`) and are NOT used and NOT included here. The 12 jobs analysed here were all produced by one uninterrupted `run2.sh` run (`progress.txt`); no marker was edited and the runner was not killed during it.

## 2. Results (paired against the base of the same round, guard 1.10)

| Arm | Method | Per-round paired median (rounds 1, 2, 3) | Paired median, n = 15 | Min to max of 15 pairs | Guard 1.10 |
|---|---|---|---|---|---|
| fix40 | M | 1.119, 1.165, 1.086 | 1.125 | 0.961 to 1.175 | FAIL |
| fix40 | P | 1.156, 1.211, 1.151 | 1.158 | 1.016 to 1.233 | FAIL |
| fix45 | M | 0.949, 0.968, 0.948 | 0.949 | 0.859 to 1.008 | PASS |
| fix45 | P | 0.975, 1.036, 0.981 | 0.985 | 0.894 to 1.067 | PASS |
| fix50 | M | 0.968, 1.040, 1.035 | 1.035 | 0.933 to 1.118 | PASS |
| fix50 | P | 0.997, 1.079, 1.084 | 1.074 | 0.951 to 1.153 | PASS |

Base job medians (ms): M 1054.2, 1009.2, 1079.3; P 1058, 1007, 1052.

Reading: the 40 ms build again fails the guard on both methods (reproducing 1.108 and 1.152 in the earlier 1.0 note). The 45 ms build passes on both methods in all three rounds (every per-round median below 1.04, overall 0.949 and 0.985). The 50 ms build passes on both methods overall (1.035 and 1.074) but two of three per-round medians are above 1.04 and the Method P pair maximum is 1.153, so its margin to 1.10 is smaller than 45 ms. Run-to-run spread is large (the A/A noise in `yield-retune-1-0-2026-12-12.md` reached 0.25 per round), so differences of a few points between 45 and 50 ms are not resolved by this sample.

## 3. Statuses

| Criterion | Status |
|---|---|
| Paired median extraction ratio <= 1.10 against the 25 ms base, fix40, M and P | FAIL (1.125, 1.158) |
| Same, fix45, M and P | PASS as measured (0.949, 0.985; n = 15, 3 interleaved rounds, host not idle) |
| Same, fix50, M and P | PASS as measured (1.035, 1.074; n = 15, 3 interleaved rounds, host not idle) |
| Cancel criterion (in-phase end-of-extraction acks within 250 ms) for fix45 and fix50 | FAIL, from `cancel-race-remeasure-2026-12-12.md` and `cancel-race-l2-2026-12-13.md` (21 of 25 and 40 of 44); not re-measured here |
| Retune to 45 or 50 ms | NOT_RUN (not decided here; cost passes, cancel criterion does not) |
| Idle machine, other hardware, headed Chrome, `scan-timeout` rates | NOT_VERIFIED |

## 4. Provenance

Raw data: `<arm>-C<round>/cancel-load.json`, `progress.txt` (launch time, load and admission line per job), `summary.txt` (`python3 -I analyze_cost.py <dir>`), `run2.sh`, `diff-*.patch`. Home directory replaced by `~`, `/private/tmp` by `/tmp`.
