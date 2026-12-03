# Pinned Pyright browser build, tag 1.1.415 (CIB-22 slice 1)

Date: 2026-12-03. Label: Proposed (scripts and tests Implemented; first real build RUN, see "First real run"; reproducibility NOT_RUN). Decision context:
`adr/0003-addendum-engine-selection.md` (Pyright primary, tag `1.1.415`, commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`, built
from source with `build:browser`; ty_wasm fallback only on measurement) and `EVALUATION.md` section 8, items (1) and (2).

## What ships in this slice

| Item | Path | Status |
|---|---|---|
| Scripted build (clone, verify sha, frozen install without scripts, `build:browser`, manifest) | `tools/pyright-browser/src/build.ts`, `manifest.ts`, `pm.ts`, `emitted.ts` | Implemented; first real run PASS |
| Static CSP and network inspector (all emitted `.js/.mjs/.cjs`) | `tools/pyright-browser/src/inspect.ts`, `inspect-cli.ts` | Implemented |
| Tests (synthetic positive and negative fixtures; sha refusal; manifest; package manager; emitted files) | `tools/pyright-browser/test/*.test.ts` | PASS (94 tests) |

Nothing is vendored into `apps/extension` and nothing is added to the extension runtime bundle. No CI step runs the build; CI only
runs the unit tests through `pnpm test`. The only new dependency is `@types/node` 24.10.1 (MIT), the version already pinned by the other tool packages.

## Build status

First real run: RUN and PASS on 2026-12-03 (section "First real run (CIB-22)" below, written after the first admission refusal recorded in the slice-1 version of this file). Byte-identical rebuild: NOT_RUN (second admission refusal, text below). The inspector CLI exited 1 on the run-1 bundle only because `folderIndex.json` is unscanned and was not allowed (`--allow-unscanned` was not passed); there was no blocking finding.

## Sandboxing the first real build

Used for the first real run: `tools/pyright-browser/sandbox.sb` (details in the results section). The paragraph below is the original recommendation.

`npm run build:browser` and the install of ~hundreds of npm packages are third-party code with network and filesystem access. Run the first
real build inside a sandbox: a container or `sandbox-exec` with no mount of the home directory, writable only to the scratch and `out/`
directories, and network limited to github.com and the npm registry. `build.ts` itself only limits blast radius (`--ignore-scripts`, minimal
environment, `HOME` in scratch, `--out` must resolve under `tools/pyright-browser/out`, `--scratch` must be a new directory under the OS
temp dir or `out/`, option values may not start with `--`); it is not a sandbox.

## How to run (after admission allows)

```sh
cd tools/pyright-browser
node src/build.ts --run --audit          # (unsandboxed form; the first run used sandbox.sb) output in tools/pyright-browser/out/ (gitignored): bundle/, manifest.json, npm-audit.json
node src/inspect-cli.ts out/bundle --json out/inspect.json --allow-unscanned .map   # exit 1 on any blocking finding; add --strict for needs-replacement
```

Bounds and safety of `build.ts`: refuses without `--run`; shallow clone of the tag then `git rev-parse HEAD` must equal the pinned sha or the
script aborts; aborts if `packages/pyright` has no `build:browser` script or the repo has neither `package-lock.json` (`npm ci --ignore-scripts`) nor `pnpm-lock.yaml` with an exact `packageManager` pin (`pnpm install --frozen-lockfile --ignore-scripts`; tag 1.1.415 is the pnpm case); timeouts clone 5 min, install
15 min, build 15 min, audit 5 min; stdin closed (non-interactive), `GIT_TERMINAL_PROMPT=0`, minimal environment, `HOME` in the scratch dir.
Install uses `--ignore-scripts` and, since the review of this PR, `--ignore-pnpmfile` (pnpm `install --help`: disables hooks of `.pnpmfile.cjs`; tag 1.1.415 has no root `.pnpmfile.cjs`, checked through the GitHub contents API, and the first run did NOT pass the flag), so no dependency lifecycle script runs and no pnpmfile hook is loaded; the only code executed from the checkout is its own `build:browser`
(the build). No analysed-repo or fixture code is ever run. Emitted files are detected as new or changed files under `packages/pyright` (the build writes to `packages/pyright/dist/playground`, verified by the first run).

Manifest fields: repo, tag, commit, build time, node version, npm and git versions, sha256 of `package-lock.json`, and per emitted file the
path, raw bytes, gzip (level 9) bytes and sha256, plus totals and build wall time.

## Inspector rules and classification

The inspector is a HEURISTIC textual scan and is NOT a security proof or a security gate. It matches simple and common forms
(including `window.`/`self.`/`globalThis.` prefixes, `(0,eval)`, aliasing such as `=fetch`, bracket access, variable-argument `Function`
and timers, unicode escapes, `document['write']`, on* handlers, inline html scripts, synchronous XHR `open`) and over-approximates by also
matching inside strings and comments. It can miss, by design: names built at runtime (`self['fe'+'tch']`, `String.fromCharCode`, `atob`),
`Reflect.get`/descriptor access, destructuring or indirect aliasing (`const {fetch}=self`, `const g=self; g.fetch(u)`), capabilities reached
through other objects, code loaded from `data:`/`blob:` URLs, and obfuscation beyond the `\u00XX` heuristic. The WebAssembly import section
is NOT inspected and `.wasm` files are not scanned. The runtime negative test (worker cannot reach XHR/fetch, a later slice) remains the
authority. `.js/.mjs/.cjs` and `.html` (inline scripts and handlers) are scanned; every other emitted file is printed as UNSCANNED and the
CLI exits 1 unless its extension is allowed with `--allow-unscanned .map,...`. The CLI also exits 1 on any blocking finding, and with
`--strict` on needs-replacement or needs-review findings; exit 2 is a usage error.

| Classification | Meaning | Rules |
|---|---|---|
| blocking | fails the CSP `script-src 'self' 'wasm-unsafe-eval'` or loads remote code | `eval(`, `new Function(`/`Function("...")` (except the constant `return this` probe), string-argument `setTimeout/setInterval`, `importScripts` or `import()` of a remote URL, `document.write`, inline `on*` handler attributes |
| needs-replacement | gives the worker a network or sync-IO capability or runtime code loading that our adapter must replace | `fetch`, `XMLHttpRequest`, synchronous `.open(m, url, false/!1)`, `WebSocket`, `EventSource`, `sendBeacon`, `importScripts` with a non-literal target, `import()` with a non-literal specifier |
| needs-review | bracket access to a sensitive name, unicode escapes (noisy in benign strings); a human or runtime check decides | `self['eval']`, `\\u00XX`, `\\u{..}` |
| benign | cannot execute a hazard, with the justification recorded in the finding | `typeof X` feature detection, same-origin relative `import("./x.js")`, constant `Function("return this")` probe (benign only if the caller falls back; confirm in the runtime negative test) |

Each finding carries file, character offset, line, rule, category, classification, justification, matched text and about 60 characters of context.
The synchronous `XMLHttpRequest` filesystem and cancellation code that `EVALUATION.md` section 3 says must be replaced is expected to surface as
`XMLHttpRequest` plus `sync-xhr-open` needs-replacement findings; that expectation was CONFIRMED by the first run (results below) for both the filesystem and cancellation: the cancellation that runs is a synchronous XHR GET on a `blob:` URL. The SharedArrayBuffer and Atomics reading of cancellation in the first version of this record was wrong (see "Cancellation mechanism" below).

## Validation of this slice

| Check | Result |
|---|---|
| `vitest run` in `tools/pyright-browser` | PASS, 94 tests (87 slice 1 + 4 package-manager + 3 emitted-file and listTree) |
| `tsc --noEmit` in `tools/pyright-browser` | PASS |
| `biome check --error-on-warnings .` | PASS (exit 0) |
| Build, audit, bundle sizes, inspector on real bundle | RUN (results below); rebuild comparison NOT_RUN |

## First real run (CIB-22)

Label: Implemented evidence for ONE run; Proposed conclusions. Date 2026-12-03, macOS Darwin 24.6.0.
Heavy admission was ADMIT immediately before the run (`ADMIT heavy | pressure=1 swapIO=12.3MiB/s compressor=4% load/core=0.3`).

### Attempts and the defects the run found

| # | Result | Cause |
|---|---|---|
| 0a | FAIL at node start (exit 1, 0.30 s) | sandbox profile denied `lstat` of the home ancestors; node realpath needs metadata. Fixed in `sandbox.sb` (`file-read-metadata` allowed; contents and listings stay denied). |
| 0b | FAIL at "refusing: no package-lock.json" (5.7 s, after the verified clone) | Tag 1.1.415 uses pnpm (`pnpm-lock.yaml`, root `packageManager` `pnpm@11.21.0`); `build.ts` assumed npm. Fixed (commit "Build with pnpm when the pinned tag ships pnpm-lock.yaml", test `pm.test.ts`). |
| 1 | PASS (exit 0) | The sandboxed run recorded below. |

Defect 2 (the pnpm lockfile above is defect 1; the sandbox profile in 0a was a profile bug), found from run 1 output: the extension whitelist in `build.ts` recorded 4 of the 760 files `build:browser` wrote (all 753 `.pyi` stubs,
`LICENSE.txt`, `typeshed-fallback/LICENSE/LICENSE` and `typeshed-fallback/stdlib/VERSIONS` were dropped). Fixed by recording every new or changed
file (`emitted.ts`, unit test). That fix has NOT been exercised by a second real build (admission refused), so the `manifest.json` of run 1 below is the
old 4-file manifest and the full 760-file figures are recomputed post hoc from the same `dist/playground` directory with the same `describeFile` code.

### Command lines, environment and cost

```sh
# profile: tools/pyright-browser/sandbox.sb ; HOME_DIR=<HOME> ; NODE_PREFIX=<HOME>/.local/share/mise/installs/node/24.20.0
# TOOL_DIR=<repo>/tools/pyright-browser ; SCRATCH=<TMPDIR>/pb-run1 (new dir) ; OUT=<repo>/tools/pyright-browser/out
/usr/bin/time -l sandbox-exec -D HOME_DIR=... -D NODE_PREFIX=... -D TOOL_DIR=... -D SCRATCH=... -D OUT=... -f sandbox.sb \
  <node 24.20.0> src/build.ts --run --audit --scratch <SCRATCH> --out <OUT>/run1 </dev/null
node src/inspect-cli.ts out/run1/bundle --json out/run1/inspect.json      # exit 1: unscanned folderIndex.json not allowed, no blocking finding
```

| Item | Value |
|---|---|
| Wall time, whole script (clone, install, audit, build, manifest) | 98.75 s (`/usr/bin/time -l`) |
| Of which `build:browser` | 60.1 s (`buildMs` 60129) |
| Peak RSS (largest process in the tree, `maximum resident set size`) | 879,591,424 B (839 MiB) |
| Inspector run | 0.36 s, 83.9 MB peak RSS |
| Node | v24.20.0 (explicit path; the default `node` of a non-interactive shell here was v26.8.1 and was NOT used) |
| pnpm | 11.21.0 (via corepack, pinned by the tag's `packageManager`) |
| git | 2.33.0 |
| Tag commit check | `git rev-parse HEAD` = `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e` = pinned sha (PASS, `assertPinnedCommit`) |
| Lockfile | `pnpm-lock.yaml`, sha256 `eb1f737efe0d00c5e86c8e342585f4972898a7644968ded68989b62a0d00a81b` |
| Install | `pnpm install --frozen-lockfile --ignore-scripts` as run (the `--ignore-pnpmfile` flag was added afterwards; no root `.pnpmfile.cjs` exists at the tag); no dependency lifecycle script run |
| Scratch size after install and build | about 1.4 GB (removed afterwards) |

### Sandbox actually used (`tools/pyright-browser/sandbox.sb`)

`(allow default)`, then deny `file-read*` under the home directory except: node's install directory, `tools/pyright-browser` (read), the scratch and `out/`;
`file-read-metadata` allowed everywhere (names and stat data are readable anywhere, and the top level of the home directory is listable; file contents and deeper listings under home are denied); `file-write*` denied except scratch, `out/` and the null/tty devices.
Probe results before the run (each denied access returned "Operation not permitted"): read `~/.ssh`, read `~/.claude/CLAUDE.md`, write `~/zz`, write
into `tools/pyright-browser/src`; allowed: write into scratch, `curl -I https://registry.npmjs.org` (HTTP/2 200). Limitations: `(allow default)` also leaves unix-domain sockets, process and mach services open; network is NOT host-restricted
(github.com and the registry only is a recommendation this profile cannot express); `sandbox-exec` is deprecated by Apple; Docker was not used
(`/usr/local/bin/docker` exists but daemon state was not checked and a bind-mount-free container was not set up); reads outside the home (for example `/Users` siblings, `/private/var`, `/etc`) are allowed.
`build:browser` ran under pnpm with the build's own `rspack`; the sandbox does not prove the build is harmless, only that it could not read or write the home.

### Residual trust gaps

- pnpm 11.21.0 was fetched by corepack from the npm registry using the tag's `packageManager` value `pnpm@11.21.0` without a `+sha512` integrity suffix, so the downloaded pnpm was not hash-verified (residual trust gap; pin with `+sha512.<hash>` or pre-verify before vendoring).
- The lockfile (`lockfileIncludeTarballUrl: false`) pins versions and integrity of dependencies; the registry itself is trusted.
- `listTree` in `build.ts` skips symlinks, so a symlink emitted by the build would not be recorded in the manifest (whether the build emitted any symlink was not checked; a listTree test was added).

### Output location and emitted files (resolves the NOT_VERIFIED about detection)

`build:browser` writes `packages/pyright/dist/playground/` (rspack `output.path`, `clean: true`). 760 files, 6,771,766 raw bytes, 1,546,631 bytes gzip
(level 9, each file gzipped separately, then summed). No `.wasm`, no `.map`, no WebAssembly string in `worker.js`. Tree hash (sha256 over
`<file sha256>  <path>` lines sorted by path): `2d948d0275769b15a9900ef9a7a74eaafbed94351af2db53dfa3ca5cf7453860`.

| File | Raw B | gz B | sha256 |
|---|---:|---:|---|
| `dist/playground/worker.js` | 3,572,229 | 826,564 | `10a65b26d909748908f320024e49b35698d8adf6bc612f16e95c4c23f850d787` |
| `dist/playground/client.js` | 258,140 | 61,458 | `d644c3fd0e1d246f22b2b1ceb0f173c605d6a2dd90be56fd3ae3640bc2b8434f` |
| `dist/playground/folderIndex.json` | 35,716 | 4,555 | `f04ee825e60472860f9361b8c36717287317a2662c72a000bcc3f49fad753f06` |
| `dist/playground/index.html` | 1,476 | 683 | `d2e17908d9479f4ae22cdc20eb8bb0cd768310c677fc84840c29cbf1e461a357` |
| `dist/playground/LICENSE.txt` | 1,150 | 696 | `f7c936bc43f132b08497ac952e9376cbc102e5eedb4bf6ec902ea8442bd9c68d` |
| 753 `.pyi` under `typeshed-fallback/stdlib` | 2,883,908 | 645,822 | (per file hashes not recorded in this document) |
| `typeshed-fallback/stdlib/VERSIONS`, `typeshed-fallback/LICENSE/LICENSE` | 19,147 | 6,853 | not recorded |

The manifest `out/run1/manifest.json` of the run lists only the first four rows' files (raw 3,867,561 B, gz 893,260 B): that is the defect above, not the bundle size.
Runtime-relevant size: `worker.js` 0.83 MB gz plus stdlib stubs 0.65 MB gz (the addendum states stubs 4.8 MB raw and about 0.5 MB gz; this run measured 2.88 MB raw and 0.65 MB gz summed per file; the difference is NOT_VERIFIED, for example a different stub set or measurement method).
`client.js` and `index.html` are the upstream playground page, not needed by the extension.

### Licence of the Pyright source (resolves the NOT_VERIFIED); third-party licences NOT reviewed

Tag 1.1.415 source `LICENSE.txt` (1,150 B, sha256 `f7c936bc...9c68d`, identical to the emitted copy) begins "MIT License / Pyright - A static type checker for the Python language /
Copyright (c) Microsoft Corporation. All rights reserved." followed by the standard MIT permission and warranty text: the Pyright source licence is MIT (SPDX `MIT`). (Identified as MIT by reading the text, not by an SPDX matcher: NOT_VERIFIED by tool.)
Emitted `typeshed-fallback/LICENSE/LICENSE` is the typeshed licence (Apache-2.0 text start; the file is 236+ lines and also lists per-stub third-party licences; not reviewed).
Licences of the bundled third-party code, the typeshed stubs and the roughly 1,168 npm dependencies were NOT reviewed (which of them end up in `worker.js` is NOT_VERIFIED).

### Vulnerability check

`pnpm audit --json` on the frozen lockfile (the `--audit` flag; the output file is still named `npm-audit.json` by `build.ts`): 102 advisories,
vulnerabilities by severity critical 2, high 51, moderate 41, low 8; 1,168 total dependencies (51 prod, 1,116 dev, 117 optional per the report's own metadata; the optional count overlaps the prod and dev counts, so they do not sum to the total).
The two critical entries are the same `cross-spawn` advisory (command injection on Windows when spawning batch files), reached through the build tooling
(eslint, lerna, cross-env and the pyright package scripts); the high entries are in `brace-expansion`, `tar`, `pacote`, `browserslist` and others
reached through lerna, webpack plugins and `vsce`. Whether any vulnerable package's code is bundled into `worker.js` was NOT determined (NOT_VERIFIED);
the advisories as listed are in install and build tooling, which `--ignore-scripts` and the sandbox limit but do not eliminate (the sandbox leaves the network open, see Sandbox). Install-time risk is reduced, not removed;
OSV: NOT_RUN (no `osv-scanner` installed, `api.osv.dev` not queried). The earlier addendum claim "npm audit 0, OSV none" applies to the npm 1.1.414 CLI package, not this build.
No advisory is known to affect the shipped bundle contents, and that is NOT_VERIFIED (see above); the findings are a toolchain finding for the build sandbox owner decision.

### Inspector over every emitted file

Inspector input was the 4-file bundle of the run (the 753 stubs are Python text and are not JavaScript; `.pyi`, `LICENSE`, `VERSIONS` were not scanned).
Totals: scanned 3 (`client.js`, `index.html`, `worker.js`); unscanned 1 (`folderIndex.json`, data); blocking 0; needs-replacement 23; needs-review 2; benign 8.
`.wasm` files: none emitted (nothing to list; the wasm import section question does not arise for this bundle, and `grep` finds no `WebAssembly` in `worker.js`).

| Class | File | Rule (count) | What it is |
|---|---|---|---|
| blocking | none | blocking rules (`eval(`, `new Function(`, `importScripts` or `import()` of a remote URL, `document.write`, inline handlers): 0 findings | An independent regex over `worker.js` found 0 `importScripts`, 0 `fetch`, 0 `new Function`, 0 `WebSocket`, 0 `sendBeacon`, 0 `EventSource`, 0 `import(`, 0 `WebAssembly`; the 6 `eval` hits are Spanish and other message strings and an `"eval"` name check in the checker. |
| needs-replacement | `worker.js` | `XMLHttpRequest` (4), `sync-xhr-open` (3) | The upstream browser file system (`readFileRangeSync` sync GET with a `Range` header; `_getContent` sync GET; `_getTextAsync` async GET for `folderIndex.json`), plus the cancellation receiver `cancellation/objectURLReceiverStrategy.ts`, a sync GET on the request's `$objectURL` (a `blob:` URL). Of the 3 `sync-xhr-open` findings, two are the file system and one is cancellation itself. This is the sync XHR filesystem and cancellation code the evaluation said must be replaced: CONFIRMED by the source reading below; the finding-to-function mapping of the bundled `worker.js` is NOT_VERIFIED. |
| needs-replacement | `client.js` | `XMLHttpRequest` (1), `sync-xhr-open` (1) | Presumably the same cancellation receiver, bundled into the playground page through `browserConnection.ts`; not traced in `client.js`: NOT_VERIFIED. |
| needs-replacement (false positive) | both | `timer-variable` (14: 7 in `client.js`, 7 in `worker.js`) | `setTimeout(fn, 0)` and polyfill/`timer` wrappers whose first argument is a function; heuristic flags a non-literal first argument. Not string-eval; reviewed by reading the contexts. No action. |
| needs-review | `worker.js` | `unicode-escape` (2) | `"\u0000"` key separator and `"\u007f"` JSON replace; benign strings. |
| benign | both | `handler-property` (6), `Function` (2) | `onmessage`/`onclick` function assignments; `Function("return this")` global probe inside `try`, which throws under our CSP and falls back to `globalThis` (benign only if the fallback holds: runtime negative test still required). |

Expectation check: sync XHR is present for the filesystem and for cancellation, as predicted.

#### Cancellation mechanism (corrected)

Read from the source at tag 1.1.415 (commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`) with `gh api` on `microsoft/pyright`, `packages/pyright-internal/src/browser/`:
`worker.ts` calls `createBrowserConnection(self, 'url')`. `browserConnection.ts` maps `'url'` to `ObjectURLReceiverStrategy` and `ObjectURLSenderStrategy`, and `'sharedArray'` to `SharedArrayReceiverStrategy` and `SharedArraySenderStrategy`.
The sender creates a `blob:` URL per request (`URL.createObjectURL(new Blob())`), puts it in the request as `$objectURL`, and cancels by revoking it.
The receiver polls: `new XMLHttpRequest()` and `request.open('GET', objectURL, false)` run outside its `try`, `request.send(null)` runs inside, and a throw from `send` means cancelled. So the cancellation that runs is a synchronous XHR on a `blob:` URL, and `new XMLHttpRequest()` is not guarded.
The `SharedArrayBuffer` and `Atomics` hits (6 and 2 in `worker.js`, counted by the first run) come from the `vscode-languageserver/browser` SharedArray strategies, which are bundled only because `browserConnection.ts` imports them; they do not run unless `'sharedArray'` is passed, and `worker.ts` passes `'url'`.
Not run in a browser: that cancellation works in our environment, and the `Atomics` hit count mapping to those strategies, are NOT_VERIFIED.

Consequence, Proposed (not decided): our own overlay worker entry will not import upstream `worker.ts`, `BrowserFileSystem` or `browserConnection.ts`, so `XMLHttpRequest`, blob-URL cancellation and the bundled SharedArray code drop out of the worker we ship; cancellation is by `worker.terminate()`.
This needs the overlay entry to build and the inspector to confirm the absence (NOT_RUN).
No `fetch` exists in the bundle; the only network capability is `XMLHttpRequest` in the file-system class, which a replacement `FileSystem` (the PySnapshotVfs slice) removes. The cancellation `XMLHttpRequest` targets a `blob:` URL, not the network, and goes away with the upstream connection.
CSP `script-src 'self' 'wasm-unsafe-eval'`: no `eval`/`new Function` blockers were found, and there is no wasm, so `'wasm-unsafe-eval'` is not required by this bundle. The heuristic limits stated above still apply; a runtime test is the authority.

### Reproducibility

NOT_RUN. Heavy admission refused for the entire retry window (about 50 minutes, retried every 30 s); last texts:
`REFUSE heavy | pressure=1 swapIO=114.2MiB/s compressor=4% load/core=0.4 ... reason: sustained swap I/O 114.2 MiB/s >= 16` and
`REFUSE heavy | ... reason: hysteresis: recovering (0/3 good checks >= 30s apart)`. No per-file sha256 comparison exists, so identical or different is NOT_VERIFIED.
Known sources of difference to look for in the first comparison: `builtAt`, rspack hash-based chunk names (none seen: output has fixed names `worker.js`, `client.js`), and absolute paths embedded in source maps (none emitted).
The emitted-file fix is covered by a unit test only.

### Recommendation (Proposed)

Proposed, static evidence only (one build, a heuristic scan, no runtime test): viable as primary, with replacement code of one kind: the bundle builds from the pinned tag in about 99 s and 0.82 GiB (839 MiB) peak RSS, has an MIT Pyright source licence (third-party and typeshed licences NOT reviewed), has no `eval(` or `new Function(` call, `importScripts`, `fetch`, `WebSocket` or wasm found by the static scan (one constant `Function("return this")` probe exists; the 6 `eval` regex hits are message strings and a name comparison),
and its only network and sync-IO capability is the XHR-based file system class, which our `FileSystem` replacement (VFS adapter) must supersede; its cancellation is a sync XHR on a `blob:` URL that the overlay worker entry would drop in favour of `worker.terminate()` (Proposed, see "Cancellation mechanism").
The ADR-0003 addendum fallback trigger ("fails the CSP, network, memory or accuracy gates on measurement") is NOT met on the CSP and network gates as measured statically. Memory (in a browser worker) and accuracy are NOT_RUN. Open before vendoring: byte-identical rebuild (NOT_RUN), OSV (NOT_RUN),
dependency licence review (NOT_RUN), a second real build to exercise the emitted-file fix, and the runtime negative test that the worker cannot reach XHR or fetch.
