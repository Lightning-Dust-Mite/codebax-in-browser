# CIB-152: Firefox product background against a larger synthetic index, idle unload and recovery (evidence)

Date 2026-12-10. Evidence only. This is not an acceptance of CIB-152 and not a "Firefox supported" claim: Jira acceptance (full feature parity plus real-browser Golden Journey, CIB-109) is NOT_VERIFIED. Label: DESKTOP_REAL = a real Firefox on a real desktop, headless, n = 3 per scenario, n = 1 browser version.

## Provenance

| Item | Value |
|---|---|
| Browser | Firefox 161.0.1, buildID 20261130185826, headless, geckodriver 0.37.1 (the only locally installed Firefox; nothing installed) |
| OS / Node | macOS 15.7.9 (Darwin 24.6.0), Node 24.20.0 |
| Product build | `pnpm build:firefox` at base `eab11453` (origin/mvp-1.1). `background.js` sha256 `a5f14001f57d90b9976fd45f74218614efe3e8c44c33ae7fe022fe3b3040bcfe`, `analyzerWorker.js` sha256 `c18f3fc42012baa1fda35afb069261d4ca727e4a6d8ae0dedfb3aa845c29623a`. This is a different build from the 2026-12-09 evidence (`background.js` was `f24b5351...`); the two are not pooled. |
| Harness | `tools/firefox-e2e/productRun.mjs`, revision `f47fb7f4` (default and idle5s runs) and `792dc02f` (idle15s v2 runs); the idle15s read-delay artifact runs ran at `f47fb7f4`; see "Harness changes during the run" |
| Heavy lane | `memory-admission.py check --weight heavy` returned ADMIT before the probe and before every run (driver script re-checks per run) |
| Isolation | fresh `mktemp -d` scratch per run, ephemeral ports only, no live github.com, no analysed-repo code (synthetic fixture), ports 9333/9339/9340/3333/9350 and founder profiles untouched; no leftover processes after any run (checked by scratch path) |

The product copy differs from the build only in `manifest.json` (one added content script, `probe.js`, so a message carries the product's own runtime id). `background.js` and `analyzerWorker.js` are byte-identical to the build (harness verifies every file's sha256). The fixture is a synthetic TypeScript repository: `src/a.ts`, `src/b.ts` and `src/gen/m0..m297.ts` (a chain of modules, 300 files, about 12 kB tarball), served over loopback.

## How unload is forced without touching the product

Firefox's own pref `extensions.background.idle.timeout` (default 30 000 ms) is set in the throwaway profile through geckodriver prefs. The product, its manifest and the driver messages are unchanged. Nothing privileged (no chrome-context scripting) is used.

Commands (each with `--scratch <fresh mktemp dir>/s --out <file>.json`, `--firefox ~/Applications/Firefox-161.0.1.app/Contents/MacOS/firefox --geckodriver ~/.cache/codebax-toolchain/bin/geckodriver --built apps/extension/.output/firefox-mv3`):

- A default timeout: `--drip-ms 65000 --files 300 --after-ms 45000`
- B idle timeout 15 s: `--drip-ms 40000 --files 300 --idle-timeout-ms 15000`
- C idle timeout 5 s: `--drip-ms 20000 --files 40 --idle-timeout-ms 5000 --after-ms 5000`

## Results (n = 3 each; raw: `*.json`, run logs: `*.log`)

### A. Default idle timeout (30 s): 65 s slow download, 300 files, then natural unload and recovery

| Check | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| `index` accepted (`started`) | PASS | PASS | PASS |
| 65 s snapshot served to its end, no early close | PASS (65 076 ms) | PASS (65 083 ms) | PASS (65 071 ms) |
| `indexStatus` right after the window is `job` (same event page) | PASS | PASS | PASS |
| job `complete`, `indexed === 300` | PASS | PASS | PASS |
| `indexStatus` 45 s later (no hold, idle > 30 s) | `unknown` | `unknown` | `unknown` |
| recovery: second `index` accepted | PASS | PASS | PASS |
| recovery: second job `complete`, `indexed` 300 | PASS | PASS | PASS |

Spread: download 65 071 to 65 083 ms (12 ms); window 80 400 to 80 425 ms (25 ms). No variance in outcome. Reading: the product's hold carried one event page through a 65 s download at the default timeout; once the job was done and the hold released, the page unloaded within 45 s (the in-memory registry came back empty, `unknown`), and a fresh `index` after the unload completed the same 300-file index. The unload is inferred from `unknown`; it is not observed directly. The status poll after the wake is itself the wake-up, so "unloaded" is the only reading the data supports for `unknown`.

### B. Idle timeout 15 s (shorter than the 40 s download, longer than the hold's 10 s ping)

| Check | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| request accepted, body served to end (40 051 / 40 229 / 40 038 ms), `job` + `complete`, `indexed === 300` | PASS | PASS | PASS |

Spread: download 40 038 to 40 229 ms; window 40 369 to 40 556 ms. Reading: the hold keeps the page alive past a timeout shorter than the default, as long as the timeout exceeds the hold's ping interval.

The earlier attempt at B (`idle15s-readdelay-artifact-run1..3.json`, harness revision `f47fb7f4`) is kept and is FAIL (`unknown`): the body was served to the end (the hold worked), but the harness's fixed 15 s margin before the first status read equalled the idle timeout, so the finished job record had already been unloaded. That was a harness read-timing defect, fixed in `792dc02f` (status polled right after the body ends when `--idle-timeout-ms` is set). These three are not counted as B results.

### C. Idle timeout 5 s (shorter than the hold's 10 s ping): real mid-download unload, then recovery

| Check | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| download cut by the unload | closed at 5 000 ms | 5 001 ms | 4 999 ms (445 of 1 763 bytes in run 1) |
| first job after the window | `unknown` (FAIL) | `unknown` (FAIL) | `unknown` (FAIL) |
| recovery: second `index` accepted, 2 s download, job `complete`, `indexed` 40 | PASS | PASS | PASS |

Reading: the first job's checks are FAIL by design of this scenario and are reported as FAIL, not relabelled. With an idle timeout below the hold's ping interval, Firefox unloads the page at the timeout and the download is lost: the product's hold does not cover a timeout under about 10 s. At the shipped default (30 s) this does not occur (A). The scenario shows that a real mid-build unload leaves the extension recoverable by a fresh `index` (the registry is empty and the job id is `unknown`; there is no automatic resume of the lost job). Whether a user can configure such a timeout is not established; this is a stress control, not a defect claim.

## Per-criterion status

| Criterion | Status |
|---|---|
| Product background (unmodified `background.js` and `analyzerWorker.js`) indexes a 300-file synthetic repo in real Firefox 161.0.1 over a 65 s download | PASS, n = 3 (A) |
| Hold survives a timeout shorter than the default | PASS, n = 3 (B) |
| Recover after an inferred unload: re-index after the idle wait (A) | PASS, n = 3 (recovery checks judged). The unload itself is NOT_VERIFIED: `afterIdleStatus === "unknown"` is an observation, not a judged check, and `unknown` only infers an unload |
| Recover after a forced mid-download unload (5 s pref), then re-index | recovery PASS, first job FAIL (lost), n = 3 (C); the unload is inferred from the cut download at the pref timeout and `unknown`, not observed directly |
| Hold covers a timeout below its 10 s ping | FAIL, n = 3 (C) |
| Any Firefox version other than 161.0.1 (ESR 153, 147, others) | NOT_RUN: only 161.0.1 is installed; installing a browser was out of scope |
| web-ext driven run | NOT_RUN: `web-ext` is not installed and adding it is a new dependency; geckodriver `moz/addon/install` (temporary add-on) is used instead |
| Real codeload.github.com over its real certificate, real-size repository | NOT_RUN: loopback fixture only, 12 kB tarball |
| Non-headless run, real user profile, user-gesture path | NOT_RUN: GUI steps; `indexClient.ts` is still unwired, so `index` is sent by the harness probe content script |
| Direct observation of the event page unload (as opposed to `unknown` inference) | NOT_VERIFIED |
| Full feature parity (Go to Definition, Find Usages, cancel, stale handling) and Golden Journey in Firefox | NOT_VERIFIED / NOT_RUN: out of scope of this harness |
| CIB-152 acceptance ("no browser may be called supported ...") | NOT_VERIFIED. No support claim is made. |

## Harness changes during the run

Run order: A (3), B v1 (3), C (3) at `f47fb7f4`; B v2 (3) at `792dc02f`. Two harness defects were found and fixed, both only in the verdict/read path, not in what the product was asked to do:

1. A client that closed after every byte had been received was logged as `tarball-closed-early`. The verdict now counts an early close only when `bytesSent < of`. A and C JSON files were re-judged offline with `judgeProduct` from `792dc02f` (`verdictAtRun` keeps the original verdict; run 1 of A had failed on this artifact: 11 972 of 11 972 bytes sent on the recovery request).
2. The fixed 15 s status-read margin versus a 15 s idle timeout (B v1, above).

Probe runs before the three-run batches (idle 5 s, 8 s and 20 s downloads, 40 files, a first harness iteration whose recovery wait polled too late) are not part of this evidence.

## Reproduce and re-check

- Build: `pnpm install --frozen-lockfile` (exits 1 on pnpm's ignored `core-js` build script, node_modules is still populated), then `cd apps/extension && pnpm build:firefox`.
- Runs (heavy lane, needs ADMIT; launches a headless Firefox; run from the repository root): `docs/engineering/evidence/CIB-152/product-background-real-index-2026-12-10/run-scenarios.sh default idle15s idle5s` (three runs per scenario, a fresh `mktemp -d` scratch each, results written next to the script as `<scenario>-run<i>.json/.log`). `run-scenarios.sh` is the driver as run on 2026-12-10, parameterised by scenario name; the original was an ad hoc script that ran the scenarios in the order default, idle15s (v1, the artifact runs), idle5s, then idle15s (v2).
- Re-check (no browser, read-only): `node tools/firefox-e2e/rejudgeEvidence.mjs` recomputes every committed JSON's verdict with the current `judgeProduct` and compares it with the stored `verdict`. Run on this commit it printed MATCH for all 12 files (default x3 PPPPPPP, idle15s-run x3 PPPPP, idle15s-readdelay-artifact x3 PPFFF, idle5s x3 PFFFFPP) and exited 0.
- `tools/firefox-e2e/rejudgeEvidenceApply.mjs` is the one-time rewrite that stored `verdictAtRun` for the default and idle5s files after the early-close judge fix; it is kept for traceability and must not be run again.
- Revision stamps: the one-time rewrite (`rejudgeEvidenceApply.mjs`) stamped `harnessRevisionAtRun` on every file, and it wrongly gave the three `idle15s-readdelay-artifact` files `792dc02f` although they ran at `f47fb7f4` (they were not re-judged). The stamp in those three files was corrected afterwards to `f47fb7f4`; the wrong value is kept as `harnessRevisionStampedByRewrite`. The default and idle5s files carry `f47fb7f4` at run and `rejudgedWith: 792dc02f`; the idle15s v2 files carry `792dc02f`.
- `run-scenarios.sh` needs GNU `timeout` (coreutils; on macOS `brew install coreutils` and put `gnubin` on PATH, or it fails at `timeout: command not found`) and the memory-admission script at the absolute path `~/coding-agent-environment/scripts/memory-admission.py` (not installed into this repository).
