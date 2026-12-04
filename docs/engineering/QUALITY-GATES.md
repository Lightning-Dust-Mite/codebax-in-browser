# Quality gates and execution tiers (CIB-38, epic CIB-35)

## What runs where
| Tier | When | What | Where |
| --- | --- | --- | --- |
| 1 Fast PR gate | every PR (CI `checks` job) | whitespace, secrets/home-path scan, JSON parse, Python scorer unit tests, `ruff` + `pyright`, `biome check --error-on-warnings` (`apps/**`, `tools/bench/**`, `tools/chrome-e2e/**`, `tools/panel-driver/**`, `tools/pyright-browser/**`, `tools/quality-gates/**`, `tools/scorer/**`; some recommended rules (e.g. `noExplicitAny`, `noUnusedVariables`) are warnings that exit 0 without the flag; infos stay non-failing), strict `tsc` and vitest for `apps/extension`, `tools/bench` and `tools/scorer`, extension build + manifest lint + content-script size gate | `.github/workflows/ci.yml` (plus `node --test tools/quality-gates/*.test.mjs`, the exclusion guard) |
| 2 Heavy benchmarks | manual, on the measurement host only (never per PR, never hosted CI; see "Why tier 2 is not hosted CI") | browser measurement runs (`tools/bench` V2; the V1 cold-click runner is `benchmarks/mvp0/run_coldclick.mjs` today, archived JS, and its typed successor lands with CIB-19), real-github.com navigation, large-corpus eligibility/scoring, analyzer comparisons | admission-checked, one heavy job at a time; raw output committed under `benchmarks/*/…-data/` with provenance; the tier-1 tests of the harness itself run in CI |
| 3 Release candidate | before any release decision | full Gate A-H evidence, independent reviews, security/privacy review | tracked per version in Jira |

## Coverage of the fast tier
| Area | Lint/format | Strict types | Tests |
| --- | --- | --- | --- |
| `apps/extension` (runtime + gate modules) | Biome | strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noImplicitReturns, noFallthroughCasesInSwitch, noUnusedLocals, noUnusedParameters | vitest (URL parsing, manifest lint rules with negative controls, size gate) |
| `tools/bench` | Biome | same flags plus `verbatimModuleSyntax` | vitest (60): sampling, settle, collector ordering, cleanup, schema, args, outcome, browser teardown, probe service worker, probe manifest |
| `tools/scorer` (TypeScript helpers) | Biome | same flags plus `verbatimModuleSyntax`, `allowImportingTsExtensions` and `erasableSyntaxOnly` (scripts run under Node type stripping) | vitest: position conversion, token columns, candidate dedupe, occurrence parsing; `ts_eval.ts` main loop only by a byte-identical fixture comparison, not a unit test |
| `tools/scorer` (Python) | ruff (`pyproject.toml`) | pyright (pinned in CI) | unittest: scorer, stats, corpus query/eligibility/admission/split, including tests that pin committed corpus files to their rule |

## Explicit exclusions (reviewed here, enforced by a test)
Every tracked JS/TS file in the repository (any directory, including new top-level ones) that Biome does not include must match exactly one entry of `tools/quality-gates/exclusions.json`, and every entry must match a tracked file. `tools/quality-gates/coverage.test.mjs` fails the fast tier otherwise, so adding an unlinted file, or widening the Biome include list over an excluded one, forces a reviewed manifest change. The test understands only the two Biome include forms used here (`dir/**`, `!**/name`) and fails on any other, so the guard cannot silently stop checking.
- `permanent`: `tests/fixtures/` (intentionally unusual code under test), `benchmarks/mvp0/**`, `benchmarks/mvp1/run_v2.mjs` and `v2-offscreen/` (ARCHIVED research/provenance JS, see AUDIT.md; not linted, not rewritten), `docs/discovery/mobile/prototype/js/` (tsc output).
- `gap` (should be linted, not yet; each names a ticket): the rest of `benchmarks/mvp1/` (V1 runner, `v1-coldclick`, `v1h`, `pyright-fs`, `sw-smoke`), `benchmarks/mobile-probe/` and `docs/discovery/mobile/prototype/src/`. Several carry node tests that CI does not run yet.
- Not JS/TS and so outside this guard: `benchmarks/**/evidence`, `v2-data`, `v2-ts-data`, `*-run1.json` (immutable raw measurements, never reformatted); Python is covered by ruff/pyright.
- Generated or third-party (excluded by negation in `biome.json`): `**/.output`, `**/.wxt`, `**/dist`, `**/node_modules`, `pnpm-lock.yaml`.

## Enforced runtime boundary (CIB-40)
`apps/extension/src/gates/boundaries.ts` (tested in `boundaries.test.ts`): every readable source file under `entrypoints/`, `src/`, `utils/`, `components/`, `composables/`, `hooks/`, `modules/` and `public/` (excluding tests and the exact path `src/gates/`) is checked for imports of Node built-ins, tooling/scripts/gate modules, test files, paths escaping the package, and bare packages other than `wxt/utils/*` and `wxt/browser`; a shipped file of a type the scanner cannot read (e.g. `.html`, `.vue`) fails the test until handled. Matching is import-level and comment-stripped; specifiers built at runtime, `importScripts`, `import.meta.glob` and imports inside HTML are not detected. The built bundle is also checked for `node:` modules and tooling paths. The gate logic lives in `src/gates/*` and `scripts/check-built.ts`, which neither entrypoint imports, and the content-script size gate (`size-gate.ts`) enforces a 5 KB gzip budget on the built bundle.

## Enforced tooling boundary (CIB-38)
`tools/quality-gates/tool-boundaries.mjs` (tested in `tool-boundaries.test.mjs`, run by the existing `node --test tools/quality-gates/*.test.mjs` step) scans every tracked JS/TS file under `tools/<name>/` and `apps/extension/scripts/` for relative imports, comment-stripped like `boundaries.ts`, and fails on: a tool importing `apps/` code outside a per-file allow-list (today only `tools/chrome-e2e/swHarness.ts`, into `src/analyzer/`, `src/snapshot` and `src/store/`); a tool importing another tool's files outside the allow-list (today only `tools/panel-driver/run.mjs` -> `tools/chrome-e2e/cdp.mjs`); a tool importing `benchmarks/`; an extension build script importing anything but `apps/extension/src/` and its own directory; any import escaping the repository. An allow-list entry no import uses fails the test, so exceptions cannot go stale. Each rule has a seeded in-memory fixture that must fail, and the real tree must pass. `tools/pyright-browser/overlay/` is skipped (copied into the pyright source tree, so its imports resolve there) and so are `fixtures/` and the gate's own test (it holds seeded violations as strings). The scorer's blind-module rules stay in `tools/scorer/test_corpus_independence.py`; the extension's own rules stay in `boundaries.ts`.

## Not yet enforced (tracked)
- Import boundaries for tools that are not relative-import shaped: bare-package policy for `tools/*`, `chrome.*` reachability from build scripts, and non-literal specifiers in `tools/*` (the relative-import rules below are enforced).
- Dependency licence and vulnerability scan, and a reproducible-build check (CIB-32).
- Performance regression thresholds beyond the content-script size budget (added with the first product bundle that has a baseline).
- Unit tests for the `ts_eval.ts` main loop (covered only by a byte-identical fixture comparison, see AUDIT.md).

## Why tier 2 is not hosted CI
- The V2 memory measurement reads per-process `footprint` on macOS; a hosted Linux runner cannot produce it, and runner hardware and neighbours vary, so its timings are not evidence for the Intel Mac target.
- V1 runs against the live github.com DOM, which changes without notice; a green/red CI signal there would measure GitHub, not the product.
- Both need a real browser with a real window system, a sequential single heavy lane and the host admission check (`scripts/memory-admission.py check --weight heavy`).

Consequences: tier 2 results are never a PR gate. Each run commits raw JSON with schema version and provenance (git commit, Chrome version, host, toolchain), keeps failed and aborted runs, and its analysis script reproduces the written result from the raw files. A claim that rests on tier 2 data must name the run and stay `NOT_VERIFIED` until the acceptance conditions in its ticket are met. If a hosted macOS runner is later shown to reproduce the host's numbers within a stated tolerance, a scheduled tier-2 job can be added as a regression signal, not as acceptance evidence.
