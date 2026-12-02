# MVP 0.0 benchmark and probe harnesses

Throwaway measurement scripts behind `docs/discovery/RESULTS.md`. The static-server runners were refactored after the original measurements (shared `serve.mjs`, loopback origin `127.0.0.1` instead of `localhost`, awaited listen); after the refactor `run_index_lookup`, `run_pyright_browser`, `run_ty_browser` and `mem_probe` were re-run once and gave consistent values (index lookup p95 0.2 ms; ty first query 34 ms; pyright definition p50 0.8-1.2 ms) but those re-runs are not archived; other scripts are unchanged. Raw payloads that exist are under `evidence/`. They are evidence tooling, not product code, and are NOT run in CI.
Results were taken on one machine (macOS x86_64, Chrome for Testing 143) and carry the caveats stated in RESULTS.md.

Requirements (not vendored): Node 24 with `playwright` 1.57 + its Chromium, Python 3 (stdlib only for the scripts here), and for the analyzer runs the analyzer builds described in RESULTS.md (pyright `build:browser`, ruff `ty_wasm`, pyrefly `pyrefly_wasm`, TypeScript 5.9). Pinned native versions: pyright 1.1.414, ty 0.0.115, pyrefly 1.5.1.

| script | purpose (RESULTS.md section) |
|---|---|
| `gen_queries.py` | emit per-project query files from `tests/fixtures/semantic/labels.json` |
| `run_ty_browser.mjs`, `ty_worker.mjs`, `run_pyright_browser.mjs`, `run_pyrefly_wasm.mjs` | browser/WASM analyzers over the fixtures (CIB-13) |
| `corpus_agree.py` | 3-engine agreement study on a pinned real repo (no ground truth claimed) |
| `index_ts.mjs`, `index_ts_eval.mjs`, `run_index_lookup.mjs` | persisted occurrence-index prototype: build, validate against labels, IndexedDB lookup latency |
| `ext-lifecycle/`, `ext-swlife/`, `ext-coldclick/`, `ext-offscreen/` + `run_*.mjs` | throwaway MV3 probe extensions: CORS/storage, service-worker idle termination (no debugger attached), warm vs cold click path, offscreen-document memory (`ext-offscreen/pyright/` must be copied in by hand from pyright's `packages/pyright/dist/playground` build before running and is git-ignored) |
| `serve.mjs` | shared static server for the browser runners: binds 127.0.0.1 only, resolves and contains every path under its configured roots |
| `mem_probe.mjs` | process-tree RSS attribution (coarse) |
| `github_native_probe.mjs`, `octohint_probe.mjs` | GitHub-native navigation and Octohint on public pages, no login |
| `evidence/` | screenshots and panel dumps from those probes |

Chrome 137+ ignores `--load-extension` unless launched with `--disable-features=DisableLoadExtensionCommandLineSwitch` (Playwright adds it). A debugger-attached browser keeps MV3 service workers alive, so lifecycle measurements must run without CDP.
