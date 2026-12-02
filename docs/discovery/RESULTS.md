> **Superseded figures:** every accuracy table and per-engine precision/recall/coverage number below that was computed with scorer v1 (declaration echoes counted, 'ambiguous' answers unjudged) is superseded by the ERRATUM section at the end of this file; read the ERRATUM first.
> Reproduction from this commit alone is NOT_VERIFIED: the fixtures, scorer and harnesses arrive in follow-up PRs (CIB-11, CIB-16). Label corrections (CORRECTIONS.md) were found by inspecting pyright and TS LS output, so the v1 numbers for exactly those engines were inflated by the corrected labels: before the two corrections pyright (py) and TS LS (ts) each had one counted false positive (reference precision 0.909 instead of 1.0) [NOT_VERIFIED here: needs the harness from PR #2/#3]. Withdrawn/unsupported claims are struck in place.
> Path note: this log was written before the repository existed. `discovery/fixtures` -> `tests/fixtures/semantic/`, `discovery/scorer` -> `tools/scorer/`, `discovery/bench` -> `benchmarks/mvp0/` (imported by follow-up PRs under CIB-11/CIB-16). Measurements are single-machine (macOS x86_64), Chrome for Testing 143, and carry the caveats stated in each section; none is release evidence.

# MVP0 results log (preliminary; native, not browser)

Fixtures: discovery/fixtures (hand-labeled, tiny: 4 py symbols/14 occurrences... see labels.json). Scorer: discovery/scorer/score.py (unit tested).
Run on 2026-12-01, macOS x86_64. Versions: pyright 1.1.414, ty (pip, `ty: ok`), pyrefly 1.5.1, TypeScript 5.9.3 LanguageService (node, real FS host).
LSP adapter: scorer/lsp_eval.py; TS adapter: scorer/ts_eval.mjs.

| engine | def precision | def coverage | ref precision | ref recall |
|---|---|---|---|---|
| pyright | 1.0 | 0.93 | 1.0 | 1.0 |
| ty | 1.0 | 0.93 | 1.0 | 0.64 |
| pyrefly | 1.0 | 0.93 | 1.0 | 0.45 |
| TS LS | 1.0 | 1.0 | 1.0 | 1.0 |

Caveats: fixture set is tiny and covers only shadowing/import aliasing/re-export; numbers are NOT release evidence. ty/pyrefly lower recall is cross-file references via imports/aliases in the tested LSP versions (needs per-case breakdown + version pinning). Coverage 0.93 = one ref-only occurrence (`__all__` string) has no definition by design. Two label gaps (alias refs) found and fixed after inspecting analyzer output; labels were written before running, corrections justified by language semantics, not by matching analyzer output blindly.
Browser feasibility NOT yet tested (pyright web build, WASM of ty/pyrefly, TS LS in worker).

## CIB-12 prelim: TypeScript LS cost (node 24, macOS x86_64, noLib tiny project, 2026-12-01)
- typescript.js 9.1 MB raw, 1.63 MB gzip (v5.9.3); lib.es5.d.ts 218 KB raw; all 99 lib.*.d.ts needed for full typing (lib.dom.d.ts 1.9 MB).
- node require 251 ms; createLanguageService 0.7 ms; first definition 41 ms; warm findReferences avg 0.45 ms; RSS ~100 MB, heap 31 MB (process, not extension attribution).
- Design implication (hypothesis, to verify in browser): a live TS LS cannot meet idle <=30 MiB nor cold-click <=100 ms. Warm queries must be served from a persisted compact index (SCIP-like) produced by an on-demand worker that is then released. Content script must never load the analyzer.

## Fixture corpus v2 (2026-12-02) — dev/heldout, native LSP/API runs
Corpus: 33 labeled symbols (dev 20, heldout 13 symbol groups incl. missing-dep, namespace pkgs, Unicode+astral chars, TS path aliases, interface/type alias/private ctor param). Heldout labels were written before any analyzer ran on them; no heldout label has been edited (see CORRECTIONS.md). Adapters were frozen before heldout was viewed. Scorer: 8 unit tests pass. Configs: pyright `pyrightconfig.json`, ty `ty.toml`, pyrefly `pyrefly.toml` (equivalent extra search paths for the namespace-package case).

| split | engine | def prec | def cov | ref prec | ref recall |
|---|---|---|---|---|---|
| dev | pyright | 1.0 | 0.90 | 1.0 | 1.0 |
| dev | ty | 1.0 | 0.93 | 1.0 | 0.79 |
| dev | pyrefly | 1.0 | 1.0 | 0.92 | 0.63 |
| dev | TS LS | 1.0 | 1.0 | 1.0 | 1.0 |
| heldout | pyright | 1.0 | 0.85 | 1.0 | 0.86 |
| heldout | ty | 1.0 | 0.92 | 1.0 | 0.71 |
| heldout | pyrefly | 1.0 | 1.0 | 1.0 | 1.0 |
| heldout | TS LS | 1.0 | 1.0 | 1.0 | 1.0 |

Findings (per feature; small N, DO NOT select an analyzer from these):
- Imports/aliases: ty and pyrefly miss import-site references (`from x import y as z`, `__all__`) in dev; pyright finds all.
- Missing dependency: pyright abstains (unresolved) on `thing` from a missing package; pyrefly resolves to the import binding (accepted by label); ty abstains on one occurrence.
- Namespace packages: ty misses one import-site ref (b.py:1) even with extra-paths configured.
- Inheritance: pyrefly reports `g.run()` (g: GrandChild, resolves to Child.run) as a reference of Base.run — override-aware references; counted as FP under static-resolution label (product decision needed on virtual-method find-usages semantics).
- Overloads: pyrefly missed the reference to an overloaded function call site (m.py:33).
- Rankings differ between dev and heldout: with this N, differences are within label/design noise. Need larger realistic corpus before CIB-13 can conclude.
- All engines: 0 wrong definitions (precision 1.0) on these fixtures; no ambiguous results emitted.

## CIB-10 prelim: Octohint 3.0.0 built from source (2026-12-02; browser accuracy run still pending)
Build: `pnpm install --ignore-scripts --frozen-lockfile && pnpm build` (vite 5, 15 s). Source ~1.7k LOC, MIT, last commit 2024-09-07.
- manifest content_scripts matches `github.com/*`, `gist.github.com/*`, `gitlab.com/*`, `bitbucket.org/*` — injected on EVERY page of those hosts (no dormant mode).
- Content script chunk: 470,645 B raw / 137,979 B gzip (React bundled) = 2.7x the 50 KiB gzip budget; background service worker chunk 4,327,127 B raw / 1,166,838 B gzip (bundles TypeScript).
- Semantic engine = TS LS for TS/JS (+ CSS LS); every other language = token matching (src/services/simple.ts). No Python semantics, no commit-aware persisted index (issues: private repos, PR diffs open since 2017-2019).
- Implication: Octohint does not meet the Python requirement or the lightweight/dormant runtime requirement; adopting it would require re-architecture, i.e. a rewrite that keeps only its idea. Reusable: MIT licence, @typescript/vfs usage pattern. Remaining check before ADR: run it in Chromium on a public TS file for TS accuracy/latency vs GitHub native.

## CIB-13 browser feasibility leads (2026-12-02, source inspection only, not built yet)
- microsoft/pyright: root `package.json` has `build:browser` / `test:browser`; `packages/pyright` has `build:browser` = `rspack build -c rspack.browser.config.js`. Official browser build exists (supersedes stale `@typefox/pyright-browser`). TODO: build it, measure size/init/memory in a worker, check how it obtains typeshed stubs and a file system.
- astral-sh/ruff `crates/ty_wasm`: wasm-bindgen API with goto_definition, goto_declaration, goto_type_definition, goto_references, hover. Release build in progress (isolated toolchain rust 1.100.0 + wasm-pack 0.15.1 under <campaign toolchain dir>).
- facebook/pyrefly `pyrefly_wasm` (lib.rs, build.sh, bench.mjs): TODO build + measure.

## CIB-13: ty_wasm in a real Chromium worker (2026-12-02)
Build: astral-sh/ruff @ bb023e03 (2026-12-01), `wasm-pack build crates/ty_wasm --target web --release`, rust 1.100.0, 8m41s, nice 10, 4 jobs. Harness: discovery/bench (gen_queries.py, ty_worker.mjs, run_ty_browser.mjs), Chromium 143 headless shell (Playwright 1.57), module Worker, PositionEncoding.Utf32.
- Artifact: ty_wasm_bg.wasm 22,016,856 B raw, 8,758,581 B gzip -9 (install-size/download cost; lazy, never in content script).
- Worker lifecycle (this machine, x86_64 macOS): fetch 86 ms (localhost), WebAssembly.compile 38 ms, instantiate 6 ms; Workspace+openFile 5-53 ms per fixture project; wasm linear memory after queries 36.6 MB (JS heap not included, not total process RSS).
- Query latency on tiny fixtures: definition p50 0.2 ms, p95 32 ms, max 115 ms; references p50 0.1 ms, p95/max 141 ms; first query 36 ms. p95 is dominated by first-touch analysis of each project (cold), not steady state. NOT representative of real repos.
- Accuracy (browser ty_wasm from source HEAD): dev def prec 1.0 / cov 0.93 / ref recall 0.95; heldout def prec 0.91 (1 wrong) / ref recall 0.57. The heldout failures are the namespace-package case: the Workspace was constructed with `{}` options (no extra-paths equivalent, option schema not yet found), so `from shared.a import` is unresolved. Config-NOT-comparable; treat nspkg row as invalid for ty_wasm until configured. Missing-dep case abstains like pip ty.
- ~~Version effect: analyzer versions change results materially~~ (WITHDRAWN, see CORRECTION below): ty built from HEAD scored dev ref recall 0.95 vs the pip-installed ty 0.79 on the same fixtures; the cause is UNEXPLAINED (interface/harness differences are a hypothesis; code identity between pip 0.0.115 and ruff HEAD is not established). Pin versions for all comparisons.
- Memory 36.6 MB wasm alone already exceeds the 30 MiB idle-memory objective if kept resident; confirms the design requirement that the analyzer worker is released after indexing/queries and is not resident while idle. Analyzer-resident query latency is excellent; cold start (fetch+compile+init ~130 ms + first query ~36 ms) is close to the 100 ms cold-click budget on this tiny project, i.e. a persisted index for cold clicks stays a strong hypothesis (to be benchmarked).

## CIB-10: Octohint + GitHub native in real Chromium 143 (2026-12-02, public file, no login, n=1 probe)
Target: github.com/pd4d10/octohint @3682a1c `src/services/typescript.ts`, Cmd+click on `BaseService` at `extends BaseService` (line 15; definition lives in `./base`). Harness: discovery/bench/octohint_probe.mjs; evidence/octohint/*.png, probe.json.
1. Octohint 3.0.0 as built from source (`pnpm build`): content script FAILS to load in Chromium 143 — console: "Denying load of chrome-extension://…/assets/isArrayLike-….js. Resources must be listed in web_accessible_resources" and "Failed to fetch dynamically imported module …content-script.tsx…" (manifest uses `use_dynamic_url: true` via crxjs). Store build not tested.
2. With `use_dynamic_url` removed from a manifest COPY (harness workaround, recorded): content script loads, hover tooltip renders but with overlapping/garbled text over the code line; Cmd+click did NOT navigate to `base.ts` within 15 s (URL unchanged). GitHub's own native symbols side-panel opened instead ("All symbols — BaseService — 2 References, In this file: line 6, line 15") — that is GitHub native navigation, present with no extension.
3. Interpretation (limited): on today's GitHub blob UI the source-built Octohint did not deliver cross-file go-to-definition in this single probe; GitHub-native click gives a name-based in-file references panel and a "Search for this symbol" action (cross-file semantic precision not yet measured). One probe is not an accuracy measurement; accuracy comparison vs GitHub-native requires a labeled public-repo fixture and is still TODO.

## CIB-15 prelim: source-access endpoints (curl, unauthenticated, 2026-12-02; repo pd4d10/octohint @3682a1c, 1.36 MB tar.gz)
| endpoint | result |
|---|---|
| codeload.github.com/{repo}/tar.gz/{sha} | 200, 1,355,349 B; `access-control-allow-origin: https://render.githubusercontent.com` only => NOT fetchable from a page-origin script; must be fetched from extension context (host_permissions) — to verify in CIB-14 minimal extension |
| api.github.com/repos/{repo}/tarball|zipball/{sha} | 302 -> codeload legacy URL; ACAO `*` on the API hop, but redirect target again ACAO render.githubusercontent.com; costs 1 of 60/h unauthenticated core calls |
| api.github.com/.../git/trees/{sha}?recursive=1 | 200, 11.5 KB, ACAO `*`, counts 1 core call (60/h unauth) |
| raw.githubusercontent.com/{repo}/{sha}/{path} | 200, ACAO `*`, per-file, not API-rate-limited (separate throttling not measured) |
Unauthenticated API budget 60 req/h core, 10 search. Implications (hypotheses): whole-snapshot tarball via codeload (immutable SHA URL, no API quota when SHA already known from the page) + streaming gunzip/untar in the analysis worker with file/byte caps; private repos need a user-provided read-only token (api.github.com tarball with Authorization) — session-cookie reuse rejected. To verify: extension-context CORS behaviour with host_permissions, redirect+auth header behaviour, tarball size distribution for 10k/100k/1M LOC repos, raw.githubusercontent throttling.

## CIB-13: pyright official browser build in Chromium 143 worker (2026-12-02)
Build: microsoft/pyright @b9eda95 (2026-12-01), `pnpm install --frozen-lockfile --ignore-scripts` + `pnpm run build:browser` (rspack, 18 s compile). Artifacts: worker.js 3,574,268 B raw / 826,184 B gz; typeshed stdlib 755 files, 4.7 MB raw (~512 KB tar.gz) fetched lazily by URL through BrowserFileSystem. Harness: bench/run_pyright_browser.mjs (raw LSP JSON-RPC over postMessage; one fresh worker per fixture project).
- Cold: worker ready (script parse + toml + builtins.pyi fetch + init) 211-240 ms per fresh worker; definition p50 0.9 ms, p95 200 ms (first-touch), refs p50 0.7 ms / max 130 ms. Memory NOT yet measured.
- Accuracy in this harness is NOT comparable to native pyright: cross-file imports do not resolve (pkg_imports 6/6 def unresolved, nspkg unresolved, dev def coverage 0.73, heldout 0.69); def precision stays 1.0 (it abstains rather than guessing). Cause (source inspection of browserServer/worker): the upstream browser FS only serves read-only asset URLs plus `didOpen` overlays; repo files opened via didOpen are not importable. Integration gap, not an analyzer verdict. A product build must supply its own virtual FS (repo snapshot in memory/OPFS) — i.e. we will write a FS adapter; feasibility plausible (class BrowserFileSystem is ~750 LOC) but unproven.
- Interim integration-cost picture: pyright browser = 0.83 MB gz JS + 0.5 MB stubs, official upstream support, needs custom FS; ty_wasm = 8.8 MB gz wasm, ready-made workspace API (openFile) incl. goto_references, needs config schema for extra paths; pyrefly_wasm = not yet built.

## CIB-14/15 prelim: minimal MV3 extension probe (Chromium 143, headless=new, Playwright, discovery/bench/ext-lifecycle)
- CORS: service-worker fetch and extension-page fetch of codeload.github.com tarball (1,355,349 B) with host_permissions => OK (SW 1.6 s incl. network). Same fetch from a github.com page origin => `TypeError: Failed to fetch` (ACAO limited to render.githubusercontent.com). => source download must happen in extension context, never page context.
- Extension page: OPFS 400 small files write 710 ms / read 246 ms; IndexedDB 4000x4 KiB put in one tx 315 ms, point get p50 0.1 ms / p95 0.2 ms / max 0.5 ms (=> IDB suits per-symbol index lookups; OPFS small-file-per-record is slower, use large shard files if OPFS). Quota estimate ~300 GB on this machine (unconstrained device; not representative of low-end).
- SharedWorker present; SharedArrayBuffer typeof 'function' but crossOriginIsolated=false (so WASM threads/atomics sharing unavailable by default; do not assume).
- SW lifetime: NOT measured validly — SW stayed alive across 45 s idle because Playwright/CDP attachment keeps it alive; need chrome://serviceworker-internals-free method (e.g. run without CDP attach, observe via extension-side timestamps) -> TODO.
- Offscreen document, worker-in-offscreen, memory reclamation after terminate: TODO.

## CIB-14: MV3 service-worker idle termination, valid measurement (2026-12-02, Chrome for Testing 143, headless=new, NO debugger attached)
Method: bench/run_sw_lifetime.mjs spawns the browser directly (flag `--disable-features=DisableLoadExtensionCommandLineSwitch` needed since Chrome 137 to use --load-extension); SW counts its own starts in `chrome.storage.session`; an extension page pings at t0 and again after 45 s idle and reports to a local collector.
Result: SW start #1 at t0, start #2 at t0+45.3 s => the service worker was terminated during the 45 s idle window and cold-restarted by the next message. (The earlier Playwright/CDP-attached run showed no restart because an attached debugger keeps the SW alive: debugger-attached measurements of SW lifecycle are invalid.) Exact termination instant not measured (bounded <= 45 s; Chrome's documented idle timeout is 30 s).
Design consequence (supported): never hold analyzer state, indexes or job state in the SW; persist job checkpoints; the SW is a stateless control plane that must tolerate cold restart on every message. Offscreen document / dedicated worker lifetime and memory reclamation after terminate: still TODO.
Debug note: first three probe attempts failed for harness reasons (missing `storage` permission, collector killing on first request), not product reasons.

## CIB-13: pyrefly_wasm (facebook/pyrefly @d9d921f, 2026-12-02), built unoptimized
Build: `cargo build --release --target wasm32-wasip1` (rust 1.100.0 isolated; needed wasi-sdk 34 clang because Apple clang has no wasm target; 7m41s; wasm-opt NOT available so NOT size-optimized, includes debuginfo). Artifact 19,941,328 B raw / 8,305,705 B gz (an optimized/stripped build would be smaller; not measured).
- API (stock sandbox `State`): updateSandboxFiles, setActiveFile, gotoDefinition, hover, autoComplete, inlayHint, semanticTokens, getErrors. NO find-references in the stock WASM API => Find Usages would need us to extend `lib.rs` (not attempted) — a real integration cost versus ty_wasm (has goto_references) and pyright browser (LSP references).
- Run in node (engine identical to browser; host-specific latency/memory not yet measured in Chromium): init 74 ms, definition p50 0.05 ms / p95 0.6 ms / max 1.9 ms (tiny fixtures, includes first-touch).
- Definitions: dev 30/30 correct (precision 1.0, coverage 1.0); heldout 11/13 correct, 2 wrong, both in the namespace-package case where sandbox mode has no extra-search-path configuration (pyrefly.toml not honored in sandbox) => config-NOT-comparable row (same class of gap as ty_wasm and pyright browser: our product must own import-root/config resolution for every engine).

### Consolidated browser-capable Python candidates (interim; no selection yet)
| | artifact (gz) | cold init (this machine) | find-refs | multi-file import resolution | notes |
|---|---|---|---|---|---|
| pyright browser (official build:browser) | 0.83 MB JS + 0.5 MB stubs | ~220 ms worker ready | yes (LSP) | needs custom FS adapter (upstream FS = assets + didOpen) | MIT, official upstream browser support |
| ty_wasm (ruff crate) | 8.76 MB wasm | ~130 ms + 36 ms first query | yes | works with openFile for same-root files; extra-paths config unknown | MIT; HEAD build, API unstable ("v0.0.0") |
| pyrefly_wasm | 8.3 MB wasm (unoptimized) | 74 ms (node) | NO (stock) | sandbox files dict; no extra paths | MIT; needs wasi shim (provided); API sandbox-oriented |
Cross-cutting: all three need us to supply repo-aware file resolution/config; none has been run on a real repo yet; accuracy ranking from the tiny corpus is NOT usable for selection.

## Architecture hypothesis test: persisted occurrence->definition index (2026-12-02; prototype = discovery/bench/index_ts.mjs, index_ts_eval.mjs, run_index_lookup.mjs)
Index = per-file Int32 shards of [startOffset, endOffset, defFileId, defStartOffset] built once by the TS checker (aliases resolved), stored in IndexedDB, queried by binary search. No repo code is executed.
**Builder correctness** (labeled TS fixtures, dev+heldout, same scorer): def precision 1.0, coverage 1.0, ref precision 1.0, ref recall 1.0 (all 46 definition queries, 30 references; tiny corpus). *Superseded count (CIB-24, 2026-12-03): after `ts.reexport.util` moved its four alias tokens to `alias_refs` the fixture has 26 required references and the same definition queries; this figure was not re-measured.*
**Real repo** refined-github @06d22ee (pinned; 341 .ts/.tsx files, 25,059 LOC; no node_modules so external packages unresolved): createProgram 0.8 s + index walk 0.6 s in node (RSS 332 MB, heap 147 MB — build-time, in the analysis worker only); 27,524 identifiers: 16,843 resolved in-repo, 4,189 external/lib, 6,492 unresolved (23.6%, missing dependency types). Index 269,488 B raw (10.8 B/LOC), 100,500 B gz => naive extrapolation 100k LOC ~1.1 MB, 1M LOC ~11 MB raw. NOT validated against ground truth on this repo (only fixtures); identifier-count sanity check: TS scanner counts 20,667 Identifier tokens vs 27,524 AST identifiers (a 25% gap; a context-free scanner is not a reference implementation). Completeness of the walk is UNVERIFIED on this repo.
**Lookup in Chromium 143** (IndexedDB, fresh page load, 399 lookups across 341 shards): db open 0.9 ms, first lookup 0.4 ms, p50 0.1 ms, p95 0.2 ms, max 0.3 ms, JS heap 1.7 MB; bulk store of 341 shards 13 ms.
Scope/caveats: (1) this is the page/extension-page side only; the real click path adds content-script -> service worker message and a possible SW COLD START after idle termination (measured: SW does terminate), plus snapshot-identity checks and UI; end-to-end cold-click latency must be measured in the real extension, not inferred. (2) Only definitions are indexed; find-references needs an inverse index (about 2x size) or on-demand scan. (3) Hover/type info is not in the index (needs a second compact table or a live analyzer). (4) Unresolved 23.6% on this repo is a missing-dependency effect to be reported per Gate B, not hidden.
Interpretation: supports (not proves) "live analyzer only for indexing, queries from persisted index": definition lookups cost ~0.2 ms vs analyzers that need 130-240 ms cold start and 36+ MB memory resident. JS heap of the query path was 1.7 MB; this is JS heap only, NOT private/process memory: idle private memory of the content script, Shadow DOM UI and any in-memory shard is not yet measured, so the <=30 MiB objective is untested (not 'met').

## CIB-14/16: real-extension click path, warm vs cold service worker (2026-12-02; discovery/bench/ext-coldclick, run_coldclick.mjs; Chrome for Testing 143 headless=new, NO debugger attached, 2 runs)
Path measured: content script on a local page -> chrome.runtime.sendMessage -> service worker -> IndexedDB (341 shards, refined-github index) -> binary search -> reply. SW start counter in storage.session proves restarts.
| case | round trip (CS->SW->IDB->CS) | SW-internal lookup | SW starts |
|---|---|---|---|
| warm SW (right after load) run1: 7.8, 24.8, 3.7 ms; run2: 14.3, 4.7, 4.1 ms | 3.7-24.8 ms | 1.1-23 ms | 1 |
| **cold SW after 45 s idle (SW terminated, restarted by the message)** run1 / run2 | **147.3 / 146.9 ms** | 12.4 / 13.2 ms | 2 |
| next query after the cold one | 2.1 / 2.0 ms | 1.3 / 1.2 ms | 2 |
=> The IndexedDB lookup is not the problem; **service-worker cold start costs ~134 ms on this machine** (round trip 147 - lookup 13) and that alone exceeds the 100 ms cold-click objective if the first click after idle goes through the SW. This is a measured defect of the naive architecture "click -> SW -> index", n=2 runs on one machine (variance unknown; headless; not a low-end device).
Design options to evaluate (none approved yet; objective NOT weakened, only the measured path changes):
 A. Prefetch on page load: content script asks the SW once at page idle (SW wake paid off the click path) for the shard(s) of the visible file (KBs; bounded) and answers clicks from memory (<1 ms); release on navigation. Cost: one SW wake per supported page view (still no polling, no keepalive).
 B. Extension-origin iframe/page owning the IndexedDB connection (no SW on the click path); costs an extra frame + memory per tab, to be measured.
 C. Offscreen document as query host (lifetime/cost TODO).
 D. Keepalive hacks: REJECTED (violates lifecycle requirement).
Also note the requirement's operating definition should state which path it covers: "warm query P95 <=100 ms" (measured warm round trips 3.7-24.8 ms, n=2 runs, too few for a P95) vs "first click after SW idle termination" (measured ~147 ms naive); recorded, not silently redefined.

## CIB-10: GitHub native code navigation, real browser, no login, no extension (2026-12-02; bench/github_native_probe.mjs; evidence/github-native/)
Target: public pallets-eco/blinker @c336405 (pure Python, 3 modules). Click a symbol in the blob view, read the native "symbols" side panel. Ground truth by reading the code (4 cases, n=4: NOT statistically meaningful).
| case | native result | verdict vs truth |
|---|---|---|
| `super().__init__(doc)` in NamedSignal (base.py:473) | Definition: `Signal.__init__` line 73 ("Definition · Search"); References 2: lines 472 (override def) + 473 | definition correct; override-def listed as reference (debatable) |
| `self.connect(fn, ...)` (base.py:162) | Definition: `Signal.connect` line 91 (correct). References 6: lines 43, 45, 101, 152 are docstring `:meth:connect` text mentions, 162 and 184 are real calls | **reference precision 2/6 = 33%** (4 docstring/comment false positives) |
| `NamedSignal(name, doc)` call (base.py:494) | Definition: class NamedSignal line 464 (correct); 7 references in file (docstring mentions included) | definition correct, refs include text mentions |
| `from .base import Signal` (__init__.py:7) | NO definition shown; only "2 References in this file: 7, 15" (+ "Search for this symbol") | **cross-file definition not resolved** |
Native panel labels both Definition and References "Search" (search-based, current-file scope "In this file"), i.e. name matching with some scoping, not symbol-identity resolution; cross-file navigation requires a separate search action. This supports the product gap hypothesis (cross-file definition from imports, reference precision, commit-aware semantics) for Python, but: n=4, one repo, one date; GitHub may have precise navigation for other repos/languages (not tested), TS not yet tested. Sourcegraph browser-extension status still untested.

## CIB-10: Sourcegraph browser extension status (docs, 2026-12-02)
Docs (sourcegraph.com/docs/integration/browser-extension): the current Chrome extension "adds buttons that open the repository, file or pull request in Sourcegraph" and an omnibox search; navigation happens in a Sourcegraph instance, and "all integrations work only with repositories that are synced to Sourcegraph through a code host connection". The earlier in-page code-intel extension is not what the docs describe today; `sourcegraph/sourcegraph-public-snapshot` is archived (last push 2024-09-02). => Sourcegraph is a server-based product; it does not provide local-first in-place navigation without an instance/account. Not installed/tested hands-on (needs an instance); conclusion limited to documentation.

### CORRECTION (2026-12-02) to the ty "version effect" claim above
The pip-installed ty reports **0.0.115 (82a4d6828, 2026-11-30)** and the browser build was ruff HEAD bb023e03 (2026-12-01). The dev ref-recall gap (LSP/pip 0.79 vs wasm 0.95) is **unexplained**: code identity between the two builds is not established, and interface/harness differences (LSP `ty server` with didOpen vs the wasm Workspace API with openFile, reference semantics) are only a hypothesis. The statement "analyzer versions change results materially" is withdrawn as unsupported. Pinned native versions for all future runs: pyright 1.1.414, ty 0.0.115, pyrefly 1.5.1, TypeScript 5.9.3.

## Real-repo agreement study, Python (2026-12-02; bench/corpus_agree.py; pallets-eco/blinker @c336405 src/, 582 Name/Attribute occurrences; pinned pyright 1.1.414, ty 0.0.115, pyrefly 1.5.1 via LSP)
NO independent ground truth: this measures agreement + manual adjudication of disagreements, not accuracy. Shared blind spots are possible.
- All three engines return a definition for 575-582 of 582 occurrences; 310 occurrences resolve to the same in-repo location in all three; 22 occurrences flagged for disagreement (loose criterion), adjudicated by reading the code:
  - **Genuine engine errors / abstentions (3):** ty: `ANY = ANY` (base.py:30, class-scope RHS) resolves to itself instead of module-level ANY (pyright/pyrefly correct); pyright: `self.__doc__ = doc` -> base.py:1 (odd; others point at the assignment); pyrefly: `t.Protocol` unresolved (abstains).
  - **Convention differences, not errors (most of the rest):** constructor call `Signal(...)`: pyright/ty -> class definition, pyrefly -> `__init__`; `Namespace()` without own `__init__`: pyright/ty -> class, pyrefly -> inherited `dict.__init__`; multi-declaration names (annotation + assignments): different but valid declaration sites (e.g. `sender_id` 372 vs 375); stdlib targets differ by typeshed revision (not comparable).
- Product implication: we must DEFINE conventions (constructor -> class? declaration vs assignment for multi-decl variables; external/stdlib targets -> show stub or "external, not indexed") and not inherit them implicitly from an analyzer. Agreement of 3 independent engines on in-repo symbols is encouraging but is not accuracy evidence; the labeled corpus must grow (real repos, adjudicated) before Gate B.

## CIB-14/16: browser process-tree RSS attribution, analyzer residency and reclamation (2026-12-02; bench/mem_probe.mjs; Playwright-launched Chromium 143 headless shell; sums RSS of the whole browser process tree via ps; COARSE: includes shared pages, allocator retention; n=1 each, small fixture project py/pkg_imports)
| scenario | baseline | after analyzer init | after 50 queries | 6 s after release | 30 s after release |
|---|---|---|---|---|---|
| no analyzer (control) | 142 MB | - | - | 142 | 144 |
| pyright browser worker (terminate()) | 141 | 233 (+92) | 234 | 219 | 192 (+51 vs baseline) |
| ty_wasm in the PAGE thread (instance cannot be terminated; ws.free() only) | 141 | 273 (+132) | 330 (+189) | 330 | 311 (+170) |
Reading (limited): (1) resident analyzers cost roughly 90-190 MB of RSS in a browser, i.e. 3-6x the 30 MiB idle objective => analyzers must not stay resident while idle (consistent with the persisted-index design). (2) `worker.terminate()` returned only about half of pyright's growth within 30 s (+51 MB residual in RSS); the "resource release within 30 s" objective cannot be demonstrated with a terminate()d worker inside a long-lived renderer on this measurement: RSS retention may be allocator behaviour, not a leak, but it is what the OS reports. (3) A wasm instance in the page cannot be reclaimed at all (linear memory never shrinks): run wasm analyzers only in a worker or, better, an isolated document whose renderer process can exit.
Next experiments: run the analyzer in an extension offscreen document or a separate-process iframe/window and measure RSS after `closeDocument()`/close; repeat ty in a worker; measure 10 cycles for growth (100-navigation leak requirement); use `vmmap`/footprint for private-dirty rather than RSS.

## CIB-10 follow-up: native-navigation confound check (2026-12-02; suggested by independent review)
Reviewer concern: the first GitHub-native probe used a pinned-SHA URL; precise (stack-graph) navigation might only appear on default-branch URLs. Re-run of the same 4 cases on `blob/main` (main == c336405, same content): panels identical ("Definition · Search" / "References · Search", scope "In this file", import case shows no definition, `self.connect` references still include 4 docstring mentions). Evidence: evidence/github-native-main/. Context: `github/stack-graphs` (the engine behind GitHub's precise Python navigation) is archived (GitHub API archived=true, last push 2025-09-09). Conclusion (limited, one repo): no precise navigation observed for this Python repo on either URL form. Not yet checked: other repos, TypeScript native mode on default branch, PR diffs. Treat "native navigation is search-based" as supported for these samples only.

## CIB-14/16: analyzer in an extension OFFSCREEN document, RSS across closeDocument (2026-12-02; bench/ext-offscreen + run_offscreen_mem.mjs; Chrome for Testing 143 headless=new, extension loaded, no debugger; process-tree RSS, n=2, COARSE)
Run 2 (3 s sampling): idle after install 544 MB / 8 procs; offscreen created 571; pyright worker done (50 definitions) 615 (+71 vs idle); closeDocument at t0: 554; +9 s 512; +21 s 453; +24 s 418 / 7 procs; +30 s 341 / 6 procs; stable to +45 s. Run 1: 531 -> 574 (+43) -> 393 / 7 procs at +30 s (run 2: 544 -> 615, +71). Run 1 still had 7 processes at +30 s.
Reading: closing the offscreen document eventually let the browser exit renderer/helper processes (process count 8 -> 6) with a staged decline over ~30 s, i.e. right at the "resource release within 30 s" boundary on this machine; unlike worker.terminate() inside a long-lived renderer (+51 MB residual after 30 s). The absolute baseline (500+ MB) is full Chrome with many helper processes; total drop (615 -> 341) is larger than the analyzer's +71 MB, so other processes also changed: whole-tree RSS cannot attribute memory precisely. Needs private-dirty footprint per process (vmmap/footprint), 10-cycle growth test, and a run with other extension frames open (renderer sharing risk).

## Independent architecture review (opus-architect subagent, read-only, 2026-12-02) — summary of its findings, to be treated as input not truth
- Verdict: independent build with reused analyzers justified; do not adopt/fork Octohint. Missed reuse candidate: scip-python / scip-typescript (occurrence index logic) -> TODO check licenses, browser bundling, SCIP size vs our 10.8 B/LOC.
- Counter-argument/falsifiers: GitHub precise Python nav (stack graphs); re-run native probe on default branch (DONE above: still search-based) and on a recently pushed repo, check TS native mode.
- Evidence gaps: corpus far too small (~300 independent occurrences per language needed for 99% precision at 95% confidence); RSS-tree memory; cold-click n=2 on a local page not github.com; Python browser integrations not comparable (no FS adapter / config).
- Topology: content script self-sufficient for definitions (load current-file def shard on hover-intent/page idle into memory); evaluate chrome.storage.local (readable from content script without waking SW; needs unlimitedStorage + encoding) vs SW prefetch (Option A); extension iframe only if both fail; SW stateless; analyzer only in an offscreen document closed after indexing; never wasm in page; references from lazily loaded inverse index; hover from compact per-symbol signature table, no live analyzer. Note: content-script IndexedDB belongs to github.com's origin (unusable).
- Operational definition PROPOSAL (needs founder confirmation of the statistic and of the unindexed-SHA case; see ADR-0002 decision 7): "cold click" = index for this SHA already persisted, SW terminated, timed pointerdown -> navigation/panel painted, real github.com headed Chrome, 4x CPU throttle, P95 over >=30 runs. First navigation on an UNINDEXED SHA is a separate SLO with progress UI (tarball download alone measured 1.6 s, so 100 ms is physically impossible there).
- Python: primary pyright browser build + our own FS adapter (0 eval/new Function in worker.js per reviewer grep => no wasm-unsafe-eval needed), fallback ty_wasm (needs wasm-unsafe-eval), drop pyrefly_wasm (no find-references). Settle with a ~1-week spike: browser pyright output must be IDENTICAL to native pyright 1.1.414 on 5-8 pinned real repos, plus accuracy vs ground truth not derived from analyzers (offline test-suite tracer + stratified hand adjudication).
- MVP 1.0 scope: public repos, blob view at resolved SHA, Python+TS, in-repo symbols only (external labelled), definition + find-usages (hover after). Private repos -> 1.1 with fine-grained PAT. Missing dependencies must NOT trigger package fetching (would break the network allowlist) => recall scoped to in-repo symbols (product decision recorded here).
- Other: GitHub is an SPA (content script must match github.com/* but stay dormant); GitHub virtualized code view and click handlers need DOM-drift contract tests; OPFS/SharedWorker exploration is over-engineering; design index keys for future incremental/diff indexing now.

## Reuse lead from review: SCIP indexers (2026-12-02, metadata only; not built/run)
- sourcegraph/scip-typescript: Apache-2.0, pushed 2026-12-01 (active). sourcegraph/scip-python: Pyright fork (`pyright-last-sync` tracks upstream), GitHub license field NOASSERTION (LICENSE.txt checked below), pushed 2026-12-01, package @sourcegraph/scip-python 0.6.8. scip-code/scip: Apache-2.0 (schema, active).
- Both indexers are Node CLIs (not browser-ready); value = reusable occurrence/symbol-naming logic and a standard exchange format (matters for MVP2 native companion and the future SaaS boundary). TODO (task): license review of scip-python files, evaluate emitting SCIP-compatible shards (symbol naming, size vs our 10.8 B/LOC raw) vs a private compact format with SCIP export later.
scip-python LICENSE.txt: MIT (Microsoft Pyright copyright) — compatible with Apache-2.0/MIT product licensing (checked 2026-12-02).

## Licence and activity metadata (GitHub API / registry / LICENSE files, 2026-12-01..02)
| project | licence | last push | note |
|---|---|---|---|
| pd4d10/octohint | MIT | 2024-09-07 | v3.0.0 |
| OctoLinker/OctoLinker | MIT | 2023-10-02 | link-based, not semantic |
| refined-github/refined-github | MIT | 2026-11-30 | feature/extension patterns only |
| microsoft/TypeScript | Apache-2.0 | 2026-12-01 | compiler API / language service |
| microsoft/pyright | MIT (npm package metadata; GitHub API reports NOASSERTION) | 2026-12-01 | official `build:browser` |
| astral-sh/ty (ruff `ty_wasm`) | MIT | 2026-12-01 | ty_wasm API v0.0.0 |
| facebook/pyrefly (now pyrefly-org) | MIT | 2026-12-01 | pyrefly_wasm |
| sourcegraph/scip-typescript | Apache-2.0 | 2026-12-01 | |
| sourcegraph/scip-python | MIT (LICENSE.txt is Microsoft Pyright MIT; GitHub API NOASSERTION) | 2026-12-01 | pyright fork |
| scip-code/scip | Apache-2.0 | 2026-11-30 | schema |

## ERRATUM (2026-12-02): scorer v1 numbers above were too lenient; v3 re-run
Independent review of the scorer (PR #2, not visible from this PR) found that scorer v1 (used for every accuracy table above) (a) counted the DECLARATION occurrence as a definition query, so an echo of the declaration earned a free correct answer, (b) treated "ambiguous" answers as neither right nor wrong (a free pass on precision), (c) accepted overload alternatives symbol-wide, and (d) the adapters turned LSP errors into abstentions. Scorer v3 (PR #2; NOT_VERIFIED from this PR alone) fixes (a), (b) and (d): usages only, candidate lists must be entirely correct, errors fail the run, labels validated. (c) is NOT a fixed defect but a retained convention: pyright and the TS service return every declaration of an overloaded symbol including the implementation signature (measured), so all declarations are accepted symbol-wide and the corpus cannot test which overload a call binds to (a per-occurrence accept list is a tracked follow-up).
Re-run with v3 adapters + scorer on the same label file (native engines; counts are USAGE occurrences, declarations excluded). Python engines share the same denominators (dev 19 uses, heldout 7 uses); the TypeScript rows use the separate TypeScript symbols (dev 19, heldout 11 uses) and are NOT a cross-language comparison:
| split | engine | uses | def precision | def coverage | ref precision | ref recall |
|---|---|---|---|---|---|---|
| dev | pyright 1.1.414 | 19 | 1.00 | 0.95 | 1.00 | 1.00 |
| dev | ty 0.0.115 | 19 | 1.00 | 0.95 | 1.00 | 0.79 |
| dev | pyrefly 1.5.1 | 19 | 1.00 | 1.00 | 0.92 | 0.63 |
| dev | TypeScript 5.9.3 LS | 19 | 1.00 | 1.00 | 1.00 | 1.00 |
| heldout | pyright | 7 | 1.00 | 0.86 | 1.00 | 0.86 |
| heldout | ty | 7 | 1.00 | 1.00 | 1.00 | 0.71 |
| heldout | pyrefly | 7 | 1.00 | 1.00 | 1.00 | 1.00 |
| heldout | TypeScript 5.9.3 LS (11 uses) | 11 | 1.00 | 1.00 | 1.00 | 1.00 |
The ranking conclusions above are unchanged in kind (no analyzer wins; dev and heldout rankings differ; n far too small), but all earlier coverage/precision denominators included declaration echoes and are superseded by this table. The browser-build results above (ty_wasm, pyright browser, pyrefly_wasm) were produced with the v1 adapters, which collapsed candidate lists into "ambiguous"; re-scoring them under v3 counts such answers as wrong, a partial artifact of the lost candidate lists. Those re-scored values are NOT_VERIFIED here and deliberately not tabulated: the browser harnesses must emit candidate lists and be re-run (CIB-13 follow-up) before any browser-vs-native comparison is made. Their integration gaps (no FS adapter / no extra-paths config) are unchanged.
