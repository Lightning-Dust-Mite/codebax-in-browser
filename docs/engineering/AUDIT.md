# Engineering audit (CIB-36, epic CIB-35)

Snapshot: `main` at the time of writing (2026-12-02). Purpose: classify every handwritten source file, record quality findings
and a decision per group (KEEP, PORT to strict TypeScript, ARCHIVE with provenance, ADD TESTS). Language percentages are not a
quality metric; the criteria are type safety, module boundaries, error handling, resource lifecycle, testability, reproducibility.

Approximate scan counts over `benchmarks/ tools/ apps/` (single-line `git grep` patterns, excluding markdown/JSON; a second
count differed by a few, so treat each as +-3): about 5-7 silent catch/ignore sites, 9-10 hardcoded loopback port literals, 9-10
`execSync` uses, 8 `process.exit` calls, 30-33 timer-based waits, 0 hardcoded home paths, 0 `any` / `@ts-ignore` in `apps/`.
Python (non-test): 6 of 16 defs have return annotations (`tools/scorer/score.py` 4 of 6, `lsp_eval.py` 2 of 10; `lsp_eval.py` is otherwise
mostly unannotated); `benchmarks/mvp0/*.py` has none.

## Classification and decision
| Glob | Class | Findings | Decision |
| --- | --- | --- | --- |
| `apps/extension/entrypoints/**`, `src/**` | Production runtime (TS, strict) | strict tsconfig incl. noUncheckedIndexedAccess/exactOptionalPropertyTypes; 39 unit tests; size and manifest gates; no `any` | KEEP. Add `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals/Parameters` (CIB-38) |
| `apps/extension/{wxt.config.ts,tsconfig.json,package.json}` | Production build config | strict flags set (strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride); not yet noImplicitReturns/noFallthroughCasesInSwitch/noUnusedLocals/noUnusedParameters | KEEP; add the missing flags (CIB-38) |
| `apps/extension/scripts/*.mjs` | Build/security validation scripts (JS) | `check-manifest.mjs` lint is substring-based (documented as lint, not a control); no tests; run in `pnpm build` | PORT to TS with tests (CIB-38) |
| `.github/workflows/ci.yml` | Engineering infra | Single job; gates cover scorer tests, JSON, whitespace, secrets scan, extension lint/typecheck/test/build | KEEP; add tier split (CIB-38) |
| `tools/scorer/score.py`, `lsp_eval.py`, `test_score.py` | Release acceptance tooling (Python) | scorer rules tested (18 tests); partial annotations; no linter/type checker in CI; docstring contradicts labels on overload implementation | KEEP Python; add types, ruff, mypy/pyright, fix docstring (CIB-39) |
| `tools/scorer/pos.mjs`, `ts_eval.mjs`, `pos.test.mjs` | Release acceptance tooling (JS) | UTF-16/code-point conversion has 4 tests; `ts_eval.mjs` main loop untested; untyped | DONE (CIB-39): ported to strict TS as `pos.ts`, `pos.test.ts` (vitest), `ts_eval.ts`; `ts_eval.ts` output on `tests/fixtures/semantic` is byte-identical to the old `.mjs`; main loop still has no unit test |
| `benchmarks/mvp1/run_v2.mjs`, `v2-offscreen/{sw.js,off.js,manifest.json}` | Long-lived benchmark harness (JS) | produced the V2 evidence; correctness fixes applied in PR #8; blocking `execSync` sampling; hardcoded port 47834; no tests; provenance (Chrome/pyright versions) not recorded; `p.kill()` signals parent only | PORT to typed bench library with tests and schema (CIB-37); old JS marked ARCHIVED-PENDING-PORT |
| `benchmarks/mvp0/{run_*,index_ts*,github_native_probe,octohint_probe,mem_probe,serve,ty_worker}.mjs` | Research experiments that produced ADR evidence | one-off scripts, hardcoded ports/paths, silent catches, duplicated browser-spawn and sampling logic | ARCHIVE: each directory gets a README status table (file, produced which evidence, tool versions, status ARCHIVED) added by CIB-37/CIB-38; reuse only through the typed bench library; do NOT rewrite (evidence immutability) |
| `benchmarks/mvp0/ext-*/**` | Experiment extensions (JS) | throwaway MV3 probes | ARCHIVE |
| `benchmarks/mvp0/corpus_agree.py`, `gen_queries.py` | Research experiments (Python) | no annotations or tests | KEEP as archived; if reused for CIB-23, promote with types and tests |
| `benchmarks/mvp0/evidence/**`, `benchmarks/mvp1/v2-offscreen-headless-run1.json`, `V2-RESULTS.md`, `v2-data/**` | Raw measurement evidence | immutable | KEEP unchanged; never reformatted or rewritten (run 1 JSON and the results document stay untouched by the port) |
| `tests/fixtures/semantic/**` | Semantic fixtures (py/ts) | intentionally unusual code; labels.json validated by the scorer | EXCLUDE from lint/format (explicit list) |
| `biome.json`, `package.json`, `pnpm-workspace.yaml` | Config | Biome covers `apps/**` only; workspace `apps/*` only | EXTEND to maintained tools (CIB-38) |
| `pnpm-lock.yaml`, `.output/`, `.wxt/` | Generated/third-party | frozen lockfile in CI | EXCLUDE |

## Cross-cutting findings (each is a ticket under CIB-35)
1. Measurement code carries acceptance claims but has no typed contracts, tests or schema (CIB-37). Confirmed defect class: V2 run 1
   was invalid because of an acknowledgement-before-sample race that a unit test on ordering would have caught.
2. Gates stop at `apps/**` (CIB-38). Tools and benchmarks are not linted, type-checked or tested except the scorer.
3. No dependency-boundary or bundle-isolation check (CIB-40): nothing prevents tooling from being imported by extension code.
4. Silent failure patterns (ignored fetch errors, `catch {}` around process inspection) can turn a measurement failure into a
   plausible number; the typed sampler must distinguish "process exited" from "footprint failed" from a valid zero.
5. Python tooling is proportionally typed but unlinted (CIB-39). Python stays Python; no migration for language statistics.

## Exceptions policy
Handwritten JS/MJS outside the extension is allowed only if listed here as ARCHIVE (research evidence with provenance) or as a
documented tooling-compatibility exception. New or maintained JavaScript-ecosystem tooling is strict TypeScript (Python tooling stays Python with proportionate types, lint and tests). Rust/WASM only with measured benefit
(none required so far).

## Out of scope
Cosmetic mass migration; rewriting historical experiments or measurement data; directory restructuring for consistency alone.
