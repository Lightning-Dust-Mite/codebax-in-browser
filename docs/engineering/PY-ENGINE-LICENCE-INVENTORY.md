# Python engine licence inventory (CIB-77)

Scope: what is bundled in `codebaxEngine.js` and `typeshed-stdlib.js` (Pyright 1.1.415 overlay build, `apps/extension/py-engine.lock.json`).
Date: 2026-12-05. Basis: `origin/main` at `5549f46`, plus a shallow fetch of the pinned Pyright commit read as untrusted data (no code run, no install, no build).
This is an engineering inventory. It is NOT legal clearance and NOT a compliance sign-off.
Update (CIB-77 implementation PR, base `origin/main` at `f319eb3`): actions A1 (static part), A2, A3, A5 and A6 are implemented in code; the bundled-package closure is now derived from the build inputs (section 3.3) instead of the 51-package upper bound. Hosted CI is the evidence for everything that needs a build or a test run; this PR was authored without running tsc, vitest or a build locally, so those results are NOT_VERIFIED until the PR's checks are green.

Labels: VERIFIED = read in a file or metadata record named below. NOT_VERIFIED = inferred, from memory, or not inspectable without the built bundle.
Actions A1 to A8 are the numbering of the CIB-77 licence audit.

## 1. Summary

| Question | Answer | Status |
|---|---|---|
| Pyright licence at the pinned commit | MIT, Copyright (c) Microsoft Corporation | VERIFIED (pinned `LICENSE.txt` read) |
| Declared licences of the runtime dependency closure (51 packages, upper bound) | 0BSD, BSD-2-Clause, BSD-3-Clause, ISC, MIT only | VERIFIED as declared metadata; superseded by the next two rows for what ships |
| Packages `codebaxEngine.js` can contain (static closure from the overlay entry, section 3.3) | 11: vscode-jsonrpc, vscode-languageserver, vscode-languageserver-protocol, vscode-languageserver-textdocument, vscode-languageserver-types, vscode-uri, buffer, base64-js, ieee754, path-browserify, process; licences MIT (10) and BSD-3-Clause (ieee754); plus the rspack runtime code the bundle carries (`@rspack/core` 2.2.2, MIT, Copyright (c) 2022-present Bytedance), listed in the notices too | VERIFIED as a static derivation over the pinned tree; the tarball integrities equal the pinned `pnpm-lock.yaml` and each licence text was read. A hosted bundle module report is NOT_VERIFIED |
| Of the other 40 packages (chalk, chokidar, smol-toml, jsonc-parser, tmp, @yarnpkg/*, fs-extra, ...) | not reachable from the overlay entry through value imports | VERIFIED statically; string-marker spot checks on a build with the locked engine sha256 agree (section 3.3), which is a heuristic, not proof |
| Licence of typeshed stdlib | Apache-2.0 with MIT portions (typeshed `LICENSE`) | VERIFIED (pinned `LICENSE` read) |
| Per-file licence headers in the 753 stdlib stubs | none found | VERIFIED (scan, section 4) |
| Copyleft (GPL, LGPL, AGPL, MPL, EPL) found | none found in the closure's declared licences or in the stdlib stubs | VERIFIED for what was scanned; absence in the real bundle is NOT_VERIFIED |
| Licence notices carried in the build output | before this PR: none (the overlay build drops the upstream copy step for `LICENSE.txt` and the typeshed `LICENSE`). With this PR: `THIRD-PARTY-NOTICES.txt` at the root of `.output/chrome-mv3`, hash-pinned in `py-engine.lock.json` and required by `check-built` | before: VERIFIED (configs compared, section 5). After: implemented; the build and check results are NOT_VERIFIED until hosted CI is green |

## 2. Pinned inputs

| Input | Value | Evidence |
|---|---|---|
| Pyright commit | `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e` (version 1.1.415) | `apps/extension/py-engine.lock.json`; `git fetch --depth 1` of that exact commit from `microsoft/pyright` succeeded and `git log` shows "Bump version to 1.1.415" |
| Pyright dependency lockfile | `pnpm-lock.yaml`, sha256 `eb1f737efe0d00c5e86c8e342585f4972898a7644968ded68989b62a0d00a81b` | equals `build.lockfileSha256` in `py-engine.lock.json` (computed on the fetched file), so the versions below are the build's versions |
| Pyright `LICENSE.txt` | sha256 `f7c936bc43f132b08497ac952e9376cbc102e5eedb4bf6ec902ea8442bd9c68d`; MIT text | read in full |
| typeshed commit | `0abbaf725bf8439af222272e14326037fa5d4b2b` | `packages/pyright-internal/typeshed-fallback/commit.txt` at the pinned Pyright commit |
| typeshed `LICENSE` | sha256 `295f8538c94ae5c3043301cf7cff1c852dab6a786a8ddee471e061b40d5ecabe` | read: Apache-2.0 text, then "Parts of typeshed are licensed under different licenses (like the MIT license)" and the MIT text, Copyright (c) 2015 Jukka Lehtosalo and contributors |
| Overlay | `tools/pyright-browser/overlay/*` (Apache-2.0, ours), hashes in the lock file | repository `LICENSE` |

Correction to older docs: `docs/discovery/py-engine/EVALUATION.md` records typeshed `289e5d35...`. That is not the typeshed commit shipped with the pinned Pyright (`0abbaf72...`). `EVALUATION.md` section 3 inspects the npm package `pyright@1.1.414`, whose typeshed commit that value may well be (NOT_VERIFIED here); it is not the engine the extension ships. The shipped engine is the `1.1.415` overlay build pinned in `py-engine.lock.json`, with typeshed `0abbaf72...`. The EVALUATION.md row now says so (CIB-77 PR).

## 3. Component table

Licences below are the `license` field of the registry metadata record for each exact `name@version` (npm registry, fetched 2026-12-05). For 48 of the 51 packages the registry `dist.integrity` equals the integrity recorded in the pinned `pnpm-lock.yaml`. For `buffer`, `path-browserify` and `process` the lockfile records an older sha1 form, so the equality check was not made. A declared licence is metadata, not the licence text, and no per-package LICENSE file was read; status for the licence column is therefore VERIFIED (declared) and not a reading of the text.

The closure was computed by walking the pinned lockfile from the runtime `dependencies` of `packages/pyright-internal` plus `buffer`, `path-browserify` and `process` (the browser build's fallbacks, `packages/pyright`). It is an upper bound: the packages that reach `codebaxEngine.js` are a subset and are NOT_VERIFIED until the built bundle is inspected (section 6). Build-time tools (`@rspack/core` 2.2.2, declared MIT; `ts-loader`, TypeScript, webpack, jest and the other devDependencies) compile the bundle and are not runtime dependencies. Whether rspack runtime helper code is inlined into the output is shown by the lock file's `reviewedFindings` (a global helper is present) and carries the same MIT notice duty; the licence declaration is VERIFIED, the extent of inlining is NOT_VERIFIED.

### 3.1 Core components

| Component | Version | Licence | Obligation | Licence status | Evidence |
|---|---|---|---|---|---|
| Pyright (`pyright-internal`) | 1.1.415 @ `1205312a...` | MIT | keep the copyright and permission notice in all copies or substantial portions (including minified or binary form) | VERIFIED | pinned `LICENSE.txt`; `packages/pyright-internal/package.json` declares MIT |
| CodeBax overlay | repo head | Apache-2.0 | ours; combined output still needs the MIT notice | VERIFIED | repository `LICENSE`; `tools/pyright-browser/overlay/` |
| typeshed stdlib stubs (753 `.pyi` + `VERSIONS`) | `0abbaf72...` | Apache-2.0, with MIT portions | Apache-2.0: provide a copy of the licence, keep notices, mark changes; MIT: keep notice | VERIFIED | typeshed `LICENSE` at the pinned commit |
| typeshed third-party `stubs/` | n/a | per package | not shipped: `tools/pyright-browser/src/build.ts` packs only `typeshed-fallback/stdlib` (`collectStdlib`) | VERIFIED not shipped (code reading) | `build.ts` line 136 |

### 3.2 Runtime dependency closure (declared licences)

"Direct" marks a runtime dependency named in `pyright-internal` or in the browser fallbacks. "Static importers" is a hint only (non-test source files under `packages/pyright-internal/src` that import the package by name); it does not show the package is in the bundle.

| Package | Version | Declared licence | Direct | Static importers (hint) | Bundled |
|---|---|---|---|---|---|
| vscode-languageserver | 10.1.0 | MIT | yes | 53 | NOT_VERIFIED (overlay entry imports `CancellationToken` from it) |
| vscode-languageserver-protocol | 3.18.2 | MIT | yes | 9 | NOT_VERIFIED |
| vscode-languageserver-types | 3.18.0 | MIT | yes | 10 | NOT_VERIFIED |
| vscode-languageserver-textdocument | 1.0.13 | MIT | yes | 5 | NOT_VERIFIED |
| vscode-jsonrpc | 9.0.1 | MIT | yes | 18 | NOT_VERIFIED (BUILD-OVERLAY doc says its classes appear in the bundle) |
| vscode-uri | 3.1.0 | MIT | yes | 3 | NOT_VERIFIED |
| jsonc-parser | 3.3.1 | MIT | yes | 1 | NOT_VERIFIED |
| smol-toml | 1.9.1 | BSD-3-Clause | yes | dynamic import in `tomlUtils.ts` (eager) | NOT_VERIFIED |
| process | 0.11.10 | MIT | yes (browser shim, aliased) | n/a | NOT_VERIFIED (alias in rspack config) |
| buffer | 6.0.3 | MIT | yes (fallback and `Buffer` provider) | n/a | NOT_VERIFIED (fallback in rspack config) |
| path-browserify | 1.0.1 | MIT | yes (fallback for `path`) | n/a | NOT_VERIFIED |
| base64-js | 1.5.1 | MIT | via buffer | n/a | NOT_VERIFIED |
| ieee754 | 1.2.1 | BSD-3-Clause | via buffer | n/a | NOT_VERIFIED |
| chalk | 4.1.2 | MIT | yes | 1 (CLI entry) | NOT_VERIFIED |
| ansi-styles, color-convert, color-name, has-flag, supports-color | 4.3.0, 2.0.1, 1.1.4, 4.0.0, 7.2.0 | MIT | via chalk | n/a | NOT_VERIFIED |
| chokidar | 3.6.0 | MIT | yes | 1 (file watcher) | NOT_VERIFIED |
| anymatch, glob-parent, graceful-fs | 3.1.3, 5.1.2, 4.2.11 | ISC | via chokidar / fs-extra | n/a | NOT_VERIFIED |
| binary-extensions, braces, fill-range, fsevents, is-binary-path, is-extglob, is-glob, is-number, normalize-path, picomatch, readdirp, to-regex-range | 2.3.0, 3.0.3, 7.1.1, 2.3.3, 2.1.0, 2.1.1, 4.0.3, 7.0.0, 3.0.0, 2.3.2, 3.6.0, 5.0.1 | MIT | via chokidar | n/a | NOT_VERIFIED (`fsevents` is a macOS native optional dependency) |
| @yarnpkg/fslib | 2.10.4 | BSD-2-Clause | yes | 1 (`realFileSystem.ts`) | NOT_VERIFIED |
| @yarnpkg/libzip | 2.3.0 | BSD-2-Clause | yes | 1 | NOT_VERIFIED |
| @types/emscripten | 1.41.5 | MIT | via libzip | n/a | NOT_VERIFIED (type declarations only, no runtime code expected) |
| tslib | 1.14.1 | 0BSD | via fslib | n/a | NOT_VERIFIED |
| command-line-args | 5.2.1 | MIT | yes | 1 (CLI entry) | NOT_VERIFIED |
| array-back, find-replace, lodash.camelcase, typical | 3.1.0, 3.0.0, 4.3.0, 4.0.0 | MIT | via command-line-args | n/a | NOT_VERIFIED |
| fs-extra | 11.3.6 | MIT | yes | loaded through `getRequire` in `pprof/profiler.ts` | NOT_VERIFIED |
| jsonfile, universalify | 6.2.1, 2.0.1 | MIT | via fs-extra | n/a | NOT_VERIFIED |
| source-map-support | 0.5.21 | MIT | yes | 1 | NOT_VERIFIED |
| buffer-from | 1.1.2 | MIT | via source-map-support | n/a | NOT_VERIFIED |
| source-map | 0.6.1 | BSD-3-Clause | via source-map-support | n/a | NOT_VERIFIED |
| tmp | 0.2.7 | MIT | yes | 1 | NOT_VERIFIED |

Obligations by licence in this set:
- MIT, ISC, BSD-2-Clause: keep the copyright and permission notice with copies or substantial portions.
- BSD-3-Clause: the same, plus the no-endorsement clause.
- 0BSD: no notice duty.
- None of these licences requires a source offer.

Result for the closure: no GPL, LGPL, AGPL, MPL, EPL, CC-BY-SA or UNKNOWN declared licence. This is declared metadata for the exact versions the build resolves; the bundled subset is NOT_VERIFIED.

### 3.3 Packages the bundle can actually contain (CIB-77)

Method (all inputs read as data: no install, no build, no execution of the pinned tree):
1. Start at the overlay entry `packages/pyright-internal/src/codebax/codebaxEngine.ts` (copied from `tools/pyright-browser/overlay/`).
2. Follow relative imports through the pinned tree. Each file was transpiled with TypeScript 5.9.3 (the tarball integrity equals the repository `pnpm-lock.yaml`), so imports used only as types are elided exactly as ts-loader elides them, and only the remaining `require()` and dynamic `import()` sites were followed. 173 source files are reached.
3. Collect the bare specifiers that remain: `os`, `path`, `v8`, `worker_threads` (Node built-ins; `os`, `v8` and `worker_threads` resolve to `false` in `rspack.codebax.config.js`, `path` falls back to `path-browserify`) and the npm packages `vscode-jsonrpc`, `vscode-languageserver`, `vscode-languageserver-textdocument`, `vscode-languageserver-types`, `vscode-uri`.
4. Add the rspack `ProvidePlugin` and `resolve` entries of the overlay config: `process` (browser shim), `buffer` and `path-browserify`.
5. Add their runtime dependencies from the pinned `pnpm-lock.yaml`: `vscode-languageserver` -> `vscode-languageserver-protocol` -> `vscode-jsonrpc`, `vscode-languageserver-types`; `buffer` -> `base64-js`, `ieee754`.
6. Download each tarball and compare its integrity with the lockfile value (all 11 equal, including the three older sha1 records); read the licence file of each.

Result: 11 npm packages, plus the bundler (`@rspack/core` 2.2.2, tarball integrity equal to the lockfile, MIT; the lock's `reviewedFindings` record its runtime global helper in the bundle, and the earlier version of this document noted that rspack runtime code carries the same MIT notice duty; whether it also carries a webpack-derived notice that should be reproduced is NOT_VERIFIED, its `LICENSE` names only Bytedance) (the table in `apps/extension/scripts/thirdPartyNotices.ts`; the licence texts are committed under `apps/extension/third-party/` and hash-pinned in `py-engine.lock.json`). Not reached from the overlay entry: `jsonc-parser`, `smol-toml`, `tmp`, `chalk`, `chokidar`, `command-line-args`, `fs-extra`, `source-map-support` and `@yarnpkg/*` with their dependencies, because the files that import them (configuration service, real file system, CLI) are not reached once type-only imports are elided.

Cross-check on bytes: a locally kept build whose `codebaxEngine.js` has the locked sha256 `d5e0bda2...c318` was searched for distinctive strings (grep, no execution). Present: the vscode-uri error text, the path-browserify error text, the base64-js error text (so `buffer` is bundled), the process shim error text, `lineOffsets` (textdocument), jsonrpc and protocol names. Absent: smol-toml, jsonc-parser, tmp, chalk, chokidar and yarnpkg identifiers. Minification can rename identifiers, so this is a heuristic that agrees with the static result and does not replace a module report.

Limits: this is an upper bound (tree shaking can only remove code); `require()` calls with computed specifiers are invisible to the walk; the walk relies on TypeScript's single-file import elision, which matches ts-loader for ordinary imports. A hosted rspack module report intersected with this list stays NOT_VERIFIED and is the planned follow-up (section 6).

## 4. typeshed stdlib scan (pinned commit)

| Check | Result | Status |
|---|---|---|
| `.pyi` files under `stdlib/` | 753 | VERIFIED |
| Non-`.pyi` files under `stdlib/` | 1 (`VERSIONS`) | VERIFIED |
| Files whose first three lines mention a licence or copyright | 0 | VERIFIED |
| Case-insensitive matches for "copyright", "SPDX", "all rights reserved", "licensed under", "creative commons", "(c) YYYY" | 3 lines, all API identifiers (`setcopyright`, `copyright: _sitebuiltins._Printer`, `copyright: str`), no notice text | VERIFIED |
| Word-bounded matches for GPL, LGPL, AGPL, MPL, EPL, CDDL, GNU General, Mozilla Public, Eclipse Public | 0 | VERIFIED |
| Other lines mentioning "licence" or "license" | stub declarations of the Python stdlib API (`license`, `get_license`, `licence`) only | VERIFIED |
| `NOTICE` or `THIRD-PARTY` file in the Pyright tree | none under the typeshed directory; one unrelated `thirdparty` directory name under `stubs/pony` (not shipped) | VERIFIED |

So the only licence text for the shipped stubs is the typeshed `LICENSE` file, and `typeshed-stdlib.js` does not contain it.

## 5. What the build output carries

| Item | Upstream browser build (pinned `packages/pyright/rspack.browser.config.js`) | CodeBax overlay build (`tools/pyright-browser/overlay/rspack.codebax.config.js`) | Status |
|---|---|---|---|
| Copy of Pyright `LICENSE.txt` into the engine output directory | yes (CopyRspackPlugin pattern) | no (plugin removed on purpose, per the overlay header comment); unchanged by CIB-77 so the engine bytes and overlay hashes stay as locked | VERIFIED (both configs read) |
| Copy of typeshed `LICENSE` into the engine output directory | yes | no, same reason | VERIFIED |
| Banner or legal-comment step | none seen | none | VERIFIED (config read); whether SWC keeps upstream `/*! ... */` comments in the minified bundle is NOT_VERIFIED |
| Notices in `typeshed-stdlib.js` | n/a | none (JSON string payload only); the Apache-2.0 notice for the stubs is carried by `THIRD-PARTY-NOTICES.txt` | VERIFIED by the generator code and the docs |
| `THIRD-PARTY-NOTICES.txt` | n/a | rendered by `apps/extension/scripts/thirdPartyNotices.ts` from `apps/extension/third-party/*.txt` at the end of `pnpm build`, written to the root of `.output/chrome-mv3` (not under `pyright/`: the engine gate rejects any extra file there), pinned in `py-engine.lock.json` (`notices`), required by `check-built` in every build | implemented; build and check results NOT_VERIFIED until hosted CI is green |

The notices are generated at extension build time from committed texts, not by the overlay build. This keeps the engine and typeshed bytes, the overlay source hashes and the `pyright-overlay-build` workflow (which compares the engine against the lock) unchanged. The cost is that the committed texts are a snapshot of the pinned inputs: they are hash-pinned, and a Pyright, typeshed or dependency bump must refresh the texts and the lock together.

## 6. Not verifiable without the built bundle

The following needs a bundle built on hosted CI (heavy builds are not run locally):
1. The list of npm modules actually present in `codebaxEngine.js` (the static closure in 3.3 is an upper bound; the 51-package closure in 3.2 is a looser one).
2. Whether any `/*! ... */` or `@license` comment survives minification.
3. Whether any bundled module contributes code under a licence outside the closure above (for example inlined rspack or SWC runtime helpers).
4. The module list actually present in `typeshed-stdlib.js` against the 753 files scanned in section 4 (it should equal them; the generator reads the whole `stdlib` directory).

Planned cross-check (a later step, not part of this PR): from a hosted-CI engine build, extract the bundled module paths (for example from an rspack stats or module report written outside `bundle/` by the overlay build driver, which does not change the engine bytes), intersect them with the table in `thirdPartyNotices.ts`, and fail the build when a bundled package is missing from the notices. Until then every "Bundled" cell in 3.2 stays NOT_VERIFIED and 3.3 is a static derivation. Changing the overlay build or the workflow was out of scope here (the workflow is not edited by this PR).

## 7. Existing public artifact exposure (observation only)

Source: one `gh api repos/Lightning-Dust-Mite/codebax-in-browser/actions/artifacts?per_page=100` call on 2026-12-05 (first page of 751 total; the remainder is unlisted and NOT_VERIFIED). The repository is public.

| Artifact name | Live copies on the first page | Contains |
|---|---|---|
| `pyright-overlay-build` | 13 | `codebaxEngine.js` and `typeshed-stdlib.js` (both bundles) |
| `chrome-e2e-<sha>` | 32 | an extension zip with the TypeScript compiler bundle and no `pyright/*.js` |

All upload steps use `retention-days: 7`. The latest expiry on that page is 2026-12-12T06:53:02Z, so the listed artifacts all expire no later than 2026-12-12. No deletion is proposed; each new push that re-uploads restarts the clock. Whether artifacts are downloadable by any signed-in GitHub user was not tested here (NOT_VERIFIED).

## 8. Actions

| Action | Description | Status |
|---|---|---|
| A1 | Inventory of the pinned dependency tree | PARTIAL: closure, declared licences and the static bundled subset (section 3.3) recorded; cross-check against a hosted-CI module report OPEN (section 6) |
| A2 | Ship a generated third-party notices file with the engine | IMPLEMENTED in this PR (`THIRD-PARTY-NOTICES.txt`; generator `apps/extension/scripts/thirdPartyNotices.ts`); hosted build NOT_VERIFIED until CI is green |
| A3 | Add the TypeScript compiler 5.9.3 notices (Apache-2.0 `LICENSE.txt` and `ThirdPartyNoticeText.txt`) to the same file | IMPLEMENTED in this PR; the texts come from the 5.9.3 tarball whose integrity equals the repository `pnpm-lock.yaml`; shipped in every build |
| A4 | Read the pinned Pyright `LICENSE.txt` and scan the stdlib stubs | DONE (sections 2 and 4) |
| A5 | CI check that a build containing `pyright/*.js` also contains the notices file | IMPLEMENTED in this PR, stronger than asked: `check-built` requires the file in every build and checks its sha256 and size against `py-engine.lock.json`; engine-build-gate and `pnpm build` in hosted CI exercise it. The unlisted-bundled-package check (a module report) is OPEN |
| A6 | Decide the attribution location and surface | IMPLEMENTED (location): `THIRD-PARTY-NOTICES.txt` at the root of the extension package (`.output/chrome-mv3/`), the licence texts in `apps/extension/third-party/`, and `docs/DEPENDENCY-LICENSES.md`. A link from the options page or the store listing is DEFERRED (the options page is covered by `options-gate`, which this PR does not change) |
| A7 | Interim posture for the already-public artifacts | OPEN; owner decision; see section 7; no deletion is proposed or done |
| A8 | Update `docs/DEPENDENCY-LICENSES.md` | DONE (updated again in this PR) |

### Design as implemented (A2, A3, A5, A6)

1. The renderer reads the committed licence texts (`apps/extension/third-party/`), the Pyright pin of `py-engine.lock.json` and the typeshed commit pinned in `notices.typeshedCommit`, and writes `THIRD-PARTY-NOTICES.txt` with no timestamp, LF only, components sorted. The CodeBax overlay is stated as Apache-2.0 (repository `LICENSE`) with the unmodified Pyright tree.
2. The TypeScript `LICENSE.txt` and `ThirdPartyNoticeText.txt` are two more texts in the same file.
3. `py-engine.lock.json` carries `notices`: sha256 and size of the rendered file and the sha256 of every committed text. The engine and typeshed entries are untouched, so the overlay workflow's lock comparison is unaffected.
4. `pnpm build` runs the writer after `copyPyEngine.ts`; `check-built.ts` fails the build when the file is missing, not a regular file, or differs from the lock, or when a committed text differs from its pin.
5. Because the file is rendered in every build, an engine-less build also carries notices for components it does not contain; the file says so in its header.
6. Updating Pyright, typeshed, TypeScript or a bundled package needs the texts and the lock refreshed in the same change; the check fails otherwise.

## 9. Statement of limits

- Not legal clearance. This inventory records declared licences and file contents so that an owner or counsel can decide.
- No copyleft licence was found in the declared licences of the closure or in the typeshed stdlib stubs. That absence is not established for the real bundle until section 6 is done.
- The 40 packages outside the 11 in section 3.3 were assessed by declared registry metadata only; the licence text of each of the 11 was read.
- Facts marked NOT_VERIFIED remain so.
