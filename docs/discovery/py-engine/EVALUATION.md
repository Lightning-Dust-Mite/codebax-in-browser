# Python analyzer engine evaluation (CIB-22 / CIB-29)

Date: 2026-12-03. Scope: feasibility and dependency vetting of the approved engines (founder decision packet B,
2026-12-03: primary = official Pyright browser build pinned 1.1.414 behind our bounded virtual-filesystem adapter;
fallback = ty_wasm). Status words follow the standing contract: PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, NOT_VERIFIED.

## 1. Headline findings

1. **The approved pin has no browser build (FAIL against the approval's premise).** `pyright@1.1.414` on npm is the Node CLI
   bundle only. The `1.1.414` git tag contains no `src/browser/` directory and no `build:browser` script. The first tag
   with the browser sources is `1.1.415` (commit date 2026-11-18); `1.1.415` is a git tag only: it has no GitHub Release
   and no npm publication (npm `latest` is `1.1.414`). The earlier browser measurements in `RESULTS.md` were taken on the
   untagged commit `b9eda95` (2026-12-01), not on any release. Consequence: "browser build of 1.1.414" cannot be obtained
   from npm or from the tag; every route changes either the pin or adds our own backport; decided: pin tag 1.1.415 (section 6).
2. **No `pyright` devDependency is added by this PR.** It could only supply the Node CLI, which the extension cannot run.
3. **ty_wasm has no official npm artefact.** Astral's `ty_wasm` crate is `publish = false`; official `ty` releases
   (latest `1.0.0`, 2026-12-01; `0.0.115` is the version used for native runs) ship native binaries and `source.tar.gz`, no wasm.
   An npm package named `ty_wasm@0.0.0` exists with provenance unverified: its packument lists an Astral maintainer (Charlie Marsh) as
   collaborator and points at `astral-sh/ruff`, but it was published by `iklabib` (2026-05-26) and the build revision is unknown. Rejection as a pin stays.
4. **The wasm glue of that npm build (provenance unverified) contains a `new Function(...)` shim** whose wasm import is present
   (section 4). Whether it executes is NOT_VERIFIED; under `script-src 'self' 'wasm-unsafe-eval'` an executed `new Function` throws.
5. **No decision to write a custom Python semantic engine is made or supported by this evidence.**

## 2. Runtime diagram (target design, not yet built)

```mermaid
flowchart LR
  subgraph OFF["Offscreen document (extension origin)"]
    HOST["Analyzer host core<br/>(indexer/ts/analyzerHost.ts pattern)"]
    subgraph WRK["Analyzer worker (no network)"]
      DRV["Fail-closed driver<br/>(indexer/py/indexSnapshot.ts)"]
      VFS["Bounded VFS adapter<br/>(indexer/py/vfs.ts)"]
      ENG["Engine behind PyEngine port<br/>(Pyright browser build | ty_wasm)"]
    end
  end
  SNAP["Snapshot bytes<br/>(handed in by the loader zone)"]
  STORE[("Shard store<br/>(IndexedDB, ADR-0007)")]
  SNAP -->|"postMessage"| HOST
  HOST --> DRV
  DRV --> VFS
  VFS -->|"read-only text"| ENG
  ENG -->|"occurrences"| DRV
  DRV -->|"bounded outcome"| HOST
  HOST --> STORE
```

Text description: the loader zone (not shown, outside the analyzer zone) fetches the snapshot and hands bytes to the offscreen
host. The host drives a worker; inside it the fail-closed driver serves the engine only through the bounded virtual filesystem
(read-only, size and count limited). The engine returns occurrences, the driver validates them against the bounds, and the host
persists them in the shard store. There is deliberately no edge from the worker to any network or to the loader zone; the
boundaries gate (`src/gates/boundaries.ts`) already forbids the analyzer zone from importing the fetcher or snapshot loader.
Engine assets (wasm or worker script, stdlib stubs) are packaged with the extension and passed in as bytes, never fetched.
This diagram is a design statement, not a measurement.

## 3. Pyright 1.1.414 (npm tarball inspected)

Commands (scratch dir, nothing added to the repo): `npm view pyright@1.1.414 ...`, `npm pack pyright@1.1.414`, `tar xzf`, `grep -o -E`.

| Fact | Value |
|---|---|
| Licence (SPDX) | MIT (package.json and LICENSE.txt) |
| Tarball | 4.0 MB; `dist.unpackedSize` 19,457,120 B; integrity `sha512-FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==` |
| Dependencies | none required; optional `fsevents ~2.3.3` (macOS file watcher; `fsevents@2.3.3` is MIT per its package metadata, not independently re-checked) |
| Entry points | `index.js` -> `dist/pyright.js` (CLI), `langserver.index.js`; **no browser or worker entry** |
| `dist/pyright-internal.js` | 3,190,208 B raw; 728,515 B gz -9 |
| `dist/vendor.js` | 747,515 B raw; 227,754 B gz -9 |
| Stubs `dist/typeshed-fallback` | 27 MB / 5,410 files in total (includes third-party `stubs/` 23,280 KB); `stdlib/` alone 4,792 KB / 753 files, 501,760 B as tar.gz |
| typeshed commit / licence | `289e5d35...` (commit.txt of the inspected `pyright@1.1.414` npm package only; the shipped 1.1.415 overlay engine pins typeshed `0abbaf72...`, see `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md`); typeshed LICENSE is Apache-2.0 text with the bundled third-party stub licences listed separately. Record: stdlib stubs Apache-2.0 (and MIT portions per typeshed); per-package `stubs/` licences NOT individually reviewed; ship stdlib only |
| `npm audit` (lockfile-only install, scratch) | 0 vulnerabilities |
| OSV API `pyright@1.1.414` (npm) | `{}` (no advisories) |

Node-bundle API scan (only this Node bundle; it is not the browser bundle):

| Pattern | pyright-internal.js | vendor.js | pyright.js / langserver |
|---|---|---|---|
| `eval(` / `new Function` | 0 / 0 | 0 / 0 | 0 / 0 |
| `Function(` as a call of the global | 0 (the 83 hits are method names such as `getEnclosingFunction(`) | 1: `J\|\|x\|\|Function("return this")()` (lodash-style global lookup, short-circuited when `self`/global exists; present as text, executed only if none exists) | 0 |
| `child_process`, `require("fs")`, `net`/`http`, `os`, `crypto` | 0 | 0 | present (CLI wrappers) |
| `readFileSync`/`statSync`/`existsSync`/`readdirSync`/`realpathSync` | 13 / 13 / 46 / 2 / 5 (behind pyright's FileSystem abstraction) | - | - |
| `process.env/platform/cwd/argv` | 9 / 9 / 12 / 4 | - | - |
| `worker_threads`, `require("module")`, `XMLHttpRequest` (8), `WebAssembly` (4) | 0 | present (vendored libs) | worker_threads |

Reading: the core has no `eval`/`new Function` and uses the filesystem only through an abstraction, which is the property our
adapter needs. This says nothing about the CSP behaviour of the browser bundle, which is a different build; the earlier
reviewer grep of one `worker.js` (RESULTS.md) is not extended by this scan. CSP of all emitted browser chunks: NOT_VERIFIED.

### Browser build (source, not npm)

Evidence from the GitHub API (`gh api repos/microsoft/pyright/...`, 2026-12-03): tag `1.1.414` has 0 files under `src/browser/`;
tag `1.1.415` has 12; `packages/pyright/rspack.browser.config.js` first appears in commit `e72bed96` (2026-11-02, "Push Pylance
changes to Pyright"), 105 commits after `1.1.414`. Upstream browser sources: `browserFileSystem.ts`, `browserServer.ts`,
`worker.ts`, `cancellation/*`. Upstream `BrowserFileSystem` and the cancellation strategy use synchronous `XMLHttpRequest`
(to fetch typeshed by URL); our adapter must replace both so the worker has no network capability, and a negative test must
prove it. Earlier measurements on `b9eda95` (RESULTS.md, Chromium 143): worker.js 3,574,268 B raw / 826,184 B gz; typeshed
stdlib 4.7 MB raw; ready in about 220 ms; +92 MB RSS peak, +51 MB residual after `terminate()` at 30 s. Those numbers are
not re-measured here and do not describe 1.1.414 or 1.1.415 (NOT_VERIFIED for the chosen pin).

## 4. ty_wasm

Commands: `npm view ty_wasm`, `npm pack ty_wasm@0.0.0`, `gh api repos/astral-sh/ruff/...`, `WebAssembly.Module.imports`.

| Fact | Value |
|---|---|
| Official artefact | none. `crates/ty_wasm/Cargo.toml`: `publish = false`, version `0.0.0`. ty repo licence MIT (GitHub SPDX). Must be built from a pinned `astral-sh/ruff` source revision (or a ty release `source.tar.gz` if it contains the crate: NOT_VERIFIED); RESULTS.md built `bb023e03` (22,016,856 B raw, 8,758,581 B gz, rust 1.100.0, wasm-pack 0.15.1) |
| npm `ty_wasm@0.0.0` | provenance unverified: the packument lists an Astral author (Charlie Marsh) as collaborator and points at `astral-sh/ruff`, but it was published by maintainer `iklabib` (2026-05-26) and the build revision is unknown; MIT declared, integrity `sha512-K7edXK59...`; wasm 14,726,462 B raw / 5,956,349 B gz; glue JS 86,710 B (10,500 B gz); build revision unknown. Rejected as a pin |
| API surface (`ty_wasm.d.ts`, ruff source) | `Workspace.openFile/updateFile/closeFile`, `gotoDefinition`, `gotoDeclaration`, `gotoTypeDefinition`, `gotoReferences`, `hover`, `documentHighlights`, `rename`, `completions`, `signatureHelp`, `semanticTokens`, `checkFile` |
| Worker/no-network | default loader does `fetch(new URL('ty_wasm_bg.wasm', import.meta.url))`; product must pass module bytes to `initSync`. Wasm imports: 74, all from module `wbg` |
| Dynamic code | glue line 2603: `new Function(getStringFromWasm0(...))` in `__wbg_new_no_args_ee98eee5275000a4`; the wasm imports that function. Typical wasm-bindgen global lookup. Whether it runs, and whether it is caught, is NOT_VERIFIED |
| Resource reclamation | an in-page wasm instance cannot be reclaimed (RESULTS.md); must run in a terminable worker or offscreen document |

Not measured here: any ty_wasm timing or memory (NOT_RUN; admission, section 5).

## 5. Measurements

Admission: `memory-admission.py check --weight heavy` returned REFUSE twice (swap I/O 36.8 MiB/s; later hysteresis
"recovering 1/3"). Therefore **every browser-worker measurement is NOT_RUN** (no build of the browser bundle, no Chromium run).
One moderate Node measurement was run under `timeout 120` (below the heavy tier, 0.25-1.4 s per run):

| Item | Value |
|---|---|
| Command | `/usr/bin/time -l timeout 120 node <pyright@1.1.414>/index.js --stats .` run in a scratch COPY of `tests/fixtures/semantic_sdk/py` (7 files, 151 lines, 3,306 B); three runs |
| Machine / date | Intel i7-8850H, 16 GiB, macOS 15.7.9, node v24.20.0, 2026-12-03 |
| Result | files parsed and bound 34 (7 fixture + 27 stub files reached from the fixtures); checked 7; wall 1.32 / 1.37 / 1.36 s; max RSS 145.2 / 146.4 / 146.6 MB; bare `node -e 0` baseline 33.7-34.1 MB, so about +112 MB over node |
| Phase times (`--stats`, run 1) | read 0.02 s, parse 0.09 s, bind 0.09 s, check 0.16 s |
| Limits | Node CLI, full check (not parse+bind only), not a browser worker, not the browser bundle, tiny corpus, native pinned 1.1.414. Must not be extrapolated to the 25k LOC / 512 MiB budget tier (budgets.json, ADR-0003). It shows only that fixed cost of loading builtins stubs dominates a 151-line project |
| Why a copy | run in place the CLI found "No source files found": the root `pyproject.toml` has `[tool.pyright] exclude = ["tests/fixtures", ...]`; the fixture was not modified |

Accuracy: no accuracy run was made in this PR. The existing numbers (RESULTS.md: dev/heldout, native pyright 1.1.414 def
precision 1.00, reference precision 1.00; blinker agreement study) concern the native engine and are NOT selection-grade.

## 6. Decision matrix against ADR-0003 criteria

| Criterion | Pyright browser (b9eda95 / 1.1.415 source) | Pyright 1.1.414 npm | ty_wasm (source build) | ty_wasm npm 0.0.0 |
|---|---|---|---|---|
| Official, pinned, reproducible artefact | source build only; tag 1.1.415 exists, no release/npm; reproducibility NOT_VERIFIED | yes (npm, integrity) but Node only | source build only; reproducibility NOT_VERIFIED | npm but third-party: FAIL |
| Licence | MIT | MIT | MIT | MIT declared |
| Known vulnerabilities | npm audit 0 / OSV `{}` for 1.1.414; 1.1.415+ not checked (NOT_RUN); Rust: cargo audit NOT_RUN | 0 | cargo audit NOT_RUN | not assessable |
| CSP `script-src 'self' 'wasm-unsafe-eval'` | no eval/new Function in Node core; browser chunks NOT_VERIFIED; needs no wasm-unsafe-eval if JS only | n/a | needs wasm-unsafe-eval; `new Function` shim presence NOT_VERIFIED for our build | shim present, reachability NOT_VERIFIED |
| Download size (gz) | worker 0.83 MB + stdlib stubs ~0.5 MB (b9eda95) | not usable | 8.76 MB (22 MB raw, unoptimised build) | 5.96 MB (unknown build) |
| find definition / references | LSP: yes | yes | yes (`gotoDefinition`, `gotoReferences`) | yes |
| No network in worker | requires replacing upstream XHR FS with our adapter (planned) | n/a | requires `initSync` with bytes | same |
| Memory / reclamation | +92 MB peak, +51 MB residual after terminate (b9eda95, page-level RSS); unmeasured for pin | n/a | +132..189 MB, page thread only; worker config NOT_RUN | NOT_RUN |
| Accuracy on ground truth | native 1.1.414 only; browser identical-output test pending | native only | dev ref recall gap unexplained | NOT_RUN |

Recommendation and decision:
- Keep Pyright (browser build) as primary and ty_wasm as fallback; the evidence does not justify a custom engine.
- **DECIDED under delegation (2026-12-03; engine pin/version and build config are routine delegated decisions, this is a version-number patch bump of
  the approved engine, not a new engine; the behavioural delta 1.1.414 -> 1.1.415 (105+ commits, including the browser sources) is NOT_VERIFIED): Option A.** Pyright primary is pinned to git tag `1.1.415`
  (annotated tag object `97f7372c9d3a55000501de11deff7e3b6beef4d0`, commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`, verified with
  `git ls-remote https://github.com/microsoft/pyright refs/tags/1.1.415 'refs/tags/1.1.415^{}'`), built from source with
  `build:browser`; the native comparator is rebuilt from the same tag (1.1.415 is not on npm). Reason: 1.1.414 has no browser build
  (evidence in section 1 and 3); options B (backport onto 1.1.414) and C (ty_wasm primary) were not chosen.
- Binding conditions: licence MIT; `npm audit`/OSV for 1.1.415 NOT_RUN until built; CSP scan of ALL emitted chunks; no analyzer-worker
  network, including replacing the synchronous `XMLHttpRequest` file system and cancellation code; no execution of repository code;
  reproducible build with lockfile and integrity hashes; existing memory/latency/accuracy/reclamation budgets.
- Fallback trigger: switch to ty_wasm, built from a pinned Astral source revision, only if the 1.1.415 browser build fails the CSP,
  network, memory or accuracy gates on measurement. The third-party npm `ty_wasm@0.0.0` stays rejected.
- Unchanged: everything marked NOT_RUN or NOT_VERIFIED in this document and in section 7 keeps that status. Vendoring and the
  adapter remain DEFERRED until the scripted source build exists; no engine dependency is added by this PR.

## 7. Not determined (NOT_VERIFIED / NOT_RUN)

- Browser-bundle CSP behaviour across all emitted chunks (including `Function("return this")` reachability) for either engine.
- Whether ty_wasm's `new Function` shim executes at init or in any API call.
- Reproducible build of either browser artefact (byte-identical rebuild, lockfile, toolchain pins); `cargo audit`/RustSec and OSV for 1.1.415 or the ruff revision.
- Any browser-worker memory, latency, reclamation or cancellation numbers for the pinned version; any accuracy for browser builds; browser output identical to native.
- Licence of the 1.1.415 source tag: its `LICENSE.txt` was not read (GitHub reports NOASSERTION for the repository); MIT is established only from the npm 1.1.414 `package.json` and `LICENSE.txt`. NOT_VERIFIED until the tag is checked at build time.
- Whether typeshed per-package `stubs/` licences are compatible (only stdlib is proposed to ship).
- 1.1.414 -> 1.1.415 behavioural delta.

## 8. Next implementation slice

With the pin decided (1) a pinned, scripted source build of the browser worker from tag 1.1.415 in a scratch/CI job with recorded commit,
toolchain, lockfile hashes and output sha256 (no runtime bundle change yet); (2) a CSP and network audit of every emitted chunk;
(3) our `FileSystem` replacement serving a `PySnapshotVfs` and stdlib stubs from bytes, with a negative test that the worker
cannot reach XHR/fetch; (4) browser-vs-native identical-output test on 5-8 pinned repos; (5) heavy measurements in an offscreen
document when admission allows. The existing `PyEngine` port needs no change for this decision, so no adapter skeleton ships in this PR.
