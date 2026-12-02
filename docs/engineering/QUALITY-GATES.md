# Quality gates and execution tiers (CIB-38, epic CIB-35)

## What runs where
| Tier | When | What | Where |
| --- | --- | --- | --- |
| 1 Fast PR gate | every PR (CI `checks` job) | whitespace, secrets/home-path scan, JSON parse, Python scorer tests, Node scorer tests, `biome check` (apps; tools/bench joins when CIB-37 lands), strict `tsc` and unit tests (vitest) for `apps/extension` (tools/bench joins with CIB-37), extension build + manifest lint + content-script size gate | `.github/workflows/ci.yml` |
| 2 Heavy benchmarks | manual or scheduled on a developer machine (never per PR) | browser measurement runs (`tools/bench` V2/V1 runners), real-github.com navigation, large-corpus scoring, analyzer comparisons | admission-checked, one heavy job at a time; raw output committed under `benchmarks/*/…-data/` with provenance |
| 3 Release candidate | before any release decision | full Gate A-H evidence, independent reviews, security/privacy review | tracked per version in Jira |

## Coverage of the fast tier
| Area | Lint/format | Strict types | Tests |
| --- | --- | --- | --- |
| `apps/extension` (runtime + gate modules) | Biome | strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noImplicitReturns, noFallthroughCasesInSwitch, noUnusedLocals, noUnusedParameters | vitest (URL parsing, manifest lint rules with negative controls, size gate) |
| `tools/bench` | Biome (lands with CIB-37) | same flags (lands with CIB-37) | vitest: sampling, settle, collector ordering, cleanup, schema, probe manifest (lands with CIB-37) |
| `tools/scorer` (Python + 1 JS helper) | none yet (CIB-39) | none yet (CIB-39) | unittest (18) + node:test (4) |

## Explicit exclusions (reviewed here, not silent)
Biome currently includes only `apps/**` (plus `tools/bench/**` once CIB-37 lands), so these paths are excluded by not being included; listing them makes that a decision, and keeps them excluded if the include list is widened.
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
