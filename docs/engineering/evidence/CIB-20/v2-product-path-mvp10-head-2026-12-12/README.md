# CIB-20 V2: product-path run on a mvp-1.0 head (2026-12-12)

Evidence record, docs and data only. One run of the mvp-1.0 product-path runner on a mvp-1.0 build. Founder rule: mvp-1.1 evidence does not count for mvp-1.0, so this is measured on 1.0 code. Earlier mvp-1.1 records: `../current-build-arms-2026-12-10.md`, `../current-build-arms-rep3-2026-12-10.md`, `../current-build-arms-idle-storage-2026-12-11.md`.

## Status

- **V2 (product level): NOT_VERIFIED.** Independent statistician review (founder item C6): **NOT_RUN**. Attribution of any growth to the product: NOT_VERIFIED.
- **No PASS is claimed on V2.** The printed `FAIL` below comes from PROPOSED, unratified parameters (`parametersRatified: false`) and is also not a ratified V2 verdict. n = 1.

## What the 1.0 runner supports

Head `e4a49fc18e1881a0f9150d705aad92c24171f1bd` (origin/mvp-1.0). `tools/chrome-e2e/productPathRun.mjs` there takes `--out`, `--navigations`, `--headed`, `--max-minutes`, `--plan`; the extension is always loaded and active. The 1.1-only options and tools below do not exist on 1.0 (the backport of #437/#452 conflicted and was deferred). The 1.1 runner was not run against the 1.0 build, and no repository document names that as a supported way.

| Protocol arm | Status | Note |
|---|---|---|
| Extension active, 100 navigations, single session | FAIL | Run here, n = 1. Printed under proposed unratified parameters: tree@pre net +10.1 MB against a 10 MB bound. See Numbers. |
| Control (`--no-extension`) | NOT_RUN | 1.0 runner lacks the option. |
| Extension idle (`--extension-idle`) | NOT_RUN | 1.0 runner lacks the option. |
| Idle with storage sampling (`--sample-storage`) | NOT_RUN | 1.0 runner lacks the option. |
| A5-A7 arms (#437/#452) | NOT_RUN | Backport to 1.0 deferred after conflict; runner not modified. |
| Cross-arm comparison (`productPathCompare.mjs`) | NOT_RUN | Tool absent on 1.0; no second 1.0 arm exists to compare. |
| Replicates (rep2, rep3) | NOT_RUN | Budget: one lane window (about 60 min of heavy browser time). |
| Independent review (C6) | NOT_RUN | |

## Run

Command (revision e4a49fc1, worktree of origin/mvp-1.0, `pnpm --filter @codebax/bench build` and `pnpm --filter @codebax/extension build` first): `CHROME_BIN=<Chrome for Testing> node tools/chrome-e2e/productPathRun.mjs --navigations 100 --max-minutes 85 --out <file>`; exit 0, outcome `complete`, session span 58.5 min. Launch followed `memory-admission.py check --weight heavy` = ADMIT at that moment; lane idle. Chrome for Testing 143.0.7499.4, macOS 15.7.9 x64 (i7-8850H, 12 cores, 16 GB), Node v24.20.0, local TLS fixture. Extension tree sha256 `8e509e523d2cc5c8792baa50b62782bc089a2be11f07aa4edfbb4e544c59d316`. 0 cleanup failures, 0 overlaps, 0 unknown requests, 11 recorded perturbations (service-worker stops). Ports are chosen by the runner, which imports `FORBIDDEN_PORTS` (confirmed by the coordinator).

Host not idle: other Chrome processes unrelated to this run (the founder's) were present, and host load was not logged; "unperturbed" is NOT_VERIFIED.

## Numbers (mvp-1.0 head, n = 1) beside the mvp-1.1 extension-active arms

Per-kind figures: mean of navigations 2-11 versus mean of the last 10, summed `pre`-sample MB. Reproduced by `recompute_mvp10.py` (output `recompute_output_mvp10.txt`). The 1.1 values are copied from `../current-build-arms-idle-storage-2026-12-11.md`; they are different builds, separate sessions, not interleaved.

| Arm | n | growth.json verdict as printed | tree@pre net | browser | gpu | renderer | utility | total | Notes |
|---|---|---|---|---|---|---|---|---|---|
| **mvp-1.0 head, extension active (this record)** | 1 | FAIL | +10.1 | +11.3 | -1.1 | +4.0 | +0.4 | +14.6 | +10.1 MB exceeds the 10 MB bound |
| mvp-1.1 older build, active | 2 | FAIL, FAIL | +18.7 / +15.6 | +12.2 / +10.9 | +8.1 / +6.2 | +4.4 / +3.8 | about 0 | +24.6 / +20.9 | both exceed the 10 MB bound |
| mvp-1.1 current build, active | 3 | PASS, FAIL, FAIL | +0.1 / +10.4 / +14.0 | +10.4 / +12.2 / +11.9 | -7.7 / +0.2 / +3.6 | +3.3 / +3.8 / +4.2 | about 0 | +5.9 / +16.1 / +19.7 | verdicts in run order; the two FAILs exceed the 10 MB bound |

Other facts for this run: `ext@post_+0s` PASS (-1.3 MB); `ext@pre` and `ext@post_+30s` NOT_VERIFIED (extension process absent at baseline in 99/100 navigations and at +30 s in 100/100); longest increasing run 5; release observed 100/100, all within 30 s, 0 late, 0 not released; offscreen lifetime median 0.47 s, max 0.6 s; 8 processes at `pre` in navigations 2-100; ledger 400 api / 100 tarball / 100 page / 1 favicon, 0 unknown.

## Reading (descriptive; attribution NOT_VERIFIED)

- The printed tree@pre net of +10.1 MB exceeds the 10 MB bound (reason printed: "exceeds 10 MB") and inside the range of the 1.1 active arms (+0.1 to +18.7). With n = 1 and run-to-run spread of this size in the 1.1 controls (+4.6 to +10.2 total), it is not distinguishable from them; no effect is claimed.
- The growth is mainly in the browser kind (+11.3), as in the 1.1 active arms (+10.4 to +12.2); the 1.1 idle and control arms had about +2 to +3 there. There is no 1.0 control or idle arm, so this cannot be attributed to the product.
- Detection limits as in `docs/engineering/V2-PRODUCT-PATH-RUNNER.md`: 10 MB floor over 100 navigations, one platform, local fixture, sequential runs.
- Not done: any 1.0 control, idle, storage arm or replicate; independent review (C6).

## Requirement status

| Requirement | Status | Notes |
|---|---|---|
| 100 navigations, no monotonic growth, product path, on a 1.0 head | NOT_VERIFIED | single run printed FAIL under unratified parameters; +10.1 MB exceeds the 10 MB bound |
| Analyzer reclaimed within 30 s (release observed) | PASS | 100/100 in this run; not a V2 verdict |
| Attribution of growth to the product | NOT_VERIFIED | |
| Control / idle / storage / A5-A7 arms on 1.0 | NOT_RUN | 1.0 runner lacks them |
| Independent review (C6) | NOT_RUN | |
| Product-level V2 | NOT_VERIFIED | |

## Files

`v2-product-path-session-mvp10-active.json` and `.growth.json` (unmodified outputs, no home path), `recompute_mvp10.py` (stdlib only; run `python3 -I recompute_mvp10.py` here), `recompute_output_mvp10.txt`, `SHA256SUMS.txt` (`shasum -a 256 -c SHA256SUMS.txt`).
