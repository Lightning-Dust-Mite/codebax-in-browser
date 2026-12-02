# Engineering audit (CIB-36, epic CIB-35)

Snapshot: `main` at the time of writing (2026-12-02). Purpose: classify every handwritten source file, record quality findings
and a decision per group (KEEP, PORT to strict TypeScript, ARCHIVE with provenance, ADD TESTS). Language percentages are not a
quality metric; the criteria are type safety, module boundaries, error handling, resource lifecycle, testability, reproducibility.

Approximate scan counts over `benchmarks/ tools/ apps/` (single-line `git grep` patterns, excluding markdown/JSON; a second
count differed by a few, so treat each as +-3): about 5-7 silent catch/ignore sites, 9-10 hardcoded loopback port literals, 9-10
`execSync` uses, 8 `process.exit` calls, 30-33 timer-based waits, 0 hardcoded home paths, 0 `any` / `@ts-ignore` in `apps/`.
Python (non-test), baseline BEFORE CIB-39 (scorer and corpus tools have since been fully typed and are pyright-clean; the `benchmarks/mvp0` figure below still holds): 6 of 16 defs had return annotations (`tools/scorer/score.py` 4 of 6, `lsp_eval.py` 2 of 10; `lsp_eval.py` is otherwise
mostly unannotated); `benchmarks/mvp0/*.py` has none.

## Classification and decision
| Glob | Class | Findings | Decision |
| --- | --- | --- | --- |
| `apps/extension/entrypoints/**`, `src/**` | Production runtime (TS, strict) | strict tsconfig incl. all eight flags; unit tests; size, manifest and boundary gates; no `any` | KEEP (flags added in CIB-38, boundary scan in CIB-40) |
| `apps/extension/{wxt.config.ts,tsconfig.json,package.json}` | Production build config | strict flags all set | KEEP (DONE, CIB-38) |
| `apps/extension/scripts/*` (was `*.mjs`) | Build/security validation scripts (JS) | `check-manifest.mjs` replaced by typed `src/gates/*` plus `scripts/check-built.ts` (thin runner, no direct test; the gate modules have tests); lint remains substring-based by design (documented as lint, not a control) | DONE (CIB-38/40) |
| `.github/workflows/ci.yml` | Engineering infra | single fast-tier job: scorer unit tests, ruff, pyright, Biome, strict tsc, vitest (extension, bench, scorer), build and gates; heavy tier is local by design (QUALITY-GATES.md) | KEEP (tier split documented, CIB-38) |
| `tools/scorer/score.py`, `lsp_eval.py`, `test_score.py` | Release acceptance tooling (Python) | scorer rules tested; typed, ruff + pyright clean in CI; the `score.py` module docstring now matches the label rules | DONE (CIB-39) |
| `tools/scorer/pos.mjs`, `ts_eval.mjs`, `pos.test.mjs` | Release acceptance tooling (JS) | UTF-16/code-point conversion has 4 tests; `ts_eval.mjs` main loop untested; untyped | DONE (CIB-39): ported to strict TS as `pos.ts`, `pos.test.ts` (vitest), `ts_eval.ts`; `ts_eval.ts` output on `tests/fixtures/semantic` is byte-identical to the old `.mjs`; main loop still has no unit test |
| `benchmarks/mvp1/run_v2.mjs`, `v2-offscreen/{sw.js,off.js,manifest.json}` | Long-lived benchmark harness (JS) | produced the V2 run-1 evidence; superseded by the typed harness `tools/bench` (PR #13) with tests, schema v1 and provenance | ARCHIVE the JS (kept as evidence of the first runs); new measurements use `tools/bench` |
| `benchmarks/mvp0/{run_*,index_ts*,github_native_probe,octohint_probe,mem_probe,serve,ty_worker}.mjs` | Research experiments that produced ADR evidence | one-off scripts, hardcoded ports/paths, silent catches, duplicated browser-spawn and sampling logic | ARCHIVE: `benchmarks/mvp0/README.md` has a script/purpose table (no tool-version or ARCHIVED status columns yet; `benchmarks/mvp1/` has no README: PENDING); reuse only through the typed bench library; do NOT rewrite (evidence immutability) |
| `benchmarks/mvp0/ext-*/**` | Experiment extensions (JS) | throwaway MV3 probes | ARCHIVE |
| `benchmarks/mvp0/corpus_agree.py`, `gen_queries.py` | Research experiments (Python) | no annotations or tests | KEEP as archived; if reused for CIB-23, promote with types and tests |
| `benchmarks/mvp0/evidence/**`, `benchmarks/mvp1/v2-offscreen-headless-run1.json`, `V2-RESULTS.md`, `v2-data/**` | Raw measurement evidence | immutable | KEEP unchanged; never reformatted or rewritten (run 1 JSON and the results document stay untouched by the port) |
| `tests/fixtures/semantic/**` | Semantic fixtures (py/ts) | intentionally unusual code; labels.json validated by the scorer | EXCLUDE from lint/format (explicit list) |
| `biome.json`, `package.json`, `pnpm-workspace.yaml` | Config | Biome and workspace now cover `apps/**`, `tools/bench/**`, `tools/scorer/**` | DONE (CIB-38) |
| `pnpm-lock.yaml`, `.output/`, `.wxt/` | Generated/third-party | frozen lockfile in CI | EXCLUDE |

## Cross-cutting findings (each is a ticket under CIB-35)
1. Measurement code carried acceptance claims without typed contracts, tests or schema. RESOLVED for new runs by `tools/bench` (CIB-37, PR #13). Confirmed defect class: V2 run 1
   was invalid because the baseline was sampled before the browser settled and the `pre` sample raced `createDocument` (see V2-RESULTS.md); a unit test on ordering would have caught the race.
2. Gates stopped at `apps/**`. RESOLVED for `tools/bench` and `tools/scorer` (Biome, strict tsc, vitest); the archived `benchmarks/**` JS stays excluded by decision.
3. Dependency-boundary and bundle-isolation check: RESOLVED for the extension runtime (CIB-40: `src/gates/boundaries.ts`, tested, plus a built-bundle check). Import-boundary rules for `tools/*` remain open.
4. Silent failure patterns (ignored fetch errors, `catch {}` around process inspection) can turn a measurement failure into a
   plausible number. RESOLVED for `tools/bench`: the typed sampler reports `ok | exited | failed` per process and unreliable samples never count as valid.
5. Python tooling was typed but unlinted. RESOLVED (ruff + pyright in CI). Python stays Python; no migration for language statistics.

## Exceptions policy
Handwritten JS/MJS outside the extension is allowed only if listed here as ARCHIVE (research evidence with provenance) or as a
documented tooling-compatibility exception. New or maintained JavaScript-ecosystem tooling is strict TypeScript (Python tooling stays Python with proportionate types, lint and tests). Rust/WASM only with measured benefit
(none required so far).

## Out of scope
Cosmetic mass migration; rewriting historical experiments or measurement data; directory restructuring for consistency alone.
