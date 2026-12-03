# Overlay build of Pyright 1.1.415: first real run (CIB-22)

Date: 2026-12-03. Label: Implemented evidence for TWO builds on one machine; every conclusion below is Proposed. This records the first real run of
`tools/pyright-browser/src/build.ts --overlay`, which applies the CodeBax overlay (own engine entry, read-only snapshot file system, own rspack config
and tsconfig) to the pinned checkout instead of running upstream `build:browser`. It follows `BUILD-1.1.415.md` (run 1 of the upstream build) and the
ADR 0003 addendum. Nothing was vendored into the extension and no build output is committed (`out/` is gitignored).

## Verdict labels

| Item | Label |
|---|---|
| Overlay compiles against Pyright 1.1.415 internals (ts-loader inside rspack, no error) | PASS (exit 0, two builds) |
| Build exit status, both builds | PASS (0) |
| Byte-identical second build (both emitted files, manifest file list, overlay hashes, lockfile hash) | PASS for ONE comparison pair on one machine, same node, same pnpm; not a claim about other hosts |
| Engine bundle has no `importScripts`, `XMLHttpRequest`, `fetch(`, `WebSocket`, `EventSource`, `sendBeacon`, `eval(`, `new Function`, `import(`, `WebAssembly`, `blob:` | No direct occurrence found by minified-bundle substring count (0 hits each in `codebaxEngine.js`); computed or aliased access is not covered, a runtime negative test is still required |
| Engine bundle has no `SharedArrayBuffer` or `Atomics` | FAIL as a literal grep (6 and 2 hits), reachability NOT_VERIFIED (see below) |
| Inspector CLI over the emitted bundle | exit 1 (7 blocking, 108 needs-replacement, 217 needs-review, 1 benign); all 7 blocking and the large majority of the others are Python stub text in the stdlib module (an inspector false-positive class); the engine file's findings are the three listed below |
| Runtime behaviour of the bundle (loads in a worker, analyses a snapshot) | NOT_RUN |
| Third-party licence review of the bundled dependencies | NOT_RUN |
| `pnpm audit` | RUN, see below; result is an input to review, not a PASS |

## Admission and reservation

`scripts/memory-admission.py check --weight heavy` printed ADMIT immediately before each build; one heavy lane was used and the gate was never overridden. The
reservation protocol is owned by `scripts/disk-admission.py run`, whose declared workload classes are Rust-oriented: `build-cold-isolated` (60 GiB disk, 16 GiB memory) was
refused as over capacity (115.6 GiB free against the 100 GiB floor), so both builds were reserved under `build-crate` (10 GiB disk, 6 GiB memory). That is a judgement call, not a measured
fit: the largest single process of a build had about 0.9 GiB resident (table below; process-tree total not measured), and scratch disk use of roughly 1.4 GB is approximate and was not measured in these builds.

## Command line, environment and cost

The invocation follows run 1: the sandbox profile `tools/pyright-browser/sandbox.sb` (deny reads under the home directory except node's install directory, the
tool directory, scratch and `out/`; deny writes except scratch and `out/`; network not host-restricted), node v24.20.0 by explicit path, pnpm 11.21.0 through
corepack from the tag's `packageManager`, scratch a new directory under the OS temporary directory, stdin closed.

```sh
/usr/bin/time -l sandbox-exec -D HOME_DIR=<HOME> -D NODE_PREFIX=<HOME>/.local/share/mise/installs/node/24.20.0 \
  -D TOOL_DIR=<repo>/tools/pyright-browser -D SCRATCH=<TMPDIR>/pb-runN -D OUT=<repo>/tools/pyright-browser/out -f sandbox.sb \
  <node 24.20.0> src/build.ts --run --audit --overlay --scratch <TMPDIR>/pb-runN --out <repo>/tools/pyright-browser/out/runN </dev/null
node src/inspect-cli.ts out/run1/bundle --json out/run1/inspect.json
```

| Item | Build 1 | Build 2 |
|---|---|---|
| Exit status | 0 | 0 |
| Wall time, whole script (clone, install, audit, build, manifest) | 120.94 s | 127.21 s |
| Of which the rspack build (`buildMs`) | 37.5 s | 29.1 s |
| Peak RSS, largest process in the tree (`/usr/bin/time -l`) | 1,001,336,832 B (955 MiB) | 867,782,656 B (828 MiB) |
| Inspector (build 1 bundle only) | 0.35 s, 87,076,864 B peak RSS, exit 1 | NOT_RUN |

Tag commit check passed in both builds (`git rev-parse HEAD` equals `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`). The overlay was applied only after that check.
Install was `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`; the build command was `pnpm exec rspack build -c rspack.codebax.config.js`. The
inherited residual trust gap from run 1 still applies: the pnpm binary fetched by corepack is not hash-verified because the tag's `packageManager` has no integrity suffix.

## Manifest

Two emitted files (the overlay build writes only `dist/codebax/`; upstream `index.html`, `client.js`, `folderIndex.json` and the 753 stub files are no longer shipped as separate files).

| File | Raw B | gz B | sha256 |
|---|---:|---:|---|
| `dist/codebax/codebaxEngine.js` (worker/engine entry) | 3,244,641 | 741,874 | `fc947cc9156ed3fb93f279a08593c816e23b46d1ee8daa93422be0e69fdcd539` |
| `dist/codebax/typeshed-stdlib.js` | 3,016,626 | 475,838 | `f69ae770715e5156d943410a01cb50eca1c607456343adfd12c67f03d8e9b0f8` |
| Total | 6,261,267 | 1,217,712 | |

Compared with run 1 of the upstream build (worker 3.57 MB raw, 0.83 MB gz, plus stubs 0.65 MB gz, 1.55 MB gz in all), the overlay bundle is 1.22 MB gz in total, about 21
percent smaller. This compares one concatenated pair of files against the sum of 760 separately gzipped files that include the upstream playground `index.html`, `client.js` and `folderIndex.json`; the stub gz difference is mostly packaging, not content. It is not a benchmark.

`typeshed-stdlib.js` assigns `self.codebaxTypeshedStdlib`, an object of 754 keys: 753 `.pyi` stubs plus `VERSIONS` (present, 6,490 characters). It was loaded in node
and counted; the `.pyi` count matches the 753 files of run 1. gz is the sum of per-file gzip level 9.

Overlay sources recorded in the manifest (sha256): `codebaxEngine.ts` `ad11216f567cccc1dc4224182da8f7ff75c0324193ff02740affb47cfb92d182`, `rspack.codebax.config.js`
`f86c0b1014fc959c31df59ddb025e42481a8e33682aaf5b6ace37d51431de7cb`, `snapshotFileSystem.ts` `ab61d841ea93dd6fe3d47fd571a41723fd123af26dc9488ba5a5f70672d518a9`,
`tsconfig.codebax.json` `9eb21d07f1e55aa1826ed0f2cc41a37cfad71e374d9e7750349da623ea193cd5`. Lockfile `pnpm-lock.yaml` sha256
`eb1f737efe0d00c5e86c8e342585f4972898a7644968ded68989b62a0d00a81b` (same as run 1 of the upstream build).

## Did it compile

Yes. `ts-loader` runs with `onlyCompileBundledFiles: true` inside rspack, and a TypeScript error makes the build exit non-zero; both builds exited 0, so no overlay file
failed to type-check against the 1.1.415 internals (`Program`, `ImportResolver`, `CacheManager`, `createServiceProvider`, `PyrightFileSystem`, `NoAccessHost`).
The build script captures the build's output and prints it only on failure, so no warning text was retained: warnings, if any, are NOT_VERIFIED. No overlay fix was needed,
so this PR contains no source change.

## Reproducibility

The two builds produced identical sha256 for both emitted files. The manifest file lists, overlay hashes, totals, lockfile hash and tool versions are also equal; only
`builtAt` and `buildMs` differ. This is a single pair on one machine with the same node, pnpm and registry state; it does not show reproducibility across machines or time.

## Static scan of the engine bundle

Method: the repository inspector over both files, and a direct substring count with 70-character contexts over both files. The scan is static and says nothing about
what the engine does at run time.

Engine bundle `codebaxEngine.js` (hit counts):

| Pattern | Hits | Context |
|---|---:|---|
| `importScripts` | 0 | No occurrence found. The rspack webworker runtime did not emit a chunk loader; the bundle is one chunk (`chunkLoading`, `__webpack_require__.l` and `import.meta` are also 0). |
| `XMLHttpRequest`, `fetch(`, `WebSocket`, `EventSource`, `sendBeacon` | 0 each | No occurrence found. |
| `eval(`, `new Function`, `import(`, `WebAssembly`, `blob:` | 0 each | No occurrence found. |
| `SharedArrayBuffer` | 6 | Three are the `buffer` polyfill's `typeof SharedArrayBuffer` feature test (`"u">typeof SharedArrayBuffer&&(...)`), one is `new SharedArrayBuffer(8*(this._maxWorkers+1))` inside `CacheManager._getSharedUsageBuffer`, guarded by `this._maxWorkers>0` and `try{...}catch{return}`, one is `new SharedArrayBuffer(4)` in `SharedArraySenderStrategy.enableCancellation`, and one is the text of an error message in the receiver strategy. |
| `Atomics` | 2 | `Atomics.store` in `SharedArraySenderStrategy.sendCancellation` and `Atomics.load` in the `SharedArrayReceiverStrategy` cancellation token. These are the vscode-jsonrpc shared-array cancellation classes. |
| `Function(` (inspector, benign) | 1 | The constant global probe `return globalThis; try{return this||Function("return this")()}`; under a no-eval CSP it throws and the code falls back, per the inspector's own note. |
| `timer-variable` (inspector, needs-replacement) | 2 | The `process/browser` shim's `setTimeout(e,0)` (a function argument, not a string), pulled in through `ProvidePlugin`. |

Reading: no direct occurrence of the XHR, blob-cancel, network or `importScripts` strings was found by substring count, and the chunk-loader risk named in the overlay review did not show up that way. The counts are minified-bundle substring counts and cannot see computed or aliased access (`self["fetch"]`, `globalThis[x]`, string concatenation, `fetch.call`, unusual spacing); the `Function("return this")` hit shows dynamic global access exists in the bundle. A runtime negative test is still required. The
`SharedArrayBuffer` and `Atomics` strings are NOT gone: the shared-array cancellation classes and the cache manager's usage buffer are bundled. Whether any of them is
reached from `createCodebaxEngine` and `analyze()` is NOT_VERIFIED (the entry passes `CancellationToken.None` and does not create a sender or receiver strategy, and
`new CacheManager()` is constructed with no workers, so the static reading is that they are dead or guarded, but that is a code reading, not a run). The cache manager's use is wrapped in try and catch; the sender strategy's is not.

Typeshed file `typeshed-stdlib.js`: the same grep reports `eval(` 9 (Python stub text such as `def eval(...)`, `literal_eval`, `runeval`), `fetch(` 2 (`imaplib` and
`urllib.robotparser` method stubs), `EventSource` 2 (`DeregisterEventSource`, `RegisterEventSource` in `_winapi`), `import(` 3 (`def probably_a_local_import(`, `def transform_import(`,
`def importfile(`); all others are 0. The inspector's 7 blocking findings (5 `eval` and 2 `Function`, all in `typeshed-stdlib.js`) and the 108 needs-replacement and 217 needs-review findings
(`dynamic-import`, `unicode-escape`, `fetch`, `alias`) are almost all inside this file (the engine file's findings are the three listed in the table above) and are Python source embedded in a JSON-like string literal, not executable JavaScript. The inspector does not
distinguish string literals from code, so it exits 1 on this file. This is an inspector limitation to fix before the inspector is used as a gate on the overlay output (not done here); until then, a gate has to scan
`codebaxEngine.js` only or treat `typeshed-stdlib.js` as data.

## pnpm audit

Run once inside build 1 (`pnpm audit --json`, stored in `out/run1/npm-audit.json`, not committed). It reports 102 advisories across 1,168 dependencies of the upstream monorepo (2 critical, 51 high, 41 moderate, 8 low by the
tool's metadata). 97 of 102 advisory entries concern only paths marked dev; the 5 not marked dev (`brace-expansion` 3 and `minimatch` 2, moderate or high
denial of service) have dependency paths through the monorepo's lint and test tooling in the audit output; that none of them is bundled into `codebaxEngine.js` is NOT_VERIFIED
(no bundle-level dependency list was produced). The audit trusts the registry's advisory database as of the run and was not repeated.

## Proposed recommendation

Proposed, on static evidence only: take the overlay bundle as the engine candidate and move to the next measurement, a runtime load of `codebaxEngine.js` plus
`typeshed-stdlib.js` in a worker under the extension CSP with a small snapshot (NOT_RUN here). On the evidence above, the overlay compiles, builds in about two minutes on
one lane, produced two byte-identical builds on one host, and drops the upstream network, `importScripts` and blob-cancel code. The caveats are: the shared-array cancellation and cache-usage code is present and its
reachability is a reading, not a test; the inspector needs to treat `typeshed-stdlib.js` as data before it can gate the overlay output; the pnpm binary is not hash-verified; the licences of bundled
dependencies are NOT_RUN (not reviewed); and everything here is two builds on one host.

## Not done

Runtime smoke of the bundle, third-party licence review, a cross-host rebuild, an inspector fix for stub text, a pnpm integrity pin, and recording of rspack warnings.

## Addendum (CIB-75): definitions, references and path classification, CI-built

Date: 2026-12-03. Label: Implemented evidence from the hosted `pyright-overlay-build` workflow (ubuntu-24.04, node 24.20.0, runs 47120996549 on head `bcee348e` and 47121986371 on head `80bac186`; both produced the same engine hash, `paths.ts` hash and manifest, and their artifacts were re-downloaded and re-hashed as data), NOT from the local Mac build, which stayed NOT_RUN for this change (the heavy lane was refused for 20 minutes). The overlay now has five sources (`paths.ts` added) and `codebaxEngine.ts` exports `definitions`, `references` and `occurrences`.

| Item | Result |
|---|---|
| Overlay compiles against Pyright 1.1.415 (ts-loader inside rspack) | PASS: the hosted build job passed |
| Two builds in one job, per-file sha256 | identical (both files, manifest overlay hashes) on the same runner image; cross-host stays NOT_VERIFIED |
| `codebaxEngine.js` | 3,278,197 B, sha256 `d5e0bda254e3a530fd2b6f0be40a6e72279bb747d08b1cbc9d3aab880a36c318` (was `fc947cc9...`, 3,244,641 B) |
| `typeshed-stdlib.js` | 3,016,626 B, sha256 `f69ae770715e5156d943410a01cb50eca1c607456343adfd12c67f03d8e9b0f8` (unchanged) |
| Overlay sources | `codebaxEngine.ts` `716709669c7ff1a80859a656aeb3f639245237cb75d350bf343733932043bd37`, `paths.ts` `3a8e89b0348db58d48d9f3c54f202542a9676a372f604b7bacef6dc484f72721`, `rspack.codebax.config.js` and `snapshotFileSystem.ts` and `tsconfig.codebax.json` unchanged |
| Inspector with `--manifest` (stdlib module as data) | 0 blocking, 2 needs-replacement (`timer-variable`), 5 needs-review (`unicode-escape`), 1 benign (`Function("return this")`); all in `codebaxEngine.js` |
| Forbidden-pattern scan, 11 patterns, engine bundle | 0 hits each (`importScripts`, `XMLHttpRequest`, `fetch(`, `WebSocket`, `EventSource`, `sendBeacon`, `eval(`, `new Function`, `import(`, `WebAssembly`, `blob:`) |
| `SharedArrayBuffer`, `Atomics` in the engine bundle | 6 and 2, the same as before the language-service providers were added |
| Node smoke against this bundle | PASS in hosted CI under the Linux hosted-CI containment, same hashes (see `OVERLAY-HOSTED-SMOKE.md`, run 47131192522); macOS sandbox-exec run NOT_RUN |

The engine bundle grew by 33,556 bytes raw for `DefinitionProvider`, `ReferencesProvider` and the path module. No local Mac build was compared, so whether it is byte-identical to the CI build is NOT_VERIFIED.

Test status of the new API, stated narrowly: the engine's navigation calls have NO behavioural test in this repository. What exists is the pure `paths.ts` module (unit and mutation tests) and source-text checks on `codebaxEngine.ts` (the calls are present, no numeric enums, `CancellationToken.None` at exactly seven sites). Behaviour through Pyright is covered by 36 cases that run only inside the contained smoke child (`OVERLAY-HOSTED-SMOKE.md`), not by this repository's unit tests.

Recorded risks for the product adapter and the scorer, now resolved (decisions and evidence in `OVERLAY-HOSTED-SMOKE.md`): `includeDeclaration = false` is neutral to the scorer, and `null` (could not search) against `[]` (searched, none) differ only in `ref_missing_symbols`.

## Addendum (CIB-75): `output.environment.globalThis` does not remove the `Function("return this")` probe

Date: 2026-12-03. Label: Implemented evidence from hosted run 47143706787 (workflow `pyright-overlay-build`, PR #133, head `40bf8f6`, the config change, which is NOT the current head of PR #133 (that commit was later reverted by `61c8e37`); ubuntu-24.04, node 24.20.0), artifacts downloaded as data into a fresh directory and hashed, never executed locally. Local rebuild NOT_RUN (heavy lane refused).

| Item | Result |
|---|---|
| Change tried | `output: { environment: { globalThis: true } }` in `overlay/rspack.codebax.config.js` (manifest hash of that source `aca2a4b042f1...`, so the setting was applied) |
| Engine bundle | byte-identical to before: `codebaxEngine.js` 3,278,197 B, sha256 `d5e0bda254e3a530fd2b6f0be40a6e72279bb747d08b1cbc9d3aab880a36c318`; `typeshed-stdlib.js` `f69ae770715e5156d943410a01cb50eca1c607456343adfd12c67f03d8e9b0f8`; build a and build b identical. PASS |
| Inspector, before and after | 0 blocking, 2 needs-replacement, 5 needs-review, 1 benign (`Function(` at offset 3071263, the rspack runtime helper `a.g=(()=>{if("object"==typeof globalThis)return globalThis;try{return this||Function("return this")()}catch(e){...}})()`). Unchanged. The goal (finding disappears) is NOT met |
| Forbidden-pattern scan | 0 hits for all 11 patterns, as before; no new network-name finding |
| Hosted smoke | PASS: 36/36 behaviour, ten containment probes as expected, definitions 29 correct / 1 wrong / 6 unanswered, references tp 28 / fp 0 / fn 1, pinned sha256 match true |
| Cause | The pinned `@rspack/core` 2.2.2 emits `GlobalRuntimeModule` from a fixed template. Its `global.ejs` at tag v2.2.2 has no `supports("globalThis")` branch; the branch exists only on the rspack main branch. The setting is therefore inert here, and it was reverted so that no comment claims an effect |

Measured on the unchanged bundle (run 47144766188, `workflow_dispatch` on head `b4500806`, smoke artifact read as data): 36 of 36 behaviour cases, pinned sha256 match true, percent round trip `100%.py:1:6` and `a%2e%2e.py:1:4` (each name comes back as the same literal key). Results are unchanged by measurement, not by argument.

Not run or not verified: macOS sandbox run NOT_RUN; SharedArrayBuffer/Atomics reachability NOT_VERIFIED.

Verdicts: config change FAIL (finding not removed). Cause: INFERRED from the rspack GitHub source at tag v2.2.2 versus main; the installed `@rspack/core` 2.2.2 in the pinned checkout was NOT inspected, so the cause is NOT_VERIFIED there (the byte-identical output is the direct evidence).

Decision (coordinator, Level 1): option 1. The finding is recorded as an identity-bound, source-argued reviewed finding for exactly this rspack runtime helper in the engine lock's `reviewedFindings` (separate PR, separate author); this PR is the evidence record only. Justification: the helper is guarded by `typeof globalThis==="object"`, so the `Function("return this")` call is never reached on any MV3 target; if it were reached, the resulting EvalError is caught by the surrounding `try`. No rspack bump (it would change the pinned toolchain) and no bundle patching.

Options considered (for the record): (1) a source-argued, sha-bound exemption in the inspector for exactly this runtime helper (the bundle is a Worker whose CSP forbids `unsafe-eval`; the probe is guarded by `typeof globalThis==="object"`, which is true in every browser and Node version we target, so the `Function` call is not reached, and an `EvalError` would be caught by the surrounding `try`); re-evaluate when rspack is bumped; (2) bump `@rspack/core` in the pinned Pyright checkout, which changes the pinned toolchain and needs its own decision; (3) patching the emitted bundle or upstream sources, which is not done. Runtime reachability of the probe remains NOT_VERIFIED in a real browser under CSP.
