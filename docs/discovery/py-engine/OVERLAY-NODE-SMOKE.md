# Overlay bundle Node smoke: first execution (CIB-29)

Date: 2026-12-03. Label: Implemented evidence from a Node process, on one machine (macOS, Darwin 24.6, node v24.20.0): three runs of the first harness revision and one run of the #117 revision (PR #118 does not change sandbox-mode behaviour and no bundle was run for it). This is the first time the
overlay bundle built in `BUILD-OVERLAY-1.1.415.md` was executed. It is NOT browser evidence: no Worker, no extension page, no content security policy, no
cancellation and no real browser memory model were involved. Every conclusion is Proposed. Nothing here changes ADR 0003 (still PROVISIONAL).

## Verdict labels

| Item | Label |
|---|---|
| Bundle integrity: sha256 of the bytes written to the temp dir equal the build manifest and a value pinned in the script | PASS (automatic). That the pinned values equal the table in `BUILD-OVERLAY-1.1.415.md` was compared by hand when the script was written |
| Bundle loads in a plain `vm` context with the small shim below and defines `codebaxEngine.createCodebaxEngine` and `codebaxTypeshedStdlib` (754 keys) | PASS |
| Engine starts, analyzes the 7-file semantic_sdk Python fixture, no exception | PASS (3 of 3 runs) |
| Bundle called `fetch`, `XMLHttpRequest`, `importScripts`, `Worker`, `WebSocket` or `require` in this workload | PASS as an observation only: the counting traps stayed at 0 in all runs (reset after the probes). It shows the bundle did not call those names here, not that it cannot |
| File access outside `/repo` and `/typeshed/stdlib` through the engine's own file system during analysis and queries | PASS as an observation: 0 attempts. Real containment is the OS sandbox and `--permission` (next section), not this counter |
| Containment probes (TCP, unix-domain connect, home read, out-of-temp write, `--permission` read and spawn) all denied before the bundle was spawned | PASS (current revision, 1 run; the first revision recorded the same outcomes but did not abort on failure) |
| Guest objects and errors cannot reach the host realm through `constructor.constructor` (shim objects, engine objects, and errors caught at stack exhaustion) | PASS in the current revision for the enumerated probes and sweep only (not a general claim). The first revision FAILED the object probe; the second had an unprobed route through host functions; the third had an unprobed route through dynamic `import()`; see the history below |
| Out-of-root reads return not-exists and writes throw, through the bundled engine | PASS (6 out-of-root paths, 7 write-type methods) |
| Definition parity with the fixture labels (definitions only) | PARTIAL: 29 correct, 1 wrong, 6 unanswered of 36 scored occurrences, see below |
| Find-usages (references) parity | NOT_RUN (the overlay exposes no references API; the harness did not build one) |
| Worker load, content security policy, 250 ms cancellation, browser memory and timing | NOT_VERIFIED (a Node smoke cannot show them) |
| Overlay fix | none made (see "Finding: non-snapshot entry in `analyze()`") |

## What was run, and how it was contained

The bundle is untrusted. `tools/pyright-browser/src/node-smoke.ts` is the parent. It reads each bundle file once, hashes those bytes and compares the hash with
both the build manifest and a pinned value in the script, then writes the same bytes into a fresh temp directory outside the repository (closing the gap
between check and use). It builds a JSON snapshot of the fixture there and starts `src/node-smoke-child.ts` with `cwd` set to that directory, an absolute path
to the child, and an environment of `PATH` and `LANG` only. The temp directories are removed in a `finally`, including when the run fails or `--out` is rejected.

Two layers surround the child process (only the first is an OS-level boundary; see the threat model below). Before the bundle is spawned the parent runs one probe per denial and ABORTS the whole run if any
probe does not print the expected result (the probe table is `EXPECTED_PROBES` in `src/smoke-lib.ts` and is unit-tested with fake probe output):

| Layer | What it is meant to deny | Probe, and the result in the hardened run |
|---|---|---|
| `sandbox-exec` with `tools/pyright-browser/sandbox-smoke.sb` (macOS) | all network (TCP and unix-domain connect); file content reads under the home directory except node's install dir, the tool source dir and the temp dir (the top-level home listing and metadata checks stay open); writes except the temp dir | TCP connect to 127.0.0.1: `EPERM`. Connect to a unix socket the parent had just created: `EPERM`. Reading a file in the home directory: `EPERM`. Writing into a second temp directory outside the work dir (never into the repository): `EPERM`. Control: writing into the work dir succeeded (`WROTE`), so the write probe can pass |
| `node --permission` | reads other than the temp dir and the child script; writes other than the temp dir; child processes; workers | reading `/etc/hosts`: `ERR_ACCESS_DENIED`; spawning a process: `ERR_ACCESS_DENIED` |

### Threat model

Label: Implemented (the controls exist in `src/node-smoke.ts`, `src/smoke-lib.ts`, `src/smoke-probes.ts`, `sandbox-smoke.sb`) and Verified only for the runs named in the "Verified evidence" column. Proposed rows are NOT implemented and no claim is made for them. The probe corpus and the sweep are ENUMERATED lists: they do not establish containment and must not be read as an exhaustive-containment claim. The `--unsafe-no-net-sandbox` option was REMOVED (decision below); the harness has no override and refuses to run the bundle without `sandbox-exec`.

```mermaid
flowchart LR
  P["Parent: node-smoke.ts<br/>(hash check, probes, scoring)"] -->|"sandbox-exec profile (ACTUAL boundary, macOS only)"| C["Child: node --permission<br/>(defense in depth)"]
  C --> V["node:vm guest realm + shim<br/>(defense in depth, not a boundary)"]
  V --> B["Untrusted overlay bundle"]
  X["Network, home dir, writes outside temp dir"] -. "denied by the profile" .- C
```

Text description: the parent verifies the bundle hashes and runs denial probes; it then starts the child inside a `sandbox-exec` profile (the only OS-level mechanism here), the child runs under `node --permission`, and the bundle is evaluated in a `node:vm` context with a guest-realm shim.

| Layer or topic | Class | What it denies or does | Known gaps and limits | Verified evidence (what was actually run) |
|---|---|---|---|---|
| `sandbox-exec` with `sandbox-smoke.sb` | ACTUAL boundary (OS-level, macOS only) | all network (TCP, unix-domain connect); file CONTENT reads under the home directory except node's install dir, the tool source dir and the temp dir; writes except the temp dir | `(allow default)` plus denials: the top-level home directory listing is allowed (literal rule) and a global `file-read-metadata` allow leaves stat and existence checks open everywhere, including under home; NODE_PREFIX may sit under home (for example an nvm install), making that whole tree readable; signals, sysctl and ptrace are not restricted; reads OUTSIDE the home directory stay open (`/etc`, `/Library`, `/usr`, other temp directories, world-readable files); process execution and mach services are not restricted by the profile; `sandbox-exec` is deprecated by Apple and may change or vanish; Linux and CI have no equivalent in this harness, so the harness refuses to run there | One run at the #117 revision on one macOS machine (sandbox-mode behaviour unchanged by PR #118; no bundle was run for it): TCP connect `EPERM`, unix-socket connect `EPERM`, home read `EPERM`, out-of-temp write `EPERM`, in-temp write control `WROTE`. Not run on any other host |
| `node --permission` | DEFENSE-IN-DEPTH (node-level, not OS-level) | fs reads limited to the temp dir and the child script, writes limited to the temp dir, no child processes, no workers | Node's own security model does not treat the permission model as a complete boundary against malicious code | `/etc/hosts` read `ERR_ACCESS_DENIED` and process spawn `ERR_ACCESS_DENIED` in the same run |
| `node:vm` guest realm and shim | DEFENSE-IN-DEPTH (explicitly NOT a security boundary) | the guest sees only a null-prototype global with a guest-realm shim; no host function is handed to it | Three real escape routes to the host `process` were found in review and fixed (history below); further routes are not excluded | Enumerated probes and sweep (58 constructs, 62 checked values, all `"undefined"`): an enumerated list, not a proof |
| Probe corpus and sweep | DEFENSE-IN-DEPTH (detection of known routes) | abort the run before the bundle executes when a known leak or an unexercised probe is found | Cannot find routes nobody enumerated; says nothing about native-level or V8-level bugs | As above; mutant tests turn the sweep red when the import hook or flag is removed |
| Inherited environment | Control | the child gets only `PATH=/usr/bin:/bin` and `LANG=C`; no `HOME`, no tokens | Not separately probed | Implemented in the `env` constant in `node-smoke.ts` |
| Credentials | Control | none are passed in the environment or arguments; home file CONTENT reads are denied by the profile (home listing and metadata are not) | Credential files outside the home directory that the user can read stay readable (see the read gap above) | Home-read denial probe passed (one run) |
| Network | Control (ACTUAL boundary via the profile) | denied by the profile for TCP and unix-domain connect | Other mach or XPC services are not restricted by the profile | TCP and unix-socket probes passed (one run) |
| Process isolation | Mixed | `node --permission` denies child processes and workers; the profile does not deny exec | The process runs as the invoking user, in the same session, on the same kernel | Spawn probe `ERR_ACCESS_DENIED` (one run); nothing shows OS-level exec denial |
| Resource caps | Control (availability, not confidentiality) | parent timeout 120 s, parent `maxBuffer` 4 MiB, child result file cap 8 MiB, guest console keeps the first 1,000 lines, guest timer queue at most 1,000 entries | No OS-level CPU or memory limit; a V8 heap out-of-memory aborts the process | Caps exist in code and unit tests; exhaustion of the 120 s timeout was not exercised (NOT_RUN) |
| Dedicated unprivileged macOS user account | PROPOSED, not implemented | would separate filesystem permissions and credentials from the founder's user | Cost: account setup and file handoff on a shared host. Benefit: closes the "other readable files" gap for the founder's data. Exec and kernel stay shared | none |
| Virtual machine | PROPOSED, not implemented | separate kernel, disposable disk, no host mounts | Cost: VM tooling, image and memory use on a resource-constrained Intel Mac, host admission needed. Benefit: the strongest local separation | none |
| Container or Linux CI runner | PROPOSED, not implemented | namespaces, seccomp and no network on a throwaway runner (free CI only) | Cost: workflow design and independent review, pinned actions, no secrets. Benefit: reproducible and off the founder's host. A shared-kernel container is weaker than a VM | none |

Residual risks, stated plainly: (1) a bundle that exploits a macOS or node vulnerability, or a route through the `(allow default)` surface (reads outside the home directory, process execution, mach services), is not stopped by anything above; (2) the probe corpus is enumerated, so the absence of a detected escape is not evidence of containment; (3) the results come from one machine and one run at the #117 revision; (4) `sandbox-exec` is deprecated. Do not run malicious or unreviewed bundles on an ordinary host with this harness alone; prefer a Proposed isolation above and the existing isolated test infrastructure.

Decision on `--unsafe-no-net-sandbox` (REMOVED): the flag let an operator run the untrusted bundle with `node --permission` only, which is not an adequate boundary. No concrete diagnostic need for it is recorded (every recorded run used the sandbox), and an authorization gate such as an environment variable plus CI and campaign marker checks would be a bypass an automated campaign could satisfy by accident or by copying a command. The option, the `unsafe-no-net-sandbox` containment mode and the `unsafeNoNetSandbox` summary field are gone; `planContainment` throws without `sandbox-exec` and a passing probe set is mandatory. If a diagnostic need appears, it needs a recorded founder authorization first and should run on isolated infrastructure rather than a weaker mode of this script.

Plainly: a `node:vm` context is NOT a security boundary, and nothing here makes it one. The only OS-level mechanism is the `sandbox-exec` profile (with the gaps listed in the threat model); `--permission` and the guest-realm work below are defence in depth. Three separate routes from the guest to the host `process` were found
and fixed across independent reviews, each one invisible to the probes that existed at the time, so "the guest realm is free of host objects" is stated ONLY
as "for the enumerated probes below", never in general. The history is part of the result:

1. First revision: the context was created from a host `{}` and host objects (`console`, `URL`, `setTimeout`, `performance`, `TextEncoder`) were put in it.
   The escape probe added next showed `self.constructor.constructor("return typeof process")()` returned `"object"`: the guest global reached the host `process`.
   Fix: create the context from a null-prototype object.
2. Second revision: the shim was rebuilt as guest-realm source, but two HOST functions were still handed to the guest (a clock and a log callback). Review
   reproduced a second route: a guest that recurses until the stack is nearly exhausted and then calls a host function gets a `RangeError` created in the HOST
   realm at the call boundary (19 of 20 caught errors in the reproduction), and `e.constructor.constructor("return process")()` returns the host `process`. A
   try/catch inside the host function cannot help, because the error is created before the function body runs. The bundle could do this itself through
   `console.log` or `performance.now`. The probes of that revision looked only at shim and engine objects, not at errors crossing the call boundary, so they
   passed. This route was not exercised in the runs recorded for that revision.
3. Third route: dynamic `import()` inside the guest. `vm.Script`/`vm.runInContext` without `importModuleDynamically` makes node reject the import with a
   HOST-realm error (`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`), and `import("x").catch((e) => e.constructor.constructor("return process")())` returned the host
   `process` (reproduced by the reviewer for a bare specifier, `node:fs`, `fs`, a `data:` URL and `./x.js`). It needs no host function, so the recursion and
   object probes could not see it; a hostile bundle needs only an `import(...)` at load time. Fix: every evaluation of guest source (shim, probes, bundle) goes
   through `runGuest` in `src/smoke-probes.ts`, which passes an `importModuleDynamically` hook that throws a PRIMITIVE string (any `Error` created in the hook
   would be host-realm); the guest then sees a string whose `constructor.constructor` is the guest `Function`. node ignores the hook unless started with
   `--experimental-vm-modules` (it then rejects with `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`, again a host error), so the parent starts the child with that
   flag; the sweep detects a missing flag. The hook never loads anything. Evidence: the sweep below, and two mutant tests that turn it red when the hook is omitted
   or the flag is missing.
4. Current revision, host functions: NO host function is given to the guest at all. Console lines are buffered inside the guest and the clock is `Date.now()` inside the
   context; the host reads them back through guest functions that take nothing and return a JSON string, called with no guest code on the stack. The guest-side
   file-system instrumentation is guest code too. The two engine `Map` inputs are built inside the context from a JSON string. The host-side `node:fs` and
   `node:net` counters are host functions that are never reachable from the guest. Before the bundle is evaluated, and again for the engine's file system after
   load, a recursion probe runs inside the guest: for each shim function (and for a plain overflow with no call) it recurses until the stack is exhausted with a
   try/catch at every frame, calling the function before and after each recursive call, stores the caught errors, and after unwinding checks that
   `e.constructor.constructor("return typeof process")()` is `"undefined"` for each; it also requires at least one checked catch per function, so a probe that
   never reached the limit cannot pass. Any leak, or an unexercised function, aborts with exit 3 before the bundle runs. Control: the unit test
   `test/smoke-probes.test.ts` runs the same probe with a host function deliberately handed to the guest and shows it reports `"object"`, so the probe does detect
   the reproduced route. In the real run all 12 entries (plain overflow plus 11 shim functions) and both engine file-system methods came back clean.

   Enumerated sweep (`SWEEP_PROBE_SOURCE`), run inside the guest before the bundle is evaluated and again after it has loaded, aborting with exit 3 on any
   leak or any required route that was not exercised. For each construct below the caught value (or rejection value) must have a `constructor.constructor`
   whose result for `typeof process` is `"undefined"`: dynamic `import()` with a bare, `node:`, `fs`, `data:`, relative and `https:` specifier, `import()` inside
   `eval`, indirect `eval` and `new Function`; syntax errors from `new Function`, `eval` and `import.meta`; bad `RegExp` patterns and flags; invalid array,
   string, `ArrayBuffer` and typed-array lengths; `JSON.parse` of deep unclosed nesting and bad input, `JSON.stringify` of a circular and a deeply nested value;
   `Intl` with a bad locale and a bad time zone; `localeCompare` with a bad locale; invalid `Date`; `decodeURIComponent`; `BigInt(1.5)`; `WeakRef(1)`; null
   property read; an undeclared variable; `class extends null`; `defineProperty` on a frozen object; `arguments.callee` in strict mode; Symbol to string;
   `Reflect.ownKeys(1)`; `Error.captureStackTrace(1)`; a throwing and a revoked `Proxy`; throwing `Symbol.species` and `Symbol.toPrimitive`; a throwing
   generator; `Promise.reject` of a primitive; a rejecting thenable and a thenable whose `then` getter throws; a throwing async iterator; `WebAssembly.compile`,
   `new WebAssembly.Module` and `WebAssembly.instantiate` on bad bytes; `Atomics.wait` on non-shared memory (and a timing-out wait on shared memory);
   stack overflow; and the plain values `globalThis`, its prototype, `Function("return this")()` and the `CallSite` objects (with their `getThis`, `getFunction`,
   `getEvalOrigin`, `getTypeName`, `getMethodName`, `getFileName` results) obtained through `Error.prepareStackTrace`. `structuredClone`, `MessageChannel`,
   `BroadcastChannel`, `setImmediate`, `process`, `Buffer` and `URL` are absent from the context and the sweep records that. In the real run 58 distinct
   constructs produced 62 checked values, all `"undefined"`, in both sweeps. Not probed: a genuine heap out-of-memory (V8 aborts the whole process, which is
   not catchable and not a guest-to-host leak), and anything not on this list.

Limits of this: the recursion probe samples up to 200 caught errors per function; the sweep and the probes are an ENUMERATED list, not a proof, and an escape
route that is not on the list is not covered. The host does read guest objects after the run (engine results, parse trees), which executes guest code on the
host side by design, and the harness's own escape probes pass only strings and guest objects into the guest (the probe inputs are built inside the guest;
the holder object the host fills carries guest objects only). That the bundle can do nothing worse than a guest-realm computation is therefore NOT claimed.

The shim, exactly: `console` (lines buffered in the guest, first 1,000 kept), `TextEncoder` and `TextDecoder` (UTF-8, written in the shim), `setTimeout` and
`clearTimeout` (a queue of at most 1,000 entries, run only when the host drains them), `queueMicrotask`, `performance.now` (`Date.now()` based, millisecond
resolution), and `self` pointing at the context; plus `fetch`, `XMLHttpRequest`, `importScripts`, `Worker`, `WebSocket` and `require` defined as functions that
count a call and throw. No `URL`, no `process`, no `Buffer` (the bundle ships its own), no `location`, no `navigator`. The engine ran with only this. What the
counters can and cannot prove: they show the bundle did not CALL those names in this workload (the counters are reset after the probes, which call them on
purpose). They would not notice the bundle reading a property of the global, replacing a trap, or reaching the network or disk by any route that is not one
of those names; the guest can overwrite them. The engine file-system counter wraps only the engine's own virtual file system object (`existsSync`,
`readFileSync`, `statSync`, `readdirSync`) in the guest realm: 17 calls inside `/repo`, 24 inside `/typeshed/stdlib` and 0 outside both roots in the current
revision. The first revision recorded 18 and 29 because it read the counters AFTER the negative tests, which add one `/repo` call (the positive-control
`existsSync`) and five stdlib-root calls (four on `/typeshed/third-party` and one on `builtins.pyi`); the current revision reads them before. The host-side
counters wrap only `node:fs` (`readFileSync`, `readdirSync`, `statSync`, `existsSync`, `writeFileSync`, `mkdirSync`, `openSync`) and `node:net` (`connect`,
`createConnection`) in the harness realm, count only after the bundle was loaded, and read 0. Nothing in the guest is handed a reference to those modules, so that
number is a tripwire for a harness mistake, not a measure of the bundle and not evidence of containment.

## Startup, time and memory

Three runs of the first revision plus one of the current revision, same machine, which was under some memory pressure from other work (the heavy-lane admission check printed ADMIT at run time; that is not verifiable from this PR). The current revision's run was visibly slower and heavier (the recursion probes and the sweep take about 1.1 s before the bundle is loaded, the sweep's deep JSON cases raise the peak, and the machine was busy), so its numbers are listed separately and are not a regression claim: evaluate stdlib 347 ms, evaluate engine 498 ms, create engine 511 ms, `analyze()` returns 1,473 ms, first definition 1,474 ms (all cumulative from after the probes), peak RSS 340 MB, child wall time 2.9 s. Times are milliseconds measured
inside the child from just before the stdlib module is evaluated, and exclude node's own startup.

| Step | Time (3 runs, first revision) |
|---|---|
| Evaluate `typeshed-stdlib.js` (3.0 MB) | 31 to 35 ms |
| Evaluate `codebaxEngine.js` (3.2 MB), cumulative | 149 to 192 ms |
| `createCodebaxEngine`, cumulative | 161 to 207 ms |
| `analyze()` returns (7 snapshot files plus the stdlib files they import), cumulative | 677 to 863 ms |
| First definition result, cumulative ("time to first result") | 678 to 865 ms |
| All 46 definition queries done, cumulative | 682 to 869 ms |
| Whole child process wall time, including node startup and permission setup | 0.90 to 1.14 s |
| Peak resident set (`resourceUsage().maxRSS`) | 148 to 152 MB (first revision; 340 MB in the current revision with the sweep) |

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
`Alias` declaration type 8) and walks private fields of the parse tree (`n.d` and `parent`). It is a harness adapter, not the product adapter, and its behaviour on other releases is unknown.

The queries are the labelled occurrences in `tests/fixtures/semantic_sdk/labels.json` (definition site, references and alias references of the 10 labelled
symbols: 46 distinct positions). The harness writes `results.json` in `score.py` format and runs the existing `tools/scorer/score.py` over it. Result for the
36 scored usage occurrences: 29 correct, 1 wrong, 6 unanswered; precision over answered occurrences 29 of 30 (0.967), coverage 30 of 36 (0.833); 9 of 10
declaration sites echoed correctly; the one that did not is `py.sdk.httpx_Response`, whose declaration site is the `from httpx import Response` import of the
uninstalled package, where abstention is the labelled behaviour. The 46 queries gave 39 positions with at least one target in the snapshot and 0 targets outside it.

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
`/etc/passwd`, `/repo/../etc/passwd`, `/typeshed/stdlib/../../etc/passwd`, `/typeshed/third-party`, `/tmp` and `/srv/private/key` all report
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

Consequence for the product adapter: it must not consume `analyze()` output unfiltered. The mangled key is a path with the first six characters of a typeshed
path removed, so a snapshot that really contains a directory named `hed/stdlib/...` would collide with it. Until the overlay filters to `/repo/`, an adapter has to
keep only paths that are keys of the snapshot it supplied.

## Follow-ups

- DONE (CIB-75): `analyze()` lists only snapshot files, path classification is the pure `overlay/paths.ts` with a rejection table, mutation tests and a parity test against the extension's `isSafePath`. Not yet shown against a built bundle in this smoke: the harness now asserts it, and the smoke is NOT_RUN for the CI-built bundle.
- DONE (CIB-75): the overlay exports `definitions`, `references` and `occurrences`; the harness calls them instead of walking `Program` with release-specific constants. The 29/1/6 figure above is the OLD harness adapter and is not comparable until the smoke is re-run.
- DONE in hosted CI (CIB-75, `OVERLAY-HOSTED-SMOKE.md`): the smoke re-ran on the CI-built bundle under Linux hosted containment: definitions 29/1/6 (same numbers, not strictly comparable), references tp 28 fp 0 fn 1.
- FOLLOW-UP: re-run this smoke under macOS sandbox-exec and `--permission` once the heavy lane admits; the child and parent changed since the last Mac run (NOT_RUN).

## Reproducing

From a worktree of this repository, with the overlay build output of `BUILD-OVERLAY-1.1.415.md` present (the build output is not committed):

```
node tools/pyright-browser/src/node-smoke.ts \
  --bundle <BUILD_OUT>/bundle/dist/codebax --manifest <BUILD_OUT>/manifest.json \
  --fixture tests/fixtures/semantic_sdk --out <NEW_EMPTY_DIR_OUTSIDE_THE_REPO> --score tools/scorer/score.py
```

The child is started with `--experimental-vm-modules` (needed for the guest dynamic-import hook; the hook only rejects). On a machine without `sandbox-exec` the command refuses to run and there is no override flag. Untrusted bundles must only be executed under this fail-closed isolation.

It writes `summary.json` (everything above) and `results.json` (scorer format) to the output directory, removes its temp directories, and exits non-zero when a probe does not bite,
the child fails or the hashes differ. `<HOME>` stands for the user's home directory throughout; no absolute home path is recorded in this repository.

## What this does not show

The engine's behaviour inside a browser Worker, under the extension's content security policy, with real cancellation, and at real repository size; memory
growth beyond a 7-file fixture (the 148 to 152 MB peak includes node itself, and the stdlib text is about 3 MB in memory); results on any file the fixture
does not contain; find-usages; and any machine other than the one used.
