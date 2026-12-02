# Quality gates and execution tiers (CIB-38, epic CIB-35)

## What runs where
| Tier | When | What | Where |
| --- | --- | --- | --- |
| 1 Fast PR gate | every PR (CI `checks` job) | whitespace, secrets/home-path scan, JSON parse, Python scorer unit tests, `ruff` + `pyright`, `biome check` (`apps/**`, `tools/bench/**`, `tools/scorer/**`), strict `tsc` and vitest for `apps/extension`, `tools/bench` and `tools/scorer`, extension build + manifest lint + content-script size gate | `.github/workflows/ci.yml` |
| 2 Heavy benchmarks | manual, on the measurement host only (never per PR, never hosted CI; see "Why tier 2 is not hosted CI") | browser measurement runs (`tools/bench` V2, `benchmarks/mvp1/run_v1.mjs`), real-github.com navigation, large-corpus eligibility/scoring, analyzer comparisons | admission-checked, one heavy job at a time; raw output committed under `benchmarks/*/…-data/` with provenance; the tier-1 tests of the harness itself run in CI |
| 3 Release candidate | before any release decision | full Gate A-H evidence, independent reviews, security/privacy review | tracked per version in Jira |

## Coverage of the fast tier
| Area | Lint/format | Strict types | Tests |
| --- | --- | --- | --- |
| `apps/extension` (runtime + gate modules) | Biome | strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noImplicitReturns, noFallthroughCasesInSwitch, noUnusedLocals, noUnusedParameters | vitest (URL parsing, manifest lint rules with negative controls, size gate) |
| `tools/bench` | Biome | same flags plus `verbatimModuleSyntax` | vitest (60): sampling, settle, collector ordering, cleanup, schema, args, outcome, browser teardown, probe service worker, probe manifest |
| `tools/scorer` (TypeScript helpers) | Biome | same flags plus `erasableSyntaxOnly` | vitest: position conversion, token columns, candidate dedupe, occurrence parsing; `ts_eval.ts` main loop only by a byte-identical fixture comparison, not a unit test |
| `tools/scorer` (Python) | ruff (`pyproject.toml`) | pyright (pinned in CI) | unittest: scorer, stats, corpus query/eligibility/admission/split, including tests that pin committed corpus files to their rule |

## Explicit exclusions (reviewed here, not silent)
Biome currently includes `apps/**`, `tools/bench/**` and `tools/scorer/**`, so every other path is excluded by not being included; listing them makes that a decision, and keeps them excluded if the include list is widened.
- `tests/fixtures/**`: intentionally unusual code under test; never formatted or linted.
- `benchmarks/mvp0/**`, `benchmarks/mvp1/{run_v2.mjs,v2-offscreen}`: ARCHIVED research/provenance JS (see AUDIT.md); not linted, not rewritten.
- `benchmarks/**/evidence`, `v2-data`, `v2-ts-data`, `*-run1.json`: immutable raw measurements.
- `**/.output`, `**/.wxt`, `**/dist`, `**/node_modules`, `pnpm-lock.yaml`: generated or third-party.

## Not yet enforced (tracked)
Runtime boundary scan (CIB-40; `src/gates/boundaries.*`): every readable source file under `entrypoints/`, `src/`, `utils/`, `components/`, `composables/`, `hooks/`, `modules/` and `public/` (excluding tests and the exact path `src/gates/`) is checked for imports of Node built-ins, tooling/scripts/gate modules, test files, paths escaping the package, and bare packages other than `wxt/utils/*` and `wxt/browser`; a shipped file of a type the scanner cannot read (e.g. `.html`, `.vue`) fails the test until handled. Matching is import-level and comment-stripped; specifiers built at runtime, `importScripts`, `import.meta.glob` and imports inside HTML are not detected. The built bundle is also checked for `node:` modules and tooling paths. Still not enforced: import-boundary rules for `tools/*` and a full dependency licence/vulnerability scan (CIB-32); Python lint/type checks and typed scorer helpers (CIB-39); performance
regression thresholds beyond the content-script size budget (added with the first product bundle that has a baseline);
reproducible-build check (CIB-32).

## Runtime overhead
The gate logic lives in `src/gates/*` and `scripts/check-built.ts`, imported by neither entrypoint; the built content script is
byte-identical in size before and after this change (1640 B gzip).

## Why tier 2 is not hosted CI
- The V2 memory measurement reads per-process `footprint` on macOS; a hosted Linux runner cannot produce it, and runner hardware and neighbours vary, so its timings are not evidence for the Intel Mac target.
- V1 runs against the live github.com DOM, which changes without notice; a green/red CI signal there would measure GitHub, not the product.
- Both need a real browser with a real window system, a sequential single heavy lane and the host admission check (`scripts/memory-admission.py check --weight heavy`).

Consequences: tier 2 results are never a PR gate. Each run commits raw JSON with schema version and provenance (git commit, Chrome version, host, toolchain), keeps failed and aborted runs, and its analysis script reproduces the written result from the raw files. A claim that rests on tier 2 data must name the run and stay `NOT_VERIFIED` until the acceptance conditions in its ticket are met. If a hosted macOS runner is later shown to reproduce the host's numbers within a stated tolerance, a scheduled tier-2 job can be added as a regression signal, not as acceptance evidence.
