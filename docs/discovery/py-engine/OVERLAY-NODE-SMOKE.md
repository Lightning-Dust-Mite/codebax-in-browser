# Overlay bundle Node smoke: first execution (CIB-29)

Date: 2026-12-03. Label: Implemented evidence from a Node process, on one machine (macOS, Darwin 24.6, node v24.20.0), three runs. This is the first time the
overlay bundle built in `BUILD-OVERLAY-1.1.415.md` was executed. It is NOT browser evidence: no Worker, no extension page, no content security policy, no
cancellation and no real browser memory model were involved. Every conclusion is Proposed. Nothing here changes ADR 0003 (still PROVISIONAL).

## Verdict labels

| Item | Label |
|---|---|
| Bundle integrity: sha256 of `codebaxEngine.js` and `typeshed-stdlib.js` equal the build manifest and `BUILD-OVERLAY-1.1.415.md` | PASS |
| Bundle loads in a plain `vm` context with the small shim below and defines `codebaxEngine.createCodebaxEngine` and `codebaxTypeshedStdlib` (754 keys) | PASS |
| Engine starts, analyzes the 7-file semantic_sdk Python fixture, no exception | PASS (3 of 3 runs) |
| Bundle needed `fetch`, `XMLHttpRequest`, `importScripts`, `Worker`, `WebSocket` or `require` | PASS: 0 uses in 3 runs (counting traps, all zero) |
| Any file access outside `/repo` and `/typeshed/stdlib` during analysis and definition queries | PASS: 0 attempts through the engine's file system; 0 host `fs`/`net` calls after load |
| Out-of-root reads return not-exists and writes throw, through the bundled engine | PASS (6 out-of-root paths, 7 write-type methods) |
| Definition parity with the fixture labels (definitions only) | PARTIAL: 29 correct, 1 wrong, 6 unanswered of 36 scored occurrences, see below |
| Find-usages (references) parity | NOT_RUN (the overlay exposes no references API; the harness did not build one) |
| Worker load, content security policy, 250 ms cancellation, browser memory and timing | NOT_VERIFIED (a Node smoke cannot show them) |
| Overlay fix | none made (see "Finding: non-snapshot entry in `analyze()`") |

## What was run, and how it was contained

The bundle is untrusted. `tools/pyright-browser/src/node-smoke.ts` is the parent. It checks both file hashes against the manifest, copies the two files
and a JSON snapshot of the fixture into a fresh temp directory outside the repository, and starts `src/node-smoke-child.ts` there with `cwd` set to that
directory, an absolute path to the child, and an environment of `PATH` and `LANG` only. The child is repository code; the bundle is loaded by it with
`vm.runInContext` into a context that has only the shim below. A `vm` context is not a security boundary, so containment rests on two layers around the
process, and the parent proves each one bites before the run (these probes ran in all three runs):

| Layer | What it enforced | Proof in the run |
|---|---|---|
| `sandbox-exec` with `tools/pyright-browser/sandbox-smoke.sb` (macOS) | all network denied; reads under the home directory denied except node's install dir, the tool source dir and the temp dir; writes denied except the temp dir | TCP connect to 127.0.0.1 failed `EPERM`; reading a home file failed `EPERM`; writing next to the tool dir failed `EPERM` |
| `node --permission` | reads limited to the temp dir and the child script; writes limited to the temp dir; no child processes, no workers | reading `/etc/hosts` failed `ERR_ACCESS_DENIED`; spawning a process failed `ERR_ACCESS_DENIED` |

Residuals: the profile uses `(allow default)` plus denials, so process execution and mach services are not blocked by the profile (the permission model
blocks child processes and workers); the profile is macOS only, and the parent reports `NOT ENFORCED` for the network layer where `sandbox-exec` is missing.

The shim, exactly: `console` (captured, not printed), `TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, `setTimeout`, `clearTimeout`, `queueMicrotask`,
`performance`, and `self` pointing at the context itself; plus `fetch`, `XMLHttpRequest`, `importScripts`, `Worker`, `WebSocket` and `require` defined as
counting functions that throw. No `process`, no `Buffer` (the bundle ships its own), no `location`, no `navigator`. The engine ran without any other
global, and none of the six traps fired. That is a finding in its own right: the overlay's claim of "no XHR, no fetch, no importScripts" held at runtime for
this workload (it says nothing about code paths this fixture never reaches, and nothing about the browser).

To observe access, the child counted calls on the engine's own file system object (the one the import resolver and checker use): 18 calls inside `/repo`,
29 inside `/typeshed/stdlib`, and 0 outside both roots (excluding the root `/` itself) during analysis and all definition queries. It also counted every call
to `node:fs` and `node:net` in the host process after the bundle was loaded: 0. The bundle has no route to those modules in this setup, so that count
confirms the shim more than it measures the bundle.

## Startup, time and memory

Three runs, same machine, machine under some memory pressure from other work (heavy-lane admission was granted for this run). Times are milliseconds measured
inside the child from just before the stdlib module is evaluated, and exclude node's own startup.

| Step | Time (3 runs) |
|---|---|
| Evaluate `typeshed-stdlib.js` (3.0 MB) | 31 to 35 ms |
| Evaluate `codebaxEngine.js` (3.2 MB), cumulative | 149 to 192 ms |
| `createCodebaxEngine`, cumulative | 161 to 207 ms |
| `analyze()` returns (7 snapshot files plus the stdlib files they import), cumulative | 677 to 863 ms |
| First definition result, cumulative ("time to first result") | 678 to 865 ms |
| All 46 definition queries done, cumulative | 682 to 869 ms |
| Whole child process wall time, including node startup and permission setup | 0.90 to 1.14 s |
| Peak resident set (`resourceUsage().maxRSS`) | 148 to 152 MB |

`analyze()` is one synchronous call of roughly 0.5 to 0.65 s for this tiny fixture, and the overlay documents it as not interruptible. Whether a 250 ms
cancel by terminating the worker is achievable in a browser is NOT_VERIFIED; this number only says the call does not return in under 250 ms even for 7 files.
The resolved result is deterministic: the `results.json` bytes were identical in all three runs.

## What the engine reported

The engine analyzed all 7 fixture files (`py/app.py` and six under `py/sdkpkg/`). Checker diagnostics: `py/sdkpkg/client.py` has two (`Import "httpx" could
not be resolved`, twice, the intended unresolved third-party import), and `py/sdkpkg/__init__.py` has two (`"make_widget"` and `"version"` are in `__all__` but
not present in the module; the fixture binds `make_widget` lazily and never defines `version`). Both are expected from the fixture design. Pyright found
34 source files in total, so the checker pulled 27 typeshed stub files through the virtual file system from the 754 provided; none failed to load.

## Definition parity (definitions only)

The overlay entry exports `createCodebaxEngine` with `analyze()` (diagnostic counts per file) and the `Program`; it exports no definition or references call,
because the language-service classes are not part of the bundle. For this smoke the harness therefore walks the parse tree of each file through the exposed
`Program`, takes the `Name` node containing each queried position, asks the evaluator for its declarations, resolves an alias declaration through to the final
one, and keeps the targets that lie under `/repo`. This uses Pyright internals directly and two numeric constants of release 1.1.415 (`Name` node type 38,
`Alias` declaration type 8). It is a harness adapter, not the product adapter, and its behaviour on other releases is unknown.

The queries are the labelled occurrences in `tests/fixtures/semantic_sdk/labels.json` (definition site, references and alias references of the 10 labelled
symbols: 46 distinct positions). The harness writes `results.json` in `score.py` format and runs the existing `tools/scorer/score.py` over it. Result for the
36 scored usage occurrences: 29 correct, 1 wrong, 6 unanswered; precision over answered occurrences 29 of 30 (0.967), coverage 30 of 36 (0.833); 9 of 10
declaration sites echoed correctly. The 46 queries gave 39 positions with at least one target in the snapshot and 0 targets outside it.

The unanswered and wrong cases, all explained:

- Five unanswered occurrences are the five `__all__` string entries in `py/sdkpkg/__init__.py`. The labels expect them to resolve. The harness only handles
  `Name` nodes, and a string literal is not one, so these are a limitation of this adapter, not a statement about what Pyright can do. NOT_VERIFIED for the engine.
- One unanswered occurrence is `Response` in `py/sdkpkg/client.py` from the uninstalled `httpx`: the labels expect abstention, so this one is correct behaviour.
- The one wrong occurrence is the alias token `Limit` at `py/app.py:9` (`from sdkpkg.errors import RateLimitError as Limit`). Pyright returns two declarations for the
  name: the class `RateLimitError` and the later fallback `Limit = Exception` at line 11. The scorer counts a candidate list as correct only if every candidate is
  accepted, so it is scored wrong. The labels (site s58, s59) treat `Limit` as bound twice. A product adapter would need a rule for multi-declaration names;
  this is a real behaviour of the engine plus this adapter, not a scoring bug.

With n = 36 on a hand-labelled development fixture, these figures are smoke-level evidence. They are not a held-out accuracy claim, and they use a harness adapter,
so they say nothing final about the product's accuracy or coverage.

## Negative tests through the bundled engine

Through the engine's own file system object (not the unit-tested class in isolation), using `Uri` objects built by the bundle's own `resolvePaths`:
`/etc/passwd`, `/repo/../etc/passwd`, `/typeshed/stdlib/../../etc/passwd`, `/typeshed/third-party`, `/tmp` and `/home/user/.ssh/id_rsa` all report
`existsSync` false, `readFileSync` and `statSync` throw "doesn't exist", and `readdirSync` returns an empty list; the `..` variants normalise to `/etc/passwd` and are
refused the same way. As positive controls, `/repo/py/app.py` and `/typeshed/stdlib/builtins.pyi` exist. `writeFileSync` (inside `/repo` and outside), `mkdirSync`,
`unlinkSync`, `rmdirSync`, `copyFileSync` and `chdir` all throw "the snapshot file system is read-only". Not tested here: symlinks and non-`file` URI schemes through
the engine (the class is unit-tested for non-`file` schemes), and engine behaviour when the snapshot itself contains hostile paths.

## Finding: non-snapshot entry in `analyze()`

`analyze()` returned 8 entries for a 7-file snapshot. The extra entry is `hed/stdlib/string/templatelib.pyi` with zero diagnostics: a typeshed file under
`/typeshed/stdlib/` whose path was cut by `slice(prefix.length)` (a `/repo/` prefix of 6 characters) as if it were a snapshot file. It is a small defect in
`tools/pyright-browser/overlay/codebaxEngine.ts` (the result should be filtered to files under `/repo/`). It is harmless for this smoke (zero diagnostics, and a
consumer that only looks up snapshot keys ignores it), but a consumer that treats every returned path as a snapshot key would be misled. No fix is made in this
PR: the bundle would have to be rebuilt to verify it (a new hash and new build record), which is a separate change. The harness reports the entry under
`entriesNotInSnapshot`.

## Reproducing

From a worktree of this repository, with the overlay build output of `BUILD-OVERLAY-1.1.415.md` present (the build output is not committed):

```
node tools/pyright-browser/src/node-smoke.ts \
  --bundle <BUILD_OUT>/bundle/dist/codebax --manifest <BUILD_OUT>/manifest.json \
  --fixture tests/fixtures/semantic_sdk --out <NEW_EMPTY_DIR_OUTSIDE_THE_REPO> --score tools/scorer/score.py
```

It writes `summary.json` (everything above) and `results.json` (scorer format) to the output directory, removes its temp directory, and exits non-zero when the
child fails or the hashes differ. `<HOME>` stands for the user's home directory throughout; no absolute home path is recorded in this repository.

## What this does not show

The engine's behaviour inside a browser Worker, under the extension's content security policy, with real cancellation, and at real repository size; memory
growth beyond a 7-file fixture (the 148 to 152 MB peak includes node itself, and the stdlib text is about 3 MB in memory); results on any file the fixture
does not contain; find-usages; and any machine other than the one used.
