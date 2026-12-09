# CIB-38 acceptance audit (slice: tools gates, exclusion manifest, boundaries, reproducible build)

Base: `origin/mvp-1.0` at `0a4c8ecf`. Branch head at the time of the commands below: `570a06bb` unless a row says otherwise. Ticket text: extend Biome and strict tsc to maintained tools/bench code; documented exclusions (fixtures, generated, archived experiments); CI tiers (fast PR vs heavy benchmark tier); acceptance: CI fails on a seeded lint/type error in tools, exclusion list reviewed, no weakening of existing gates. Licence and vulnerability scanning overlap CIB-32 and are not redone (see `docs/engineering/evidence/CIB-32/`).

Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. A local run is never reported as hosted CI.

## What already gated tools on mvp-1.0 (read, not changed)
- `biome.json` includes `apps/**` and `tools/{bench,chrome-e2e,fixture-preview,panel-driver,pyright-browser,quality-gates,scorer,ticket-id}/**`; `pnpm lint` runs `biome check --error-on-warnings`.
- tsc: `typecheck` scripts exist for `tools/bench` (main and probe configs), `tools/pyright-browser`, `tools/scorer`; root `pnpm typecheck` filters `tools/*`.
- Exclusion manifest for unlinted JS/TS: `tools/quality-gates/exclusions.json`, enforced by `coverage.test.mjs` in the `ci.yml` step `node --test tools/quality-gates/*.test.mjs`.
- Relative-import boundaries for tools: `tools/quality-gates/tool-boundaries.mjs`.
- Tiers: documented in `docs/engineering/QUALITY-GATES.md` ("What runs where", "Why tier 2 is not hosted CI").

## Criteria
| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Biome covers maintained tools code | PASS | `pnpm lint` exit 0, 587 files, at `570a06bb`. Python tools (`campaign`, `merge-policy`, `scorer/*.py`) are covered by ruff/pyright, not Biome (unchanged). |
| 2 | Strict tsc covers maintained tools/bench | PASS | `pnpm typecheck` exit 0 at `570a06bb` (bench main and probe configs, pyright-browser, scorer, extension). |
| 3 | Strict tsc covers every maintained tools TypeScript file | FAIL (gap recorded, not closed) | New check `tools/tooling-checks/gates.test.mjs` finds 4 uncovered groups: `tools/chrome-e2e/swHarness.ts`, `tools/fixture-preview/*.ts`, `tools/pyright-browser/overlay/*.ts` (compiled in pyright's tree), `tools/pyright-browser/vitest.config.ts`. Each is now a reviewed entry with a reason in `tools/tooling-checks/exclusions.json`. Closing needs a new package or root tsconfig plus CI wiring: proposal section 3. Plain `.mjs` files are not type-checked at all (NOT_VERIFIED how many findings `checkJs` would raise). |
| 4 | Explicit documented exclusions for lint (fixtures, generated, archived) | PASS (pre-existing) | `tools/quality-gates/exclusions.json` plus the "Explicit exclusions" section; `node --test tools/quality-gates/*.test.mjs` passes at `570a06bb` (142 pass, 0 fail together with the new tests). |
| 5 | Explicit exclusions for typecheck and for test wiring | PASS (this slice) | `tools/tooling-checks/exclusions.json` (`typecheck`, `tests`, `bare`), every entry with a reason, stale entries and wrong kinds fail. `node --test tools/tooling-checks/*.test.mjs`: 24 pass, 0 fail. |
| 6 | Exclusion list reviewed | NOT_VERIFIED | Needs a human reviewer of this PR; the lint list was reviewed in earlier PRs, the new typecheck/tests/bare lists are first proposed here. |
| 7 | Test wiring: tool tests actually run per PR | FAIL (gap recorded, not closed) | 39 test files under `tools/` are not run per PR (47 are): 27 only by path-filtered workflows (`chrome-e2e.yml`, `pyright-overlay-build.yml`), 12 by no workflow (`tools/chrome-e2e/extras*/`, `live-canary/`, `tools/ticket-id/`, and the new `tools/tooling-checks/`). Recorded with kind and reason; wiring needs a protected `ci.yml` edit (proposal sections 1 and 2). |
| 8 | Tools import boundaries | PASS for relative imports (pre-existing); PASS for bare packages (this slice, local) | `tool-boundaries.test.mjs` real-tree test passes. New bare-package policy: undeclared non-built-in imports fail; two string fixtures are allow-listed with reasons. Remaining gaps (non-literal specifiers, `fs`/`new URL` reads, absolute specifiers, `docs/`/`corpus/` targets) stay in QUALITY-GATES.md "Not yet enforced" (cannot be fixed without editing protected `tool-boundaries.mjs`). |
| 9 | CI fails on a seeded lint/type error in tools | PASS locally; NOT_RUN on hosted CI | `seeded.test.mjs`: biome rejects a seeded `debugger` and accepts a clean control in each of the 9 Biome-covered tools dirs; tsc rejects a seeded type error in `tools/bench/src`, `tools/pyright-browser/src`, `tools/scorer`. Mutation check: removing `tools/scorer/**` from `biome.json` or breaking the scorer tsconfig include made the matching tests fail. Hosted run needs a throwaway PR: proposal section 6. |
| 10 | CI tiers (fast PR vs heavy benchmark tier, not per PR) | PASS (pre-existing documentation and structure) | QUALITY-GATES.md tiers table; heavy benchmarks are manual and not in any workflow. |
| 11 | Reproducible build check | PASS locally (one machine); NOT_RUN in hosted CI | `node tools/tooling-checks/repro-build.mjs` at `0a4c8ecf` plus this slice's script: "reproducible: 10 files identical across two builds" (about 22 s). Different machine or toolchain: NOT_VERIFIED. Not wired in CI: proposal section 4. |
| 12 | Performance regression thresholds beyond the 5 KB content-script budget | DEFERRED | Design in proposal section 5; needs an owner decision on which sizes are budgets. |
| 13 | No weakening of existing gates | PASS | No existing gate file, workflow, threshold or exclusion entry was edited. Edits to existing files: `biome.json` (adds one include, `tools/tooling-checks/**`), `apps/extension/scripts/bundleIsolation.ts` (adds `tooling-checks` to the tool-name list that the built-output guard forbids; required by its in-step test), `docs/engineering/QUALITY-GATES.md`. |
| 14 | Hosted CI on the PR head | see PR | Recorded in the PR description and the final report, not here. |

## Commands (all at the stated revision, exit status 0 unless noted)
- `pnpm lint` at `570a06bb`: exit 0.
- `pnpm typecheck` at `570a06bb`: exit 0.
- `pnpm test` at `570a06bb`: exit 0 (extension 5849 pass, 4 skipped, 6 todo; bench 192; pyright-browser 430; scorer 9 pass, 23 skipped).
- `node --test tools/tooling-checks/*.test.mjs tools/quality-gates/*.test.mjs tools/panel-driver/*.test.mjs` at `570a06bb`: 142 pass, 0 fail.
- Mutation checks of `lib.mjs` (seven mutations: skip declared-dependency check, skip stale bare entry, ignore tsconfig exclude, ignore double match, ignore stale manifest entry, treat every test as per-PR, break `**` globs): each failed at least one test; one no-op mutation (a redundant replace) correctly did not.
- Not run: the full browser e2e, the Python suites (not touched), `pre-commit run --all-files` (no pre-commit config in this repository).
