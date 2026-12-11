# CIB-12: TypeScript analysis in a real browser, measured on a 1.0 head (2026-12-11)

Ticket: CIB-12 "[MVP0][spike] TypeScript Language Service in browser with virtual FS" (Jira: In Progress). Updates items 1b, 7 and 8 of `reconciliation-2026-12-10.md`. Docs and raw data only; no product code changed. Nothing was transitioned or commented in Jira.

Measured revision: `origin/mvp-1.0` at `8afdf044cbd08414d19683b25d7bd1a7e71ee78b` (detached worktree, `pnpm install --frozen-lockfile`, `pnpm --filter @codebax/extension build`, exit 0). This evidence PR itself is based on `origin/mvp-1.1`; the measured code is the 1.0 head only.

Host: Intel i7-8850H, 6 cores / 12 threads, 16 GiB, macOS 15.7.9 x86_64; Chrome for Testing 143.0.7499.4 (Playwright chromium-1200 install). Admission before each heavy run: `ADMIT heavy` (load per core 0.2 to 0.3; the 1-minute load average was 3 to 5 at times, other sessions were running, so the host was NOT idle and timings carry that noise). Lane free, one heavy job at a time.

What the harness is: this is the production TypeScript analyzer (the TypeScript compiler API in the offscreen document), not `@typescript/vfs` and not a resident language service (ADR-0006 chose the former). Rows below therefore speak to "TypeScript analysis in a real browser", which is what the CIB-12 objective needs, and not to `@typescript/vfs` itself.

## Results

| # | Measurement | Status | Notes (command, result, qualifiers) |
|---|---|---|---|
| 1b-a | TypeScript analysis runs in Chromium end to end (real extension, offscreen document, real compiler) | PASS | `node tools/chrome-e2e/golden/cli.mjs --layer g1 --lang typescript --port 9361` at `8afdf044`, exit 0, 770.4 s. 14 scenarios PASS, 0 FAIL, 0 BLOCKED, 1 NOT_RUN (`GJ-TS-HOVER-001`). Report: `golden-ts-g1-report-2026-12-11.json`. Tiny fixture; no accuracy claim. |
| 1b-b | Bundle size | PASS | Build output, not a runtime measure. Offscreen chunk 4,021,367 B raw / 1,338,041 B gzip from the extension build's own gate output at `8afdf044`. The gate also prints budgets (4,800,000 B raw / 1,600,000 B gzip); those are quoted from that output and not compared by us. `apps/extension/scripts/analyzerLoadCost.ts` does not exist on 1.0. |
| 1b-c | Per-job offscreen lifetime (analysis time) in a real browser | PASS | n=5, tiny fixture of a few small files (not a 25k LOC project). `CHROME_BIN=<Chrome for Testing> node tools/chrome-e2e/productPathRun.mjs --out session.json --navigations 5 --max-minutes 20`, exit 0, outcome `complete`. Lifetime 539, 547, 472, 463, 482 ms. Raw: `product-path-n5-2026-12-11.json`. |
| 1b-d | Memory per job in a real browser | PASS | n=5, tiny fixture, a measurement only (no growth claim). Whole browser tree: pre 207 to 212 MB (cycles 2 to 5; cycle 1 is 276 MB, start-up), +0 s 283 to 295 MB, +10 s 293 to 303 MB, +30 s 209 to 213 MB. Extension process after the job (+0 s): 55 MB in cycles 2 to 5, 77 MB in cycle 1. The extension-process series before the job (`ext@pre`) has a measured point in 1 of 5 navigations (null in 4 of 5: the process was absent at baseline), so no before/after extension comparison is made. Extension process absent at +30 s in 5 of 5 cycles (the `atPlus30s` samples only). Raw: same file and `product-path-n5-growth-2026-12-11.json`. |
| 1b-e | Release within 30 s at scale, 100-navigation growth, cancel 250 ms, idle memory budget | NOT_VERIFIED | The runner's growth verdict at n=5 is NOT_VERIFIED ("fewer than 20 measured points"), as designed. The 100-navigation run (about 80 minutes, one lane window) was not run (NOT_RUN); cancel acknowledgement was not measured (NOT_RUN). |
| 1b-f | Init cost of a TypeScript-sized project (25k to 500k LOC) in a browser | NOT_RUN | No existing runner drives a large TypeScript snapshot in a browser; the fixture is a few files. A new harness was not invented. |
| 7 | References answered and scored | NOT_VERIFIED | No references scorer or browser runner exists (`tools/scorer/score.py` scores the definition metric; ADR-0006 L11). Separately, focused node tests PASS (exit 0, 4 files, 16 tests): `cd apps/extension && npx vitest run --no-file-parallelism src/indexer/ts/refsEndToEnd.test.ts src/indexer/ts/hover.test.ts src/indexer/ts/hoverDropped.test.ts src/indexer/ts/hoverSize.test.ts` at `8afdf044`. They are unit and fixture tests, not an accuracy score on the labelled corpus. |
| 8 | Hover answered and scored | NOT_RUN | No hover scorer, label or fixture exists; `GJ-TS-HOVER-001` is a declared gap ("expected hover behaviour is not specified") and NOT_RUN in the run above. Node-level hover tests: see row 7. |

No thresholds were pre-registered for any number above, so none is compared to a threshold and no row claims to meet one.

## Limits

- n=5 on a fixture of a few files is an existence and order-of-magnitude measurement, not a distribution. Cycle 1 includes browser start-up.
- Whole-browser footprint is `footprint` via `tools/bench`; the host was shared with other sessions.
- The product-path session used a local TLS fixture that answers as github.com (egress check: 0 unknown requests at the fixture); no analysed-repository code was run outside the documented sandbox.
- Latency of definition, references and hover queries (as opposed to indexing jobs) is not measured by any existing runner: NOT_RUN.

## What this changes in the 2026-12-10 reconciliation

Item 1b: TypeScript analysis in real Chromium is PASS on fixtures (rows 1b-a, 1b-c, 1b-d); init at TypeScript project scale (1b-f) is NOT_RUN, release and growth (1b-e) NOT_VERIFIED, and query latency NOT_RUN. Items 7 and 8 remain NOT_VERIFIED; closing them needs a references and hover scorer plus labels, which is a separate piece of work, not a docs change. The KEEP_OPEN recommendation stands unless the owner takes option 2(b) of that record.
