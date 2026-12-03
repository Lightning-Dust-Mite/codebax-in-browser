# Pinned Pyright browser build, tag 1.1.415 (CIB-22 slice 1)

Date: 2026-12-03. Label: Proposed (scripts and tests Implemented; the build itself NOT_RUN). Decision context:
`adr/0003-addendum-engine-selection.md` (Pyright primary, tag `1.1.415`, commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`, built
from source with `build:browser`; ty_wasm fallback only on measurement) and `EVALUATION.md` section 8, items (1) and (2).

## What ships in this slice

| Item | Path | Status |
|---|---|---|
| Scripted build (clone, verify sha, `npm ci --ignore-scripts`, `build:browser`, manifest) | `tools/pyright-browser/src/build.ts`, `manifest.ts` | Implemented, build NOT_RUN |
| Static CSP and network inspector (all emitted `.js/.mjs/.cjs`) | `tools/pyright-browser/src/inspect.ts`, `inspect-cli.ts` | Implemented |
| Tests (synthetic positive and negative fixtures; sha refusal; manifest) | `tools/pyright-browser/test/*.test.ts` | PASS (37 tests) |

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

## How to run (after admission allows)

```sh
cd tools/pyright-browser
node src/build.ts --run --audit          # output in tools/pyright-browser/out/ (gitignored): bundle/, manifest.json, npm-audit.json
node src/inspect-cli.ts out/bundle --json out/inspect.json   # exit 1 on any blocking finding; add --strict for needs-replacement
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

The inspector is a textual scan. It over-approximates (a match inside a string or comment is still reported), so a false positive is possible
and a missed call site is not expected, but it cannot see dynamically composed names (`self["fe"+"tch"]`). Non-JS emitted files (wasm, maps,
html) are listed as unscanned, not silently skipped.

| Classification | Meaning | Rules |
|---|---|---|
| blocking | fails the CSP `script-src 'self' 'wasm-unsafe-eval'` or loads remote code | `eval(`, `new Function(`/`Function("...")` (except the constant `return this` probe), string-argument `setTimeout/setInterval`, `importScripts` or `import()` of a remote URL, `document.write`, inline `on*` handler attributes |
| needs-replacement | gives the worker a network or sync-IO capability or runtime code loading that our adapter must replace | `fetch`, `XMLHttpRequest`, synchronous `.open(m, url, false/!1)`, `WebSocket`, `EventSource`, `sendBeacon`, `importScripts` with a non-literal target, `import()` with a non-literal specifier |
| benign | cannot execute a hazard, with the justification recorded in the finding | `typeof X` feature detection, same-origin relative `import("./x.js")`, constant `Function("return this")` probe (benign only if the caller falls back; confirm in the runtime negative test) |

Each finding carries file, character offset, line, rule, category, classification, justification, matched text and about 60 characters of context.
The synchronous `XMLHttpRequest` filesystem and cancellation code that `EVALUATION.md` section 3 says must be replaced is expected to surface as
`XMLHttpRequest` plus `sync-xhr-open` needs-replacement findings; that expectation is NOT_VERIFIED until the real bundle is scanned.

## Validation of this slice

| Check | Result |
|---|---|
| `vitest run` in `tools/pyright-browser` | PASS, 37 tests |
| `tsc --noEmit` in `tools/pyright-browser` | PASS |
| `biome check --error-on-warnings .` | PASS (exit 0) |
| Build, audit, bundle sizes, inspector on real bundle | NOT_RUN (admission refused, text above) |
