# ADR-0010: Python analyzer worker: delivery, lint profiles, offscreen wiring (CIB-29)

Status: ACCEPTED for exactly one point, the offscreen `new Worker("/pyWorker.js")` allowance of decisions 5 and 10 (Option A), by the founder decision recorded 2026-12-04 in `../FOUNDER-DECISIONS-2026-12-04.md` row D1 (see "Founder decision 2026-12-04" below). Every other decision stays PROPOSED until the PR that implements it merges. IMPLEMENTED for the PR G scope (offscreen wiring, the offscreen allowance, `check-built` identity) means "merged", and VERIFIED only after the hosted real-Chrome run (PR I1/I2) passes on the exact head. Until that run passes, every browser behaviour below is NOT_VERIFIED, and this ADR does NOT claim that Python analysis works: nothing sends a Python request yet (PR H owns the routing).

Evidence labels (per `../DOC-CONVENTIONS.md`): **Implemented** (in the repository at `origin/main` `8c61c0f` (includes PR #135), read in this PR), **Verified** (observed, with the source named), **Proposed** (design, not built), **NOT_VERIFIED** (needs a build or browser run that has not happened), **NOT_RUN** (a measurement nobody has attempted). These sit alongside the result vocabulary PASS / FAIL / BLOCKED / NOT_RUN / DEFERRED / WAIVED / NOT_VERIFIED and never replace it.

Authority: ADR-0002 decision 4 (analysis in an offscreen document, reason `WORKERS`, hosting a bounded worker), ADR-0003 and its engine-selection addendum (Pyright 1.1.415 built from source), founder packet B row B1 (`../FOUNDER-DECISIONS-2026-12-03b.md`) and packet C rows C1 and C4 (`../FOUNDER-DECISIONS-2026-12-03c.md`; C4 lists "real-browser Worker integration", "MV3 CSP" and "analyzer network isolation" as continued scope). Decision level: mixed. The delivery model, strict lint profiles and handler wiring are routine architecture (Level 1). The offscreen `new Worker` allowance was NOT routine: it was a Level 2 question, decided by the founder on 2026-12-04 (Option A, "Decision delegation").

## Founder decision 2026-12-04 (Option A, recorded)

The founder approved ADR-0010 Option A: authorise exactly ONE identity-bound Python dedicated-worker construction site in the existing offscreen document, `new Worker("/pyWorker.js")` (decisions 5 and 10). It is not a general weakening. It keeps: the exact construction-site and argument validation; exactly one approved shape; separate offscreen, worker, engine and typeshed lint profiles; artifact hash identity; strict reachability boundaries; no arbitrary Worker URLs; no remote code; no additional construction sites; no network; no new manifest permissions; the existing CSP; and the negative-control and mutation tests. Python routing stays OFF until the real-browser verification (PR I2) passes. (Amended 2026-12-06: see "Amendment 2026-12-06 (CIB-77)" below.)

Source: `../FOUNDER-DECISIONS-2026-12-04.md` row D1, the durable repository record of this decision (a faithful summary relayed by the campaign coordinator; no founder message is stored in the repository).

What this PR (PR G, CIB-29) implements, and what is still NOT_VERIFIED:
- Implemented in PR G: `entrypoints/offscreen/main.ts` builds `createPyAnalyzer` with `createWorker: () => new Worker("/pyWorker.js")` and `timeoutMs: PY_JOB_TIMEOUT_MS` (100 000 ms, `pyWorkerFiles.ts`) and injects it into the handler; the offscreen lint profile recognises that exact shape (`offscreen-py-worker-construct`, expected count 1) and honours it only against a verified `pyWorker.js`; `check-built` verifies `pyWorker.js` first, then lints the offscreen chunk and requires exactly one site; the reachability test is split (see decision 5).
- The worker is created lazily by the runner on the first `python` request that reaches the offscreen handler (the runner calls `createWorker` only inside `run`), is terminated by `cancel` and by the job deadline, and is reclaimed when the document closes (no idle timer, decision 7). The service worker sends no Python request (no routing, no `PY_ANALYZER`: PR H), so in the shipped build no worker is created today. This is "off" by absence of routing, not by a dead branch: a constant-guarded factory would be tree-shaken and the built chunk would hold zero sites.
- NOT_VERIFIED (no browser run; PR I2): that the default MV3 CSP lets the worker script load from `chrome-extension://<id>/pyWorker.js`; that `importScripts` of the two packaged files works; that the minified production chunk keeps the exact shape (CI `check-built` is the evidence of record, read from its log, not a local build); cancel latency; engine reload cost; real-Chrome refusal of a SAB-backed view (`crossOriginIsolated` and `SharedArrayBuffer` in the worker are MEASURED, PR #157: false and `function`).
- No network containment is claimed. As of this PR (G) the default extension CSP did not restrict the worker's network access (no `connect-src`), which the CIB-29 E1 hosted probes measured (fetch, XMLHttpRequest, WebSocket, EventSource and FontFace each reached a local server). That was corrected afterwards by CIB-29 E2 (PR #150): the manifest now carries an `extension_pages` CSP with `connect-src` limited to two GitHub hosts (decision 4 and the "Network isolation after E2" section below). That is an egress allowlist, not zero network and not containment: requests to the two hosts, DNS and browser-level traffic, and WebRTC remain. The offscreen allowance narrows a ban on a live capability; it does not make the capability contained.
- The hosted `chrome-e2e` minimal observation ("the worker constructs and loads with zero CSP violations") is NOT part of this PR: triggering a Python job needs harness and routing changes that PR H and PR I2 own. NOT_RUN.

## Amendment 2026-12-06 (CIB-77): the Python routing hold is amended

Source: founder decision of 2026-12-06, item P4-2 in `../FOUNDER-DECISIONS-2026-12-04.md` (the durable record; the founder message itself is not stored in the repository). It amends the "Routing" condition of row D1 and the sentence above that keeps Python routing OFF until PR I2 passes. Nothing else in the founder decision of 2026-12-04 is changed: the single worker construction site, the lint profiles, hash identity, the CSP and the other conditions stand. The earlier text is kept as written for the record.

### What is approved

- **Python routing is approved in explicitly designated development and E2E builds that contain the validated Python engine.** It is **OFF in engine-less builds** (including the default TS-only build and any build where the engine state is not INCLUDED). It is **not unconditional in production**.
- **The build-derived flag is approved** (merged as PR #229): the routing flag derives from the build (engine present and verified), defaults to false, and `check-built` asserts the flag is on only when the engine state is INCLUDED. A bare constant flip is not approved, because an engine-less build would download, spawn and fail with an analyzer error.
- **The fake-engine routing tests (merged as PR #230) are routing evidence only.** They show that requests route, keys do not collide and wrong-commit shards are refused under a fake engine. They are **not** Pyright accuracy evidence and say nothing about real-engine correctness.

### What production enablement still requires (all NOT_VERIFIED today)

1. Real-browser verification of the full chain: click, routing, offscreen worker, engine, shard read, lazy chunk (hosted real-Chrome run on the exact head).
2. Engine artifact identity: the engine and typeshed hashes match the lock and the analyzer key carries the engine hash.
3. CSP and worker-boundary verification, including the network-isolation limits recorded below (an allowlist of two hosts is not containment).
4. Snapshot and analyzer identity: wrong-commit and stale-tip refusal with the Python analyzer, mixed TypeScript and Python repositories, TypeScript-first and Python-first order, invalidation on a rebuilt engine, and the shared one-job slot. The ADR risk row "Python and TypeScript shards collide or a wrong-commit shard is served" stays release-blocking and NOT_VERIFIED until those tests exist.
5. Python and TypeScript isolation.
6. Resource lifecycle and cancellation (worker termination, engine reload cost, memory and reclamation), each measured; all NOT_RUN today.
7. The mandatory accuracy criteria (Gate B: definition precision, reference precision and reference recall thresholds on the held-out set, the spot check and the statistical review) and the security criteria. Gate B is NOT_RUN; nothing here claims it.
8. Licence compliance of the engine and its bundled dependencies (typeshed stub licences included). The audit is NOT_RUN.

### Build and artifact classes

Four artifact classes are distinguished and must not be conflated in names, reports or claims:

| Class | Contents | Routing | Use |
|---|---|---|---|
| TS-only | TypeScript analysis, no Python engine (what `chrome-e2e.yml` zips today) | OFF | developer use |
| Python-capable development | validated Python engine included, flag on by build derivation | ON | controlled development and verification |
| E2E verification | engine included, built for the hosted real-Chrome runs | ON | verification only |
| Release-ready | all production-enablement items above satisfied | decided separately | not reachable today |

- **Hosted CI produces the Python-capable developer ZIP.** Preference: extend the existing `pyright-overlay-build` workflow (zip, hash, upload with a short retention). Editing a workflow is a protected operation: it needs its own authorization and is **not made or granted by this change**. Until it lands nobody can download a Python-capable installable build from CI (NOT_VERIFIED by reading the workflows; the E2E job builds with the engine but does not zip).
- **A developer preview is allowed before Gate B** but must carry no release or IDE-grade accuracy claims: a preview build labels accuracy NOT_VERIFIED.
- **Licence audit before external distribution.** The engine and bundled-dependency licence audit must be completed before any build leaves controlled development and verification. Until then the Python-capable build is for controlled development and verification only. MPL-licensed runtime dependencies are not approved.
- **`READY_FOR_RELEASE` stays false.** Release, deployment or publication needs a separate, explicit founder approval.

### Not changed by this amendment

No code, workflow, manifest, protected path or size-gate constant is edited by the change that records this amendment. Browser behaviour, accuracy and licence status remain NOT_VERIFIED or NOT_RUN as labelled above.

## Context

What exists at `origin/main` `8c61c0f` (Implemented, read in this PR):
- The Python indexer core is in `apps/extension/src/indexer/py/`: `driver.ts` (`createPyAnalyzer`, injected `createWorker`, one job in flight, deadline, reply cross-check, `cancel(id)` terminates the worker through the runner), `workerRunner.ts`, `workerSide.ts` (`runPyWorkerRequest`, `PY_OVERLAY_ENGINE = { id: "pyright-codebax", version: "1.1.415" }`), `navAdapter.ts`, `vfs.ts`, `indexSnapshot.ts`, `port.ts`. Nothing creates a real `Worker` yet; the driver never does (its header comment says `createWorker` is injected).
- The offscreen handler (`src/indexer/ts/offscreenHandler.ts`) already has the async Python branch (PR F, merged as #135, Implemented): `python?: Pick<PyAnalyzer, "analyze" | "cancel">` is injected, without it a `python` request is `unsupported-language`, and cancel calls `python.cancel`. `toWirePyVerdict` moved to `src/indexer/py/wirePyVerdict.ts`. `entrypoints/offscreen/main.ts` does not pass `python` yet, so no worker can be created. #135 also added a reachability test that the offscreen entry does not reach the Python worker side. `OFFSCREEN_REASONS = ["WORKERS"]` (`src/analyzer/offscreenLifecycle.ts:21`).
- `scripts/offscreenAstLint.ts` bans, by syntax node, the names `eval`, `Function`, `Worker` (line 63), `SharedWorker`, `importScripts`, `WebAssembly` and the network names, with reviewed exemptions for the bundled TypeScript compiler (`EXPECTED_EXEMPTIONS` has 9 ids with exact counts, `offscreenAstLint.ts:45-55`; ADR-0002 addendum "Offscreen bundle lint model", founder decision C1). Those exemptions are inert-data shapes of the pinned compiler (strings, comparisons, enum names); none permits a live capability. The ban list therefore forbids the very `new Worker` this ADR needs, which is why a lint change is part of the decision.
- `src/gates/boundaries.ts`: `ANALYZER_ZONE = ["src/indexer/ts/", "entrypoints/offscreen/"]` and `NETWORK_BAN_ZONE = [...ANALYZER_ZONE, "src/indexer/py/"]` (lines 13 and 177). `untraceableImportProblems` (line 214) refuses non-literal `import()` except the one lazy-chunk load in `entrypoints/content.ts` (ADR-0009).
- `analysisKey.ts` has `TS_ANALYZER = { id: "codebax-ts", version: "5.9.3" }`; there is no Python analyzer identity yet.
- The worker-side entry module exists (PR C, #134, Implemented): `src/indexer/py/workerEntry.ts` exports `startPyWorker`. There is still no `entrypoints/pyWorker.ts` and no `new Worker`.
- The engine is not in the extension: it is built by `.github/workflows/pyright-overlay-build.yml` (`build` and `smoke` jobs) into `codebaxEngine.js` and `typeshed-stdlib.js` (see `../py-engine/BUILD-OVERLAY-1.1.415.md`). `ci.yml` builds and tests the extension without it. `chrome-e2e.yml` (job `real-chrome`) builds the extension and runs headed Chrome under Xvfb.

Differences between the approved design and the repository (corrections the author was asked to report):
1. `entrypoints/pyWorker.ts`, `py-engine.lock.json`, `PY_ANALYZER`, `PY_OPTIONS_TAG`, `PY_JOB_TIMEOUT_MS`, `CODEBAX_PY_ENGINE_DIR` and `CODEBAX_REQUIRE_PY_ENGINE` do not exist in the tree. They are all Proposed names introduced by this ADR. `runPyWorkerRequest` (`workerSide.ts`) exists, and since PR C (#134, merged) so do `startPyWorker` and `workerEntry.ts` (`src/indexer/py/workerEntry.ts`, with tests; `startPyWorker(scope, load)` takes the worker scope and a loader of the two engine globals). They are not yet used by any entrypoint.
2. `createCodebaxEngine` and `codebaxTypeshedStdlib` are not referenced in `apps/extension` source. They appear in documentation, the overlay workflow and the overlay tool sources (`tools/pyright-browser/overlay/codebaxEngine.ts:137`, `tools/pyright-browser/src/node-smoke-child.ts`). PR C must re-read the built output before relying on the contract.
3. `workerSide.ts` today pins `PY_OVERLAY_ENGINE.version` to the bare `1.1.415`. The design's analyzer version `1.1.415+<12 hex of the engine sha256>` (decision 8) is a different, hash-bearing value used in cache keys; PR H must reconcile the two (Proposed).
4. The browser CSP claims in this ADR rest on the MV3 default CSP being what the ADR-0002 addendum already states as EXPECTED, not VERIFIED. No real-browser run has covered a Worker yet.
5. `snapshotKeyFor` and `configFingerprint` are TypeScript-specific: the first hard-codes `TS_ANALYZER`, the second uses the TypeScript config matcher and `TS_OPTIONS_TAG` (`analysisKey.ts`). PR H therefore needs a Python config set, not only a new constant.
6. Founder packet B row B1 names Pyright 1.1.414; the engine actually built is 1.1.415, chosen by the ADR-0003 addendum "Decision (2026-12-03): Option A" (1.1.414 has no browser build). ADR-0010 cites that addendum, not B1, for the version.
7. The "global rule against committing build output" is an engineering rule of the author's standing contract, not a sentence in a file of this repository that was found; the repository's own record is ADR-0003 addendum "Open (DEFERRED ...): vendoring". It is used below as a reason, labelled accordingly.

## Decision (Proposed, except the one allowance accepted on 2026-12-04; each point NOT_VERIFIED in a browser)

### 1. The Python worker is a classic dedicated worker built from a WXT unlisted script
`entrypoints/pyWorker.ts` builds to `pyWorker.js` (an unlisted script, the same mechanism as `lazy.ts`, ADR-0009). It runs `importScripts("/pyright/codebaxEngine.js", "/pyright/typeshed-stdlib.js")` exactly once, with literal string arguments, and then calls `startPyWorker`, which wires `runPyWorkerRequest` to `onmessage`. `importScripts` of packaged same-origin files is the only way the engine (an IIFE self-library, see rejected alternatives) enters the worker; it is not network access, and the pyWorker lint profile (decision 5) allows exactly that one call.

### 2. One construction site in the offscreen document
The offscreen document creates the worker with exactly one `new Worker("/pyWorker.js")`, in `entrypoints/offscreen/main.ts`, passed as the injected `createWorker` of `createPyAnalyzer`. Pyright never enters the offscreen chunk: the offscreen entry must not reach `workerSide`, `navAdapter`, `indexSnapshot`, `vfs` or `workerEntry`, and the built offscreen chunk must contain neither `createCodebaxEngine` nor `codebaxTypeshedStdlib` (reachability and content tests, decision 5). The worker spawns lazily on the first Python job and dies when the offscreen document closes (decision 7).

### 3. Engine delivery: built in CI, pinned by hash, not committed
- The engine is built in CI by `pyright-overlay-build` (untrusted upstream toolchain stays out of the main job).
- A committed lock `apps/extension/py-engine.lock.json` records `sha256` and `size` of `codebaxEngine.js` and `typeshed-stdlib.js`, plus a `reviewedFindings` multiset with a per-entry justification (decision 5, engine profile).
- The built files are not committed. Vendoring is rejected here and ADR-0003's vendoring item stays DEFERRED, now with an owner: this ADR chooses the CI-built, hash-pinned alternative (the author's rule against committing build output is the reason; see difference 7).
- A WXT build hook copies the two files into `pyright/` of the output only when `CODEBAX_PY_ENGINE_DIR` is set, after checking each against the lock sha256. A mismatch fails the build.
- `check-built` reports one of INCLUDED, NOT_INCLUDED or FAIL. NOT_INCLUDED is reported as is and is never PASS: an engine-less build is a valid build of the TypeScript product, but it carries no Python claim. Caveat: nothing enforces this today. `main` has no branch protection and the engine gates run only in `chrome-e2e`, which is path-filtered and not a required check, so the rule is a reporting convention until a required check exists (risk list).
- `ci.yml` stays engine-less (reports NOT_INCLUDED). `chrome-e2e` builds the engine in its own job and builds the extension with `CODEBAX_REQUIRE_PY_ENGINE=1`, which turns NOT_INCLUDED into FAIL.

### 4. Manifest: one `extension_pages` CSP (changed by CIB-29 E2, PR #150; this point originally said "no manifest change")
Originally: no `content_security_policy` key, so the default MV3 `extension_pages` CSP applied. Correction of that text: the MV3 default is `script-src 'self';` and Chrome served exactly that on the extension's own files (observed in the hosted CIB-29 E1 run: `fetch(chrome.runtime.getURL("pyWorker.js"))` returned the header `script-src 'self';`, Chrome 158.0.8127.107). The default is NOT `script-src 'self' 'wasm-unsafe-eval'`; Chrome appends its own minimum policy (which includes `'wasm-unsafe-eval'`) separately, and WXT's `DEFAULT_MV3_EXTENSION_PAGES_CSP` constant, which spells `'wasm-unsafe-eval'` out, is used only when WXT rewrites the policy in dev mode (`wxt dev`). Earlier statements in this ADR and in the ADR-0002 addendum that the default includes `'wasm-unsafe-eval'` were wrong.

Now (E2): `content_security_policy.extension_pages` is exactly `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com`, emitted by `wxt.config.ts` from `src/gates/extensionPagesCsp.ts`. No `'wasm-unsafe-eval'` and no `'unsafe-eval'` (the engine needs neither: no WebAssembly, decision 6). `lintManifest` requires EXACT string equality of the whole `content_security_policy` value (one key, `extension_pages`; a `sandbox` key or any other string, spacing, ordering or case variant fails) and `check-built` asserts the same string in the built manifest. No permission or `host_permissions` change: the CSP allows `api.github.com` for `connect-src` only, which the service worker already reached (ADR-0002 addendum; CORS-readable). A dedicated worker created from a `chrome-extension://` URL takes its policy from its own response, which Chrome serves with the `extension_pages` policy; MV3 only lets `script-src`, `worker-src` and `object-src` be tightened (to `'self'`, `'none'`, localhost and `'wasm-unsafe-eval'`) and accepts the other directives, which is why `connect-src` and `default-src` can be added. Content scripts are not governed by this policy. `wxt dev` rewrites the policy (adds the dev origin to `script-src` and a `sandbox` policy) and is not covered by the gates or the hosted job; hot reload under this `connect-src` is NOT_VERIFIED. The worker script loads under the policy (observed: the hosted worker spawn and probes ran). No new `web_accessible_resources` entry (it stays exactly `lazy.js`, ADR-0009: the worker is created by an extension page, not by a web page, so it needs none; NOT_VERIFIED). No permission change; the offscreen reason is already `WORKERS`.

### 5. Lint: per-file profiles
`offscreenAstLint` is split into per-file profiles. A file is judged by its own profile only; there is no global suppression.

| Profile | File | Rules (all Proposed) |
|---|---|---|
| offscreen (Option A approved 2026-12-04, Implemented in PR G; decision 10) | offscreen chunk | Existing compiler exemption ids, plus `offscreen-py-worker-construct`, count exactly 1: a `NewExpression` whose callee is the bare identifier `Worker`, with exactly one argument, the string literal or substitution-free template `"/pyWorker.js"`; no declaration binding named `Worker`. Every other `Worker` identifier, string or member stays an error, including `globalThis.Worker`, `typeof Worker`, aliases, options objects and `new URL` forms. Honoured only when `check-built` confirms `pyWorker.js` exists, is covered, and passes its own profile. As implemented (PR G): the shape is derived from `PY_WORKER_FILE`; every other `Worker` identifier is its own unexempted finding, which also covers a shadowing declaration; a `with` statement is a finding in this profile (it could redirect the name; the pinned compiler has none); the build requires the count to be exactly 1 whether or not `pyWorker.js` verifies. "Located in the expected module" is pinned by a source test (`py-worker-site.test.ts`: the only `Worker` reference in `entrypoints/` and `src/` is the construction in `entrypoints/offscreen/main.ts`); a minified chunk carries no module identity, so the built check is by profile, shape and count. |
| pyWorker | `pyWorker.js` | Full ban list, plus exactly one `importScripts` whose arguments are the two pinned literals in order; no static `import`, no `import()`, no compiler exemption markers. |
| engine | `pyright/codebaxEngine.js` | sha256 and size equal the lock; the existing AST scan; two sets. HARD ZERO SET: `Worker`, `SharedWorker`, `eval`, any `Function` construction other than the one enumerated rspack global helper below, `WebAssembly`, any static or dynamic `import`, and the network names `fetch`, `XMLHttpRequest`, `WebSocket`, `WebTransport`, `EventSource`, `sendBeacon`, `RTCPeerConnection`, `BroadcastChannel`, `importScripts`, `Image`, `serviceWorker`. `reviewedFindings` can NEVER relax the zero set: a lock entry naming a zero-set finding is itself a FAIL. ENUMERATED SHA-BOUND EXCEPTIONS, the only findings `reviewedFindings` may list: (1) the rspack `Function("return this")` global helper, 1 occurrence; (2) the 5 `unicode-escape` findings; (3) the 2 `timer-variable` findings (the `process/browser` shim `setTimeout(fn, 0)`). The finding multiset must equal the enumerated entries exactly, each with a justification, bound to the engine sha256. |
| typeshed | `pyright/typeshed-stdlib.js` | Treated as data: sha256 equals the lock; parses to exactly one statement `self.codebaxTypeshedStdlib = {string: string, ...}`. |

`uncoveredScriptFiles` covers exactly `pyWorker.js`, `pyright/codebaxEngine.js` and `pyright/typeshed-stdlib.js` as the new script files; anything else still fails. Boundaries: `NETWORK_BAN_ZONE` adds `entrypoints/pyWorker.ts` (it is not added to `ANALYZER_ZONE`, so it gains no `typescript` allowance). A reachability test asserts the offscreen entry cannot reach `workerSide`, `navAdapter`, `indexSnapshot`, `vfs` or `workerEntry` (PR G split it: the offscreen entry may now reach `driver.ts` and `workerRunner.ts`, because it builds the driver; the offscreen handler still may reach neither).

Each profile has its own `ExemptionId` set with exact counts; ids are not shared across profiles. Required mutants: an `importScripts` placed in the offscreen chunk must fail, and a `new Worker` placed in `pyWorker.js` must fail. Required mutants for the `Worker` shape: a shadowed or redeclared `Worker`, a folded-string `new Worker(x)`, `globalThis.Worker`, a second construction of the same shape (count 2), and each of the other forms in the offscreen row.

What this is and is not: the offscreen allowance narrows the ADR-0002 `Worker` ban by one identity-bound shape. Unlike the existing exemptions (inert data shapes of the pinned compiler), it permits a LIVE capability, the creation of a worker. It is therefore not "the same kind" as those exemptions, and whether it is a gate-criteria change is the open question in decision 10. The pyWorker, engine, typeshed and lock checks only add strict checks. The lint is still not a security boundary: the same heuristic limits recorded in ADR-0002 addendum (computed names, aliasing through data flow) still apply, and the profile cannot prove what the engine does at runtime.

### 6. CSP, WebAssembly, SharedArrayBuffer (static evidence only)
- No WebAssembly or eval is needed. The engine bundle has 0 hits for `eval(`, `new Function` and `WebAssembly` (Verified from `../py-engine/BUILD-OVERLAY-1.1.415.md`, a substring count on one build; the final lock re-scan in PR D is the evidence of record).
- The constant global probe `return globalThis; try{return this||Function("return this")()}` sits behind a `globalThis` check. The record of the attempt to remove it with rspack `output.environment.globalThis: true` is PR #133 (open at the time of writing), which reports that the setting did NOT remove the helper. The path is therefore an enumerated sha-bound exception (exception 1 of the engine profile), argued from the source: it is reached only if `globalThis` is missing, and under a no-eval CSP it throws and falls back. That argument is NOT_VERIFIED until the e2e run. Other removal routes are not planned; PR B is reduced to recording the result and re-hashing.
- `SharedArrayBuffer` (6 literal hits) and `Atomics` (2): from the buffer polyfill's `typeof` feature test, the cache manager's usage buffer and the vscode-jsonrpc shared-array cancellation classes (`BUILD-OVERLAY-1.1.415.md` lines 99-100). Reachability is NOT_VERIFIED. MEASURED (hosted real Chrome 158.0.8127.107, PR #157, run 47236439140, `python-evidence.json` `workerIsolation`): inside the production worker `crossOriginIsolated === false` AND `typeof SharedArrayBuffer === "function"`; no COOP or COEP header is served with `offscreen.html` or `pyWorker.js`. The earlier assumption that `SharedArrayBuffer` is undefined in a non-isolated worker is therefore wrong for the extension worker; why Chrome exposes it is unverified. Analysis completes under this state. Safety does not rest on the constructor being absent: the driver, runner and worker entry refuse views that are not `ArrayBuffer`-backed and no `SharedArrayBuffer` is ever sent (unit-tested; NOT_VERIFIED in real Chrome). That analysis completes is evidence the shared-array path is not needed, not proof it is unreachable.
- Inspector findings with the manifest applied (`BUILD-OVERLAY-1.1.415.md` line 146): 2 `needs-replacement` are the `process/browser` shim's `setTimeout(fn, 0)` with a function argument (fine under CSP; no string evaluation); 5 `needs-review` are `unicode-escape` findings in the overlay bundle. No existing record characterises these five (`BUILD-1.1.415.md:190` describes the upstream `worker.js`, a different artifact). Their inertness is NOT_VERIFIED; PR D must locate each, argue it from the source, and record it in the lock before the exception may be enumerated.
- Other static reads PR D must cover: the polyfill `.constructor` reads (the engine profile's AST scan must classify them), and the engine reload cost per Python job (the worker is spawned lazily and terminated by cancel and by the document closing, so the engine and typeshed are loaded again each time; the cost is NOT_RUN and informational).

### 7. Handler, cancellation, timeouts, network
- The offscreen handler has (Implemented in PR F, #135) an async Python branch injected as `python?: Pick<PyAnalyzer, "analyze" | "cancel">`; absent, a Python job is answered `unsupported-language` (fail closed).
- `cancel` is `worker.terminate()` through the runner (already how `driver.ts` works). No cooperative cancellation protocol and no SharedArrayBuffer cancellation. The founder budget is cancel acknowledged within 250 ms (packet A row 9); the device measurement is NOT_RUN.
- `PY_JOB_TIMEOUT_MS = 100_000` (Proposed; chosen to sit inside the existing driver deadline mechanism and to stay below the service-worker request timeout; PR G supplies the timeout, `PY_JOB_TIMEOUT_MS` in `pyWorkerFiles.ts`. Checked by reading: the client default is `DEFAULTS.timeoutMs` = 120 000 ms (`analyzer/client.ts`) and production does not override it (`swWiring.ts` takes `clientOptions` "for tests"), so 100 000 < 120 000 and the driver deadline fires first. NOT_VERIFIED on a device).
- The worker spawns lazily on the first Python job and dies when the offscreen document closes. No idle timers and no runner `release()` (rejected below).
- No `fetch` in the offscreen document or the worker. The snapshot comes from the service worker over the existing port, the same as for TypeScript.

### 8. Service worker routing and cache identity
- The service worker routes `.py` and `.pyi` to analyzer `python`.
- `PY_ANALYZER = { id: "pyright-codebax", version: "1.1.415+<first 12 hex of engine sha256>" }` and `PY_OPTIONS_TAG = "codebax-py-options-1"`.
- Python and TypeScript shards must never collide: `keyString` and `checkShard` include the analyzer id and version, so a Python shard cannot satisfy a TypeScript lookup or the reverse, and an engine change changes the key. Wrong-commit protection (a shard for another commit must never be served) is release-blocking and gets its own negative test in PR H.
- PR H merges after PR G (routing must not go live before the worker is wired).

### 9. Rejected alternatives
| Alternative | Reason |
|---|---|
| Vendor the built JS into the repository | Built output in git; review of a multi-megabyte minified file is not meaningful; hash pin plus CI build gives identity without it. ADR-0003 vendoring stays DEFERRED. |
| Build Pyright inside the main `ci.yml` | Runs untrusted upstream build tooling in the main job; the separate workflow isolates it (resource and trust). |
| Fetch the engine at build or run time | Remote code and network in an analyzer path; violates "no remote executable code" and the no-network rule of ADR-0003 addendum. |
| Vite `new Worker(new URL(...))` | The offscreen allowance is one exact shape (the literal `"/pyWorker.js"`), so the `new URL` form would need a second shape; the bundler would also chunk or inline the worker and the engine. (`untraceableImportProblems` governs `import()` only and is not the reason.) |
| Module worker importing the engine | The engine is an IIFE self-library; in module strict scope its global assignment does not behave as the lock and the scan assume. |
| Concatenating glue and engine | Needs a byte-prefix identity scheme; two pinned files are simpler to hash and check. |
| Pyright in the offscreen document itself | Cancel acknowledgement budget (250 ms) cannot be met without terminating a worker; Pyright would enter the offscreen chunk and break the lint and size budget. |
| Worker created from the service worker | MV3 service workers cannot create a `Worker`; a sandbox page needs a manifest `sandbox` key, which the manifest lint bans. |
| Idle timers or a runner `release()` | More lifecycle state in an already fragile lifecycle (ADR-0002 V2); document close already reclaims. Revisit only on measured evidence. |

### 10. Decision delegation (RESOLVED 2026-12-04: Option A approved)
The text below is the question as put to the founder, kept as the record; the outcome is "Founder decision 2026-12-04" above.

The worker capability itself is already authorised: ADR-0002 decision 4 (reason `WORKERS`) and founder decisions B1 and C4 ("real-browser Worker integration"). What is not authorised is the lint change. The `offscreen-py-worker-construct` allowance narrows the ADR-0002 `Worker` ban by one identity-bound shape and permits a LIVE capability (existing exemptions are inert-data shapes of the pinned compiler). Founder decisions C1 and C4 reserve changes to gate and security criteria to the founder. Whether this narrowing is such a change is therefore an OPEN Level 2 question, not a Level 1 routine decision, and this ADR does not claim it is "not a criteria change".

Consequences (as they stood before the decision; PR E's offscreen part and PR G are now released and implemented in PR G):
- ADR-0010 did not become ACCEPTED on an independent reviewer PASS; it needed a founder packet (one options packet) or a cited durable authorisation first. Option A is now accepted for this one point only.
- PR E's offscreen-profile part, PR G, and the PRs that depend on them (H, I2) waited on that packet or authorisation.
- Separable work that only adds STRICT checks does not wait: the pyWorker profile, the engine profile with its hard zero set, the typeshed profile, the lock (PR D) and the build hook with `check-built` reporting, and PRs B, C, F, I1.
- C1 conditions still apply to every implementing PR: mutants, negative controls, independent exact-head review, actual build inspection and browser CSP verification before merge.

Alternatives for the founder:
| Option | Description | Cost and consequence |
|---|---|---|
| A (current design) APPROVED 2026-12-04 | One identity-bound `new Worker("/pyWorker.js")` shape in the existing offscreen chunk. | Smallest change; narrows the `Worker` ban in the TypeScript chunk's profile. |
| B | A separate Python host offscreen document and entrypoint with its own lint profile; the TypeScript offscreen chunk keeps the unmodified `Worker` ban. | Larger change. `chrome.offscreen` allows ONE document at a time, so the lifecycle must serialize the TypeScript and Python documents (close one before creating the other, with a lease or queue across the service worker). Reclamation and orphan handling in `offscreenLifecycle.ts` would need extension; NOT_VERIFIED. |
| C | Defer in-browser Python execution. | No lint change, no Python analysis in the product until decided; the verification items stay NOT_RUN. |

### 11. Verification plan
Hosted `chrome-e2e` Python fixture assertions (PR I1/I2; all NOT_RUN today):
- the worker is a real worker whose script URL is `chrome-extension://<id>/pyWorker.js`;
- zero CSP violations, including a negative control inside the worker (an attempted `eval` or `new Function` is blocked);
- every request from the worker target is the extension itself (no other origin);
- inside the worker `crossOriginIsolated === false` is asserted; `typeof SharedArrayBuffer` is recorded as a measured value (observed `"function"`, PR #157), not asserted;
- exact definitions and the reference set, decoded from IndexedDB, equal the fixture expectation;
- the stored shard key carries the analyzer id (`pyright-codebax`);
- cancel is acknowledged and the worker target detaches; the offscreen document then closes.

What the service-worker harness (`swHarness` in `chrome-e2e`) proves must be stated in I1/I2: it composes production modules, it does not run the bytes of the built `background.js`. A pass there is evidence for the composed modules, not for the shipped service worker.

Informational only (recorded, not gated): heap, cancel latency, engine load time.

NOT_RUN (each stays NOT_RUN; none is claimed): macOS, real devices, 30 MiB idle, reclamation within 30 s, cancel p95 on a device, the 512 MiB build tier, Gate B accuracy, native versus browser parity, and licence review of the bundled dependencies (blocks release).

## Identity chain and dependency graph

```mermaid
flowchart LR
  subgraph CI["CI (pyright-overlay-build)"]
    E["codebaxEngine.js + typeshed-stdlib.js<br/>built from tag 1.1.415"]
  end
  L["py-engine.lock.json<br/>sha256 + size + reviewedFindings (committed)"]
  subgraph EXT["extension build output"]
    H["WXT build hook<br/>copy only if CODEBAX_PY_ENGINE_DIR set,<br/>sha256 checked first"]
    O["offscreen chunk<br/>one new Worker('/pyWorker.js')"]
    W["pyWorker.js<br/>one importScripts of the two files"]
    P["pyright/codebaxEngine.js<br/>pyright/typeshed-stdlib.js"]
  end
  E -->|"artifact"| H
  L -->|"hash pin"| H
  H --> P
  O -->|"creates"| W
  W -->|"importScripts, literal args"| P
  L -.->|"check-built: engine and typeshed profiles"| P
```

Text description: the engine is built in CI, never committed. The committed lock pins it by hash. The build hook copies it into the output only when asked and only if the hash matches. At run time the offscreen document creates one worker from `pyWorker.js`, which loads exactly the two pinned files. `check-built` re-checks the output against the lock. All arrows are Proposed and NOT_VERIFIED in a browser.

```mermaid
flowchart TD
  A["A: this ADR (docs)"]
  B["B: overlay globalThis fix"]
  C["C: workerEntry"]
  D["D: lock + engine scan"]
  E["E: pyWorker entrypoint + profiles + copy hook"]
  F["F: handler Python branch"]
  G["G: main.ts wiring + offscreen allowance"]
  H["H: SW routing + analyzer key"]
  I1["I1: chrome-e2e py-engine job"]
  I2["I2: chrome-e2e Python fixture"]
  FP{{"founder decision 2026-12-04: Option A"}}
  A --> B
  A --> C
  B --> D
  C --> E
  D --> E
  E --> F
  E --> G
  F --> G
  E --> I1
  FP -.->|"released"| G
  G --> H
  G --> I2
  H --> I2
  I1 --> I2
```

Text description: A precedes everything; B and C are independent of each other; D needs B's result; E needs C and D; F follows E; G needs E and F and was released by the founder decision of 2026-12-04 (decision 10); H and I2 follow G. I1 depends only on E. I2 depends on G, H and I1. The strict-only work (pyWorker, engine and typeshed profiles, lock, build hook) does not wait. The edges are the intended merge order, not a claim that each is technically blocking.

## PR sequence

| PR | Content | Depends on | Status |
|---|---|---|---|
| A | This ADR plus pointers in the ADR-0002 and ADR-0003 addenda (docs only) | none | this PR |
| B | Overlay build: record the PR #133 result (`globalThis: true` did not remove the helper) and any rebuild and new hashes | A | Proposed |
| C | `workerEntry` / `startPyWorker` (worker-side wiring, unit tested) | A | Implemented (merged as #134); browser behaviour NOT_VERIFIED |
| D | `py-engine.lock.json`, engine and typeshed scan, `reviewedFindings` | B | Proposed |
| E | `entrypoints/pyWorker.ts`, per-file lint profiles, build copy hook, `check-built` INCLUDED / NOT_INCLUDED / FAIL. The offscreen-profile part (the allowance) was released by the founder decision of 2026-12-04 and is implemented in PR G; the pyWorker, engine and typeshed profiles and the hook did not wait | C, D | Implemented except the offscreen allowance (PR G) |
| F | Offscreen handler Python branch (`python?: Pick<PyAnalyzer, "analyze" \| "cancel">`) | E | Implemented (merged as #135); browser behaviour NOT_VERIFIED |
| G | `main.ts` wiring (`createPyAnalyzer`, `new Worker("/pyWorker.js")`), `offscreen-py-worker-construct` allowance, reachability tests | E, F, founder decision 2026-12-04 | This PR (CIB-29 PR G), Implemented at merge; browser behaviour NOT_VERIFIED |
| H | Service worker routing, `PY_ANALYZER` (hash-bearing version; `PY_OVERLAY_ENGINE` in `workerSide.ts` is the bare `1.1.415`, reconcile here), `PY_OPTIONS_TAG`, a Python config set for `configFingerprint` and `snapshotKeyFor` (both TypeScript-specific today), shard-key tests | G (merge after G; WAITS transitively) | Proposed |
| I1 | `chrome-e2e`: py-engine build job, `CODEBAX_REQUIRE_PY_ENGINE=1` build | E | Proposed |
| I2 | `chrome-e2e`: Python fixture and the assertions in decision 11 | G, H, I1 (WAITS transitively) | Proposed |

## Risks

| Risk | Label |
|---|---|
| Default MV3 CSP lets a dedicated worker load `chrome-extension://<id>/pyWorker.js` without a `worker-src` key or a WAR entry | Proposed, NOT_VERIFIED until PR I2 |
| `importScripts` of the two packaged files works from the worker under that CSP | Proposed, NOT_VERIFIED |
| The rspack `Function("return this")` helper is inert (setting `globalThis: true` did not remove it, PR #133) | Enumerated sha-bound exception, NOT_VERIFIED until e2e |
| `SharedArrayBuffer` / `Atomics` code is unreachable in a non-isolated worker | NOT_VERIFIED (the constructor IS exposed in the worker, PR #157; analysis completes, which is not proof of unreachability) |
| The 5 `unicode-escape` findings are inert | Proposed; recorded per item in PR D, NOT_VERIFIED until then |
| The `offscreen-py-worker-construct` allowance cannot be satisfied by any other shape (mutants and negative controls) | Implemented in PR G (shape and honouring tests with mutants, non-vacuity controls); not a security boundary |
| The lint is heuristic (computed names, aliasing); it is defence in depth, not a boundary | Verified limit (ADR-0002 addendum) |
| The CSP gives no network CONTAINMENT. Before E2 no `connect-src` was set (the MV3 default is `script-src 'self';`; it does not include `'wasm-unsafe-eval'`) and five probes reached a local server (E1, measured). Since E2 the manifest sets a `connect-src` allowlist of `codeload.github.com` and `api.github.com`. Residual by design: requests to those two hosts (low-bandwidth exfiltration), DNS and browser-level traffic, WebRTC (outside CSP), and any channel not probed. "No network from the worker" is still NOT claimed | Enforced: the CSP (by the browser, observed in the hosted chrome-e2e job of PR #150). Heuristic: the lint profiles. Identity: the engine hashes. Observed: the finite probe table. Not enforced: everything under "Residual" |
| `NOT_INCLUDED` is never PASS, but nothing enforces it: `main` has no branch protection and the engine gates run only in `chrome-e2e` (path-filtered, not required) | Verified process gap; a required check is a follow-up |
| Per-profile exemption sets leak across profiles (an `importScripts` in the offscreen chunk, a `new Worker` in `pyWorker.js`) | Proposed mitigation: own id sets and the two mutants in decision 5; NOT_RUN |
| Engine and typeshed reload on every Python job (worker terminated per cancel and on document close); cost unmeasured | NOT_RUN |
| Polyfill `.constructor` reads in the engine are classified correctly by the AST scan | NOT_VERIFIED |
| `swHarness` composes production modules, not the `background.js` bytes, so a pass does not prove the shipped service worker | Verified limit (workflow reads) |
| A hash-pinned engine is only as good as the CI build that produced it; reproducibility across machines is not established | NOT_VERIFIED (ADR-0003 addendum: reproducible build DEFERRED) |
| Python and TypeScript shards collide or a wrong-commit shard is served (`snapshotKeyFor` and `configFingerprint` are TypeScript-specific today) | Release-blocking, Proposed mitigation in decision 8, NOT_VERIFIED until PR H tests |
| `PY_JOB_TIMEOUT_MS` is consistent with the service-worker request timeout | Proposed, NOT_VERIFIED |
| Cancel by `terminate()` meets the 250 ms budget on a device | NOT_RUN |
| Memory budgets (30 MiB idle, 512 MiB build tier, 30 s reclamation) | NOT_RUN |
| Native versus browser parity and Gate B accuracy | NOT_RUN |
| Licence of bundled dependencies in the engine and typeshed | NOT_RUN, blocks release |
| The lint allowance changes a gate criterion | Resolved by the founder decision of 2026-12-04 (Option A, one shape); recorded in `../FOUNDER-DECISIONS-2026-12-04.md` row D1 |
| The minified production chunk keeps the exact `new Worker("/pyWorker.js")` shape | NOT_VERIFIED locally (no local build was run); `check-built` in hosted CI is the evidence, and a different shape fails the build |

## Network isolation after E2 (CIB-29, PR #150)

Four different kinds of statement are made here and must not be merged into one claim.
- **Enforced boundary (browser):** the manifest `extension_pages` CSP of decision 4. The browser blocks a request from a service worker, the offscreen document or the Python worker whose `connect-src` (or `font-src`, `script-src`, via `default-src 'none'`) does not allow it. This is the only network boundary; it is an allowlist of two GitHub hosts, not zero network.
- **Static heuristic (lint):** `lintManifest` (exact manifest and CSP equality) and the bundle and AST lint profiles. Name matching, bypassable by obfuscation; they check that the shipped text says what the review expects.
- **Artifact identity:** the engine and typeshed sha256 values in `py-engine.lock.json` and the extension tree hash the hosted job records. They say which bytes ran, not what they do.
- **Observed behaviour:** the hosted `chrome-e2e` job (Chrome 158.0.8127.107; run ids and the exact head are in PR #150) probes a FINITE set of channels from the Python worker, the service worker and the offscreen document against a reachable 127.0.0.1 server, with the resolver rule `MAP * ~NOTFOUND` for everything else. Per probe the job requires zero server hits, a rejection in the context and a CSP signal. A finite negative result cannot show that no other channel exists.

Before and after on the same probes (E1 baseline measured on main before E2, `egress-probe.json` of the E1 run; "after" from the E2 run):

| probe (from the Python worker) | before E2: server hits | after E2 |
|---|---|---|
| fetch, XMLHttpRequest, WebSocket, EventSource | 1 each (LEAK_OBSERVED_GAP) | 0 hits, rejected, CSP signal (connect-src) |
| FontFace | 1 (LEAK_OBSERVED_GAP) | 0 hits, rejected, CSP signal (font-src via default-src) |
| importScripts of a remote URL | 0, CSP signal | 0, CSP signal (script-src) |
| nested `new Worker` of a remote URL | 0, no CSP signal (SecurityError from the same-origin rule) | 0, rejected by the same-origin rule (no CSP signal required) |

Also required in the same run: the same 127.0.0.1 fetch is CSP-blocked in the service worker and in the offscreen document; a host outside the allowlist is CSP-blocked; a fetch to `https://codeload.github.com/__probe` and `https://api.github.com/` from the service worker and from the Python worker is NOT CSP-blocked (it fails with `net::ERR_NAME_NOT_RESOLVED` only because of the resolver rule). The last point is the recorded residual allowlist: the policy permits those two hosts to the worker. A real round trip to GitHub under the new CSP is NOT_VERIFIED in the hosted job (it cannot contact github.com) unless the `benchmarks/mvp1/sw-smoke` or a documented manual run covers it.

Observed detail that shaped the harness: on Chrome 158.0.8127.107 a connect-src-blocked request is not reported on the CDP Network domain at all (no `requestWillBeSent`, no `loadingFailed`); its CSP signals arrive on the Log ("Connecting to ... violates the following Content Security Policy directive") and Audits (`violatedDirective: connect-src`, `kURLViolation`) channels. A blocked request therefore cannot show that the Network channel works, so the harness proves that with allowlisted fetches, which do appear there.

Notes and follow-ups recorded by the E2 review. (L1, follow-up, NOT changed in E2 because it is shipped code) `apps/extension/src/fetcher.ts` `ALLOWED_HOSTS` still lists `github.com` and `raw.githubusercontent.com`, which the CSP now blocks. This fails closed: a redirect to either host yields a network error, not the unexpected-redirect result. An explicit follow-up should align `ALLOWED_HOSTS` with the policy. Resolved by CIB-26: `ALLOWED_HOSTS` is now exactly `codeload.github.com` and `api.github.com`, and a redirect to `github.com` or `raw.githubusercontent.com` yields `off-allowlist`. (I2) `default-src 'none'` with no `'self'` in `connect-src` also blocks any future fetch of the extension's own URLs (for example `fetch(chrome.runtime.getURL(...))`) from extension pages, the offscreen document and workers; such a feature needs a reviewed policy change and a matching lint and probe update.

Residual, unenforced: low-bandwidth exfiltration through the two allowed hosts (for example a path or query to `api.github.com`), DNS and other browser-level traffic, WebRTC and other channels not governed by CSP, any channel not in the probe list, and the `wxt dev` build.

## Not changed by this ADR
The PR that added this ADR changed no code, manifest, workflow or lint. PR G (this update) changes the offscreen entry, the offscreen lint profile, `check-built` and tests only: no manifest, permission, CSP, `web_accessible_resources`, workflow, service-worker or analysis-key change. ADR-0002 decision 4 and ADR-0003's PROVISIONAL engine status are unchanged; the pointers added to their addenda only reference this ADR.
