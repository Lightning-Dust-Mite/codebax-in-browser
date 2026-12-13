# CIB-121 evidence: static lazy-loading and isolation measurement (2026-12-13)

Scope: TypeScript and Python only. Read-only static analysis of a built extension; no browser was run.

## What is measured

`tools/tooling-checks/lazyGraph.mjs <build-dir>` reads the built files, parses static `import`, dynamic `import()`, `new Worker(...)`, `importScripts(...)` and other string-literal file names as edges, and starts from the manifest's content scripts and service worker and from every `.html` page. "Initial" means reachable through static edges only; a file reached only through a dynamic, Worker, `importScripts` or string-literal edge is "lazy". Roles: `typescript` (a file carrying both `createSourceFile` and `createProgram`), `python-worker` (`pyWorker.js`), `python-engine` (`pyright/codebaxEngine.js`, `pyright/typeshed-stdlib.js`).

| Id | Claim |
|---|---|
| A1 | page-load graph (content scripts, static edges) holds no analyzer file |
| A2 | page-load graph, also following lazy edges, reaches no compiler, worker or engine |
| A3 | service-worker static graph holds no analyzer file |
| A4 | Python worker and engine are on no static initial path of any entry or page |
| A5 | `pyWorker.js` is named by exactly one file, through a lazy edge, never statically |
| A6 | engine files are named only by the Python worker |
| A7 | the Python worker's closure holds no TypeScript compiler (a Python page does not load TS) |
| A8 | the TypeScript compiler file has no static edge to the Python worker or engine (a TS page does not load Python) |
| A9 | the Python worker has at most one `importScripts` call |

A check whose subject is absent reports NOT_VERIFIED, never PASS.

## Inputs

- Base `origin/mvp-1.1` `ad0be60e` plus this branch's commits (head recorded in the PR). The build contains no change from this branch (only a tool under `tools/` was added).
- Build: `cd apps/extension && pnpm build`, Chromium, default flavour, Python engine NOT included. Free disk before and after: 106 GiB (`df -h /`).
- Admission: `memory-admission.py check --weight heavy` printed ADMIT twice in a row immediately before `pnpm install` and `pnpm build`.

## Results

Real build, command `node tools/tooling-checks/lazyGraph.mjs apps/extension/.output/chrome-mv3` (output: `real-build-chrome-mv3.txt`), exit 0:

| Check | Status |
|---|---|
| A1, A2, A3, A4, A5, A7, A8, A9 | PASS |
| A6 | NOT_VERIFIED (engine not in this build) |

Initial vs lazy (raw / gzip bytes, n=1, deterministic):

| File | Role | Class | Raw | Gzip |
|---|---|---|---|---|
| `content-scripts/content.js` | other | initial (page load) | 5529 | 2130 |
| `lazy.js` | other | lazy | 55152 | 19119 |
| `chunks/offscreen-Q0QHqddD.js` | typescript | initial for the offscreen page (not page load) | 4021621 | 1338072 |
| `pyWorker.js` | python-worker | lazy | 13335 | 5087 |
| Python engine and typeshed | python-engine | not in this build | n/a | n/a |

Negative controls (output: `negative-controls-scratch.txt`): four scratch copies of the real build, never committed, each made eager by prepending one statement. Each is detected as FAIL by the same tool: content script statically importing the TS chunk (A1, A2 FAIL); service worker statically importing it (A3 FAIL); the TS chunk statically importing `pyWorker.js` (A4, A5, A8 FAIL); a worker with three `importScripts` calls (A9 FAIL). Further eager variants run on synthetic in-memory builds in `tools/tooling-checks/lazyGraph.test.mjs` (13 tests, `node --test`, PASS).

Existing lifecycle and isolation tests re-run: `cd apps/extension && npx vitest run src/analyzer/lazyProviderLoading.test.ts src/offscreenLazyProviders.test.ts`: 17 passed (PASS). They own load-once and first-job-only Python worker and no TS lib read for Python, with their own negative controls (see `docs/engineering/ANALYZER-LOAD-COST.md`).

## Criteria

| Criterion | Status |
|---|---|
| (a) TS analyzer not in the page-load graph; Python worker/engine not on a static path; no TS in the Python worker | PASS for the engine-less Chromium build (A1-A5, A7-A9) |
| (a) engine files only named by the worker | NOT_VERIFIED (A6; needs an engine-included build) |
| (b) lifecycle: load once, reuse | PASS by existing unit tests (spies), not by this script; the script only counts one `importScripts` site |
| (b) unload/dispose, idle reclaim, memory, latency | NOT_RUN (not measured; see ANALYZER-LOAD-COST.md section 5) |
| (c) bundle-graph sizes per language, initial vs lazy | PASS (table above) |
| Negative controls detected | PASS (4 scratch real-build variants, synthetic variants in the unit test) |
| Real-browser evidence | NOT_RUN |
| Firefox flavour, engine-included flavour | NOT_RUN |

## Caveats

- Text-level heuristic on minified output, not a module-graph engine. It missed one spelling while being written (template-literal `new Worker(...)`); now fixed and tested.
- Evasion (false PASS risk): a dynamic `import()` with a computed (non-literal) module name is not matched by the dynamic-import pattern, and a partially literal name (for example a literal prefix concatenated with a variable) evades the any-string-literal pass. Such a load would be MISSED by this check. The existing source-level closure tests and the negative controls do not cover it. A1-A9 PASS therefore means "no statically visible eager edge", not "no possible eager load".
- Finding F1 is unchanged: the TypeScript compiler, its libs and the Python driver share one offscreen chunk, so chunk-level evidence cannot separate TS code from the Python driver inside it; that separation rests on the source-level closure tests.
- `apps/extension/.output` is a build artifact and is not committed.
- `node --test tools/tooling-checks/*.test.mjs` has a failing manifest-kind wiring test (offenders `tools/chrome-e2e/liveWrongCommitLib.test.mjs` and `tools/chrome-e2e/wrongCommitCheckLib.test.mjs`). The reviewer found it also fails on a clean `origin/mvp-1.1`, so it is a pre-existing failure unrelated to this PR; the new tests pass in that run. Whether hosted CI runs that command is NOT_VERIFIED.
