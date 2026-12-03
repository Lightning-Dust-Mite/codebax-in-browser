# Pinned Pyright browser build, tag 1.1.415 (CIB-22 slice 1)

Date: 2026-12-03. Label: Proposed (scripts and tests Implemented; the build itself NOT_RUN). Decision context:
`adr/0003-addendum-engine-selection.md` (Pyright primary, tag `1.1.415`, commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`, built
from source with `build:browser`; ty_wasm fallback only on measurement) and `EVALUATION.md` section 8, items (1) and (2).

## What ships in this slice

| Item | Path | Status |
|---|---|---|
| Scripted build (clone, verify sha, `npm ci --ignore-scripts`, `build:browser`, manifest) | `tools/pyright-browser/src/build.ts`, `manifest.ts` | Implemented, build NOT_RUN |
| Static CSP and network inspector (all emitted `.js/.mjs/.cjs`) | `tools/pyright-browser/src/inspect.ts`, `inspect-cli.ts` | Implemented |
| Tests (synthetic positive and negative fixtures; sha refusal; manifest) | `tools/pyright-browser/test/*.test.ts` | PASS (87 tests) |

Nothing is vendored into `apps/extension` and nothing is added to the extension runtime bundle. No CI step runs the build; CI only
runs the unit tests through `pnpm test`. The only new dependency is `@types/node` 24.10.1 (MIT), the version already pinned by the other tool packages.

## Build status: NOT_RUN

The heavy-work admission gate refused, so no clone, install or build was run:

```
$ python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy
REFUSE heavy | pressure=1 swapIO=5.4MiB/s compressor=4% load/core=0.4
  reason: hysteresis: recovering (0/3 good checks >= 30s apart)
exit=77
```

Consequently NOT_RUN: bundle sizes (raw/gz), emitted file list and sha256, `npm audit`/OSV for the 1.1.415 lockfile, the inspector report
on the real bundle, and byte-identical rebuild. Licence of the tag's `LICENSE.txt` remains NOT_VERIFIED (the script does not check it yet).

## Sandboxing the first real build

`npm run build:browser` and the install of ~hundreds of npm packages are third-party code with network and filesystem access. Run the first
real build inside a sandbox: a container or `sandbox-exec` with no mount of the home directory, writable only to the scratch and `out/`
directories, and network limited to github.com and the npm registry. `build.ts` itself only limits blast radius (`--ignore-scripts`, minimal
environment, `HOME` in scratch, `--out` must resolve under `tools/pyright-browser/out`, `--scratch` must be a new directory under the OS
temp dir or `out/`, option values may not start with `--`); it is not a sandbox.

## How to run (after admission allows)

```sh
cd tools/pyright-browser
node src/build.ts --run --audit          # output in tools/pyright-browser/out/ (gitignored): bundle/, manifest.json, npm-audit.json
node src/inspect-cli.ts out/bundle --json out/inspect.json --allow-unscanned .map   # exit 1 on any blocking finding; add --strict for needs-replacement
```

Bounds and safety of `build.ts`: refuses without `--run`; shallow clone of the tag then `git rev-parse HEAD` must equal the pinned sha or the
script aborts; aborts if `packages/pyright` has no `build:browser` script or the repo has no `package-lock.json`; timeouts clone 5 min, install
15 min, build 15 min, audit 5 min; stdin closed (non-interactive), `GIT_TERMINAL_PROMPT=0`, minimal environment, `HOME` in the scratch dir.
Install uses `--ignore-scripts`, so no dependency lifecycle script runs; the only code executed from the checkout is its own `build:browser`
(the build). No analysed-repo or fixture code is ever run. Emitted files are detected as new or changed files under `packages/pyright`
(the exact output directory of `build:browser` is NOT_VERIFIED until the first run; adjust if the build writes elsewhere).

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
`XMLHttpRequest` plus `sync-xhr-open` needs-replacement findings; that expectation is NOT_VERIFIED until the real bundle is scanned.

## Validation of this slice

| Check | Result |
|---|---|
| `vitest run` in `tools/pyright-browser` | PASS, 87 tests |
| `tsc --noEmit` in `tools/pyright-browser` | PASS |
| `biome check --error-on-warnings .` | PASS (exit 0) |
| Build, audit, bundle sizes, inspector on real bundle | NOT_RUN (admission refused, text above) |
