# CIB-22: pyright browser build + in-memory FS vs native pyright (ADR-0003 spike steps 1-2)

Status against "browser output IDENTICAL to native pyright 1.1.414": **FAIL** (strictly, as specified). Cross-file import resolution works, and among the 2400 SAMPLED definition positions per run (the first 300 name usages per repo in path order, not a random sample) every position whose result is in the repo snapshot matched; every difference observed has a non-repo target (stdlib typeshed revision, a bundled third-party stub set the browser build lacks, an unset platform). The 215 positions where both engines return nothing are not a match claim. Each cause was inferred from result paths and typeshed file hashes only; the platform cause is the only one confirmed by a change (pinning the browser's platform). Details below. Nothing here is accuracy vs ground truth (spike step 3 is not covered).

## What was built
- `pyright-fs/pyright-browser-inmemory-fs.patch` (89 lines incl. context; +25/-2 over 2 files) against microsoft/pyright **b9eda95a831ce0bb6a99d63ad2bebe1cfa6d2163** (checkout in `~/.cache/codebax-toolchain/src/pyright`, `packages/pyright` reports 1.1.415). `BrowserFileSystem.setSnapshot(files)` adds in-memory entries (an `inline` text field consulted by readFileSync/readFileRangeSync/statSync) and `worker.ts` exposes it as an LSP request `codebax/setSnapshot`. `git apply --check` is clean on the pristine tree. Built with `rspack build -c rspack.browser.config.js --output-path <dir>` (existing checkout, no new installs).
- `pyright-fs/prepare_snapshots.py`: mechanical repo selection, `gh api` tarballs, safe extraction (regular `*.py`/`*.pyi` members only, read as bytes, no symlinks), `ast` Name/Attribute occurrence extraction. Nothing from the repos is executed or installed.
- `pyright-fs/run_pyright_fs.mjs`: same snapshot to (a) patched browser worker in headless Chromium (Playwright) and (b) native langserver over stdio (PATH holds only node, so no python/site-packages is found); same LSP sequence (initialize, didOpen of every file, definition x300, references x50 with includeDeclaration=true); compares normalized location sets (start+end range) per position. `summarize.py` aggregates.

## Environment
Intel Mac (i7-8850H, 16 GiB), macOS 15.7.9, Node 24.20.0, Playwright chromium-1200 headless (Chromium 143 per CIB-13 notes; the version string was not re-recorded). Native: pyright **1.1.414** (venv py-eval) and, as a control, native pyright built from the SAME commit b9eda95 (`rspack.config.js`, 1.1.415-dev). The control isolates integration from analyzer/typeshed version.

## Repos (DEV split only, 8 smallest by code_lines, no skips; tarball sha256 prefixes in `~/.cache/codebax-toolchain/corpus-spike/manifest.json`)
| repo | pinned sha | code_lines | .py/.pyi files |
|---|---|---|---|
| karpathy/nanochat | 92d63d4e8bb4 | 6574 | 36 |
| Zie619/n8n-workflows | 94007c1445d9 | 6699 | 14 |
| mingrammer/diagrams | 5a9e8af2d4e4 | 9017 | 272 |
| luongnv89/claude-howto | 5609e68a6ce8 | 10460 | 38 |
| FoundationAgents/OpenManus | 3309bf4e416f | 10531 | 90 |
| psf/requests | 3c7baaa05ab4 | 10742 | 37 |
| OpenBMB/VoxCPM | 300e4260b509 | 11427 | 53 |
| Z4nzu/hackingtool | c3a858990f1f | 12953 | 122 |

Occurrences: first 300 Name/Attribute identifier positions per repo (path order, then line/col) = 2400 definition queries; references at the first 50 in-repo definition sites per repo taken from native's definition results = 400 reference queries. Only .py/.pyi files are in the snapshot (no pyproject/pyrightconfig from the repos). Because only the first 300 usages in path order are used, large repos are sampled from their first few files only (e.g. diagrams: icon modules).

## Counts (2400 definition + 400 reference comparisons per run; results/ holds summary.json per run)
| run | native | browser config | def identical (non-empty / both-abstain) | def differs / one abstains | ref identical |
|---|---|---|---|---|---|
| A | 1.1.415 same commit | default | 2331 (2116 / 215) | 7 differs / 62 browser abstains / 0 native abstains | 400/400 |
| B | 1.1.415 same commit | +pythonPlatform Darwin injected | 2338 (2123 / 215) | 0 differs / 62 browser abstains | 400/400 |
| C | **1.1.414** (as specified) | default | 1838 (1623 / 215) | 500 differs / 62 browser abstains | 400/400 |

(Of the 2116 non-empty identical results in run A, recomputed from the committed `*.raw.json`: 1451 target only in-repo files, 663 only external files (typeshed), 2 mix both; the summary's `nativeInRepoDefs` counter of 1453 counts any location outside typeshed, hence includes the 2 mixed. "ref identical" includes 10 positions where both return nothing.)

Differences: each run's per-position data is committed (`results/<run>/*.raw.json`, all positions, and `*.diffs.json`, differing positions only); run B's diffs hold only cause 1, run A's also cause 2, run C's also cause 3. Reproducible with the commands below:
1. 62 definitions, all in psf/requests (61 resolve to `stubs/Pygments`, 1 to `stubs/setuptools`; docs/_themes/flask_theme_support.py, setup.py): native resolves to bundled third-party stubs under `typeshed-fallback/stubs/`; the browser build only ships `stdlib/`, so it abstains. Cause determined from the native target path; not confirmed by rebuilding with stubs.
2. 7 definitions in nanochat (os.path.join): browser returned `ntpath` + `posixpath` overloads, native `posixpath` only. The browser host reports no platform so sys.platform branches are not narrowed. Injecting `{"pythonPlatform":"Darwin"}` into the BROWSER only (run B) removes all 7; native is not pinned and uses its host platform, which is Darwin, so the match means "browser pinned to the host's platform". A product must therefore pin a platform (our injected config, not part of any repo).
3. Run C only, 500 definitions (8 more "layout" cases similar to 2): stdlib targets in typeshed differ by line numbers because the 1.1.414 bundle and the b9eda95 bundle contain different typeshed revisions (file hashes differ). Not an integration effect: it disappears against the same-commit control.
Self-consistency: run B repeated once, 0 of 16 (engine, repo) result sets differed.

## Performance (single machine, not a benchmark)
Browser worker ready (spawn to `pyright/ready`, includes headless Chromium page and worker start): median 637 ms (A) / 906 ms (B) / 847 ms (C), range 568-1309 ms. `setSnapshot` of 14-272 files: 31-126 ms. Peak JS heap of the worker, sampled via CDP `Runtime.getHeapUsage` every 10 queries (a sampled lower bound of the true peak, JS heap only, excludes wasm/other): 81-134 MB across repos and runs. Per-repo median request latency in the browser, from the committed summaries: definition 1.56-2.39 ms across all runs; references 3.7-12.7 ms in run A and 4.3-63 ms in runs B and C (diagrams, OpenManus and hackingtool are the slow ones, about 48-67 ms); native definition about 0.5 ms.

## Commands
```
python3 -I benchmarks/mvp1/pyright-fs/prepare_snapshots.py <repo> ~/.cache/codebax-toolchain/corpus-spike 8
cd ~/.cache/codebax-toolchain/src/pyright && git apply <repo>/benchmarks/mvp1/pyright-fs/pyright-browser-inmemory-fs.patch
cd packages/pyright && npx rspack build -c rspack.browser.config.js --output-path ~/.cache/codebax-toolchain/out/pyright-cib22
PLAYWRIGHT_BROWSERS_PATH=~/.cache/codebax-toolchain/browsers [PIN_PLATFORM=Darwin] node benchmarks/mvp1/pyright-fs/run_pyright_fs.mjs ~/.cache/codebax-toolchain/corpus-spike ~/.cache/codebax-toolchain/out/pyright-cib22 <native pyright npm pkg dir> <out dir>
python3 -I benchmarks/mvp1/pyright-fs/summarize.py <out dir>
```
Native dirs: 1.1.414 = `py-eval/lib/python3.12/site-packages/pyright/dist`; control = `rspack build -c rspack.config.js --mode production --output-path ...` plus copied `langserver.index.js`/`package.json` and `dist` symlink.

## Not verified / caveats
- Provenance hygiene: the raw `summary.json` files recorded an absolute home-directory prefix in `browserDist`; the prefix was replaced by `~` before commit (no other byte of the raw results was changed).
- Accuracy vs ground truth (step 3), organic multi-edit/incremental behaviour, didOpen-less workspace discovery, `pyright-internal` config files from repos, Windows/Linux platform behavior, large repos (largest 272 files), index-build time, offscreen-document memory, the wasm-unsafe-eval/CSP question, extension integration.
- A harness bug found and fixed mid-spike: native was initially given the browser's virtual root URI (it then failed to resolve local imports); results above are from after the fix. Earlier smoke numbers are discarded.
- Cause labels for differences are heuristics from result paths/hashes (the harness labels a browser abstention as "stub absent" from the `typeshed:stubs/` path prefix alone); causes 1 and 3 were not confirmed by rebuilding with the stubs or with a matching typeshed.
- Patch limits (spike only): `setSnapshot` has no reset (a second call overwrites or adds entries without removing stale ones; a product needs one), `statSync` size uses UTF-16 length, and `readFileRangeSync` re-encodes the whole string per call.
- Only the first 300 usages per repo in path order and 50 reference sites per repo were compared (reference sites chosen from native results, so a site where native finds no in-repo definition is never queried).
