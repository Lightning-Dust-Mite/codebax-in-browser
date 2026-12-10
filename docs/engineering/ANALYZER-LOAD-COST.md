# Analyzer load cost and lazy loading (CIB-121)

Status: engineering measurement note. It adds no policy and changes no product behaviour or budget. ADR-0018 gap G5 and ADR-0010 own the design; ADR-0020 owns bundle isolation.

## 1. What is proven by tests (no network, injected spies, negative controls)

| Claim | Test | Negative control in the same file |
|---|---|---|
| A TypeScript request reads the compiler libs and runs the TS analyzer, never the Python analyzer | `src/analyzer/lazyProviderLoading.test.ts` | the Python request fires the Python spy and not the TS spies |
| A Python request never reads the TS libs nor runs the TS analyzer | same | the TS request fires them |
| Creating the Python analyzer and answering TypeScript constructs no worker (so no engine, no typeshed); the first Python job constructs one | same | the first Python job |
| A snapshot with no `.py`/`.pyi` file never spawns a worker | same | |
| The Python worker entry runs its engine loader (the one `importScripts` of the engine and typeshed) only on the first request, once | same | the first (malformed) message does trigger the loader |
| Only `entrypoints/pyWorker.ts` names the engine URLs among shipped source | same | seeded stray literal fails (mutation M5) |
| Import closures: the Python driver and worker entry reach no TS indexer module nor `typescript`; the TS analyzer host reaches no Python module; the offscreen handler reaches only `py/wirePyVerdict.ts` and `py/port.ts` | same | the walker finds the known TS and Python edges of the handler |
| The real offscreen entry spawns no worker for TypeScript, one pinned `new Worker("/pyWorker.js")` for Python, and never runs the TS analyzer for Python | `src/offscreenLazyProviders.test.ts` | the TypeScript request runs the TS analyzer once |

Mutation check (each applied to the product source, tests run, source restored): handler reads libs before routing (3 tests fail); Python driver gains a `typescript`-side import (1 fails); worker entry loads the engine at start (1 fails); handler gains an import of the Python driver (1 fails); TS host gains a Python import (2 fail); a stray engine URL in `src/` (1 fails); lib decode made lazy at the offscreen entry (the F1 test fails, as designed). A first version of the closure walker ignored side-effect imports (`import "x"`); the mutations exposed it and it was fixed.

## 2. Finding F1 (pinned, not fixed)

Update (CIB-121, G5 fix): `entrypoints/offscreen/main.ts` no longer decodes the TypeScript lib blob at start-up and no longer gates the port behind it. The decode runs once, on the first TypeScript request (`getLibFiles` returns a memoized promise); a Python request, and a cancel for a job still waiting on the decode, are not held behind it (`src/offscreenLazyProviders.test.ts`, `src/indexer/ts/offscreenHandlerLazyLibs.test.ts`; unit level, spies only). `entrypoints/analyzerWorker.ts` (Firefox) still decodes eagerly and is unchanged. NOT changed or measured: the offscreen chunk still statically contains the TypeScript compiler (section 3), so a Python-only session still loads and parses that chunk; the memory, start-up and reclamation effect of the lazy decode on a real runtime is NOT_RUN, and no improvement is claimed. Budgets are unchanged.

The Python side is lazy: no worker exists until the first Python job, and the engine and typeshed files are fetched by one `importScripts` inside that worker.

## 3. Measured load cost of the built extension

All numbers below are labelled; nothing else in this note is a measurement.

- Measured on: 2026-12-09.
- Command: `cd apps/extension && pnpm build` then `node scripts/analyzerLoadCost.ts` (script: `apps/extension/scripts/analyzerLoadCost.ts`; gzip level 9, as in `check-built.ts`).
- Revision: base `0edcb1dbeac253144a991462313ef88b3f2c84a8` (origin/mvp-1.1 at start of CIB-121). This change adds no shipped source, so the built bytes are those of that base; the PR head only adds tests, this script and this note.
- n = 1 build, one machine, deterministic sizes (not a timing; no variance estimate; no latency or memory number is claimed).
- Build flavour measured: Chromium (`chrome-mv3`), default build, Python engine NOT included (the engine is copied in only when `CODEBAX_PY_ENGINE_DIR` names the CI-built artifact; none was available locally).

| File | Role | Raw (B) | Gzip (B) | Named by |
|---|---|---|---|---|
| `chunks/offscreen-DjWaQ5nA.js` | TypeScript compiler, libs, handler, Python driver | 4 021 367 | 1 338 041 | `offscreen.html` |
| `pyWorker.js` | Python worker entry | 13 335 | 5 087 | the offscreen chunk (the one `new Worker`) |
| `pyright/codebaxEngine.js`, `pyright/typeshed-stdlib.js` | Python engine and typeshed | not in this build | not in this build | `pyWorker.js` only (by test, section 1) |
| other files (background, content, lazy, options, manifest, html, notices) | not analyzer assets | 240 356 total | 74 123 total | |

Page-load path for reference (existing gate output of the same build): bootstrap `content-scripts/content.js` 2130 B gzip; deferred `lazy.js` 19 119 B gzip. Neither contains an analyzer.

### Engine-included flavour

- Raw bytes declared by the committed lock `apps/extension/py-engine.lock.json` (not measured by this work): `codebaxEngine.js` 3 278 197 B, `typeshed-stdlib.js` 3 016 626 B, 6 294 823 B together.
- Gzip of the engine files, and any build that includes the engine: NOT_RUN (needs the CI-built artifact; this is the same NOT_VERIFIED the ADR-0020 note records for the engine build).
- Firefox flavour (`pnpm build:firefox`): NOT_RUN.

## 4. How to repeat

`pnpm build` (heavy; only after `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` prints ADMIT), then `node scripts/analyzerLoadCost.ts [--browser firefox] [--json]` from `apps/extension`. With the engine: set `CODEBAX_PY_ENGINE_DIR` to the pyright-overlay-build artifact directory before `pnpm build`.

## 5. Not covered

Memory per language, load latency, idle reclaim and cancel timing are not measured here (CIB-121 remainder; budgets unchanged). "Named by" is a text search for the file name in other built text files, a heuristic, not a module graph.
