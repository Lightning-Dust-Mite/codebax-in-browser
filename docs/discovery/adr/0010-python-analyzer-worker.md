# ADR-0010: Python analyzer worker: delivery, lint profiles, offscreen wiring (CIB-29)

Status: PROPOSED. Nothing in this ADR is implemented by the PR that adds it (documentation only). The status moves to ACCEPTED on an independent reviewer PASS, to IMPLEMENTED when the PRs in "PR sequence" are merged, and to VERIFIED only after the hosted real-Chrome run (PR I1/I2) passes on the exact head. Until that run passes, every browser behaviour below is NOT_VERIFIED.

Evidence labels (per `../DOC-CONVENTIONS.md`): **Implemented** (in the repository at `origin/main` `c61c350`, read in this PR), **Verified** (observed, with the source named), **Proposed** (design, not built), **NOT_VERIFIED** (needs a build or browser run that has not happened), **NOT_RUN** (a measurement nobody has attempted). These sit alongside the result vocabulary PASS / FAIL / BLOCKED / NOT_RUN / DEFERRED / WAIVED / NOT_VERIFIED and never replace it.

Authority: ADR-0002 decision 4 (analysis in an offscreen document, reason `WORKERS`, hosting a bounded worker), ADR-0003 and its engine-selection addendum (Pyright 1.1.415 built from source), founder packet B row B1 (`../FOUNDER-DECISIONS-2026-12-03b.md`) and packet C rows C1 and C4 (`../FOUNDER-DECISIONS-2026-12-03c.md`; C4 lists "real-browser Worker integration", "MV3 CSP" and "analyzer network isolation" as continued scope). Decision level: routine architecture under delegated authority (Level 1), with the caveat in "Decision delegation".

## Context

What exists at `origin/main` `c61c350` (Implemented, read in this PR):
- The Python indexer core is in `apps/extension/src/indexer/py/`: `driver.ts` (`createPyAnalyzer`, injected `createWorker`, one job in flight, deadline, reply cross-check, `cancel(id)` terminates the worker through the runner), `workerRunner.ts`, `workerSide.ts` (`runPyWorkerRequest`, `PY_OVERLAY_ENGINE = { id: "pyright-codebax", version: "1.1.415" }`), `navAdapter.ts`, `vfs.ts`, `indexSnapshot.ts`, `port.ts`. Nothing creates a real `Worker` yet; the driver never does (its header comment says `createWorker` is injected).
- The offscreen document (`entrypoints/offscreen/main.ts`) hosts only the TypeScript handler (`startOffscreenHandler`). It has no Python branch. `OFFSCREEN_REASONS = ["WORKERS"]` (`src/analyzer/offscreenLifecycle.ts:21`).
- `scripts/offscreenAstLint.ts` bans, by syntax node, the names `eval`, `Function`, `Worker` (line 63), `SharedWorker`, `importScripts`, `WebAssembly` and the network names, with two exact reviewed exemptions for the bundled TypeScript compiler (ADR-0002 addendum "Offscreen bundle lint model", founder decision C1). The ban list therefore forbids the very `new Worker` this ADR needs, which is why a lint change is part of the decision.
- `src/gates/boundaries.ts`: `ANALYZER_ZONE = ["src/indexer/ts/", "entrypoints/offscreen/"]` and `NETWORK_BAN_ZONE = [...ANALYZER_ZONE, "src/indexer/py/"]` (lines 13 and 177). `untraceableImportProblems` (line 214) refuses non-literal `import()` except the one lazy-chunk load in `entrypoints/content.ts` (ADR-0009).
- `analysisKey.ts` has `TS_ANALYZER = { id: "codebax-ts", version: "5.9.3" }`; there is no Python analyzer identity yet.
- The engine is not in the extension: it is built by `.github/workflows/pyright-overlay-build.yml` (`build` and `smoke` jobs) into `codebaxEngine.js` and `typeshed-stdlib.js` (see `../py-engine/BUILD-OVERLAY-1.1.415.md`). `ci.yml` builds and tests the extension without it. `chrome-e2e.yml` (job `real-chrome`) builds the extension and runs headed Chrome under Xvfb.

Differences between the approved design and the repository (corrections the author was asked to report):
1. `entrypoints/pyWorker.ts`, `startPyWorker`, a `workerEntry` module, `py-engine.lock.json`, `PY_ANALYZER`, `PY_OPTIONS_TAG`, `PY_JOB_TIMEOUT_MS`, `CODEBAX_PY_ENGINE_DIR` and `CODEBAX_REQUIRE_PY_ENGINE` do not exist in the tree. They are all Proposed names introduced by this ADR. Only `runPyWorkerRequest` exists (in `workerSide.ts`).
2. `createCodebaxEngine` and `codebaxTypeshedStdlib` appear only in documentation and in the overlay workflow, not in extension source. The source-level contract of the two engine globals is therefore what `../py-engine/BUILD-OVERLAY-1.1.415.md` says, and PR C must re-read the built output before relying on it.
3. `workerSide.ts` today pins `PY_OVERLAY_ENGINE.version` to the bare `1.1.415`. The design's analyzer version `1.1.415+<12 hex of the engine sha256>` (decision 8) is a different, hash-bearing value used in cache keys; PR H must reconcile the two (Proposed).
4. The browser CSP claims in this ADR rest on the MV3 default CSP being what the ADR-0002 addendum already states as EXPECTED, not VERIFIED. No real-browser run has covered a Worker yet.
5. The "global rule against committing build output" is an engineering rule of the author's standing contract, not a sentence in a file of this repository that was found; the repository's own record is ADR-0003 addendum "Open (DEFERRED ...): vendoring". It is used below as a reason, labelled accordingly.

## Decision (Proposed; each point NOT_VERIFIED in a browser)

### 1. The Python worker is a classic dedicated worker built from a WXT unlisted script
`entrypoints/pyWorker.ts` builds to `pyWorker.js` (an unlisted script, the same mechanism as `lazy.ts`, ADR-0009). It runs `importScripts("/pyright/codebaxEngine.js", "/pyright/typeshed-stdlib.js")` exactly once, with literal string arguments, and then calls `startPyWorker`, which wires `runPyWorkerRequest` to `onmessage`. `importScripts` of packaged same-origin files is the only way the engine (an IIFE self-library, see rejected alternatives) enters the worker; it is not network access, and the pyWorker lint profile (decision 5) allows exactly that one call.

### 2. One construction site in the offscreen document
The offscreen document creates the worker with exactly one `new Worker("/pyWorker.js")`, in `entrypoints/offscreen/main.ts`, passed as the injected `createWorker` of `createPyAnalyzer`. Pyright never enters the offscreen chunk: the offscreen entry must not reach `workerSide`, `navAdapter`, `indexSnapshot`, `vfs` or `workerEntry`, and the built offscreen chunk must contain neither `createCodebaxEngine` nor `codebaxTypeshedStdlib` (reachability and content tests, decision 5). The worker spawns lazily on the first Python job and dies when the offscreen document closes (decision 7).

### 3. Engine delivery: built in CI, pinned by hash, not committed
- The engine is built in CI by `pyright-overlay-build` (untrusted upstream toolchain stays out of the main job).
- A committed lock `apps/extension/py-engine.lock.json` records `sha256` and `size` of `codebaxEngine.js` and `typeshed-stdlib.js`, plus a `reviewedFindings` multiset with a per-entry justification (decision 5, engine profile).
- The built files are not committed. Vendoring is rejected here and ADR-0003's vendoring item stays DEFERRED, now with an owner: this ADR chooses the CI-built, hash-pinned alternative (the author's rule against committing build output is the reason; see difference 5).
- A WXT build hook copies the two files into `pyright/` of the output only when `CODEBAX_PY_ENGINE_DIR` is set, after checking each against the lock sha256. A mismatch fails the build.
- `check-built` reports one of INCLUDED, NOT_INCLUDED or FAIL. NOT_INCLUDED is reported as is and is never PASS: an engine-less build is a valid build of the TypeScript product, but it carries no Python claim.
- `ci.yml` stays engine-less (reports NOT_INCLUDED). `chrome-e2e` builds the engine in its own job and builds the extension with `CODEBAX_REQUIRE_PY_ENGINE=1`, which turns NOT_INCLUDED into FAIL.

### 4. No manifest change
No `content_security_policy` key (the top-level allowlist in `lintManifest` still rejects it), so the default MV3 `extension_pages` CSP applies (`script-src 'self' 'wasm-unsafe-eval'`, per the ADR-0002 addendum). A dedicated worker falls back to `worker-src`, then `script-src 'self'`; a worker script from `chrome-extension://<id>/pyWorker.js` is therefore expected to load. This is Proposed and NOT_VERIFIED until the e2e run. No new `web_accessible_resources` entry (it stays exactly `lazy.js`, ADR-0009: the worker is created by an extension page, not by a web page, so it needs none; NOT_VERIFIED). No permission change; the offscreen reason is already `WORKERS`.

### 5. Lint: per-file profiles
`offscreenAstLint` is split into per-file profiles. A file is judged by its own profile only; there is no global suppression.

| Profile | File | Rules (all Proposed) |
|---|---|---|
| offscreen | offscreen chunk | Existing compiler exemption ids, plus `offscreen-py-worker-construct`, count exactly 1: a `NewExpression` whose callee is the bare identifier `Worker`, with exactly one argument, the string literal or substitution-free template `"/pyWorker.js"`; no declaration binding named `Worker`. Every other `Worker` identifier, string or member stays an error, including `globalThis.Worker`, `typeof Worker`, aliases, options objects and `new URL` forms. Honoured only when `check-built` confirms `pyWorker.js` exists, is covered, and passes its own profile. |
| pyWorker | `pyWorker.js` | Full ban list, plus exactly one `importScripts` whose arguments are the two pinned literals in order; no static `import`, no `import()`, no compiler exemption markers. |
| engine | `pyright/codebaxEngine.js` | sha256 and size equal the lock; the existing AST scan; the finding multiset equals `lock.reviewedFindings` exactly, each with a justification; findings for network names are zero even if listed in the lock: `fetch`, `XMLHttpRequest`, `WebSocket`, `WebTransport`, `EventSource`, `sendBeacon`, `RTCPeerConnection`, `BroadcastChannel`, `importScripts`, `Image`, `serviceWorker`. |
| typeshed | `pyright/typeshed-stdlib.js` | Treated as data: sha256 equals the lock; parses to exactly one statement `self.codebaxTypeshedStdlib = {string: string, ...}`. |

`uncoveredScriptFiles` covers exactly `pyWorker.js`, `pyright/codebaxEngine.js` and `pyright/typeshed-stdlib.js` as the new script files; anything else still fails. Boundaries: `NETWORK_BAN_ZONE` adds `entrypoints/pyWorker.ts` (it is not added to `ANALYZER_ZONE`, so it gains no `typescript` allowance). A reachability test asserts the offscreen entry cannot reach `workerSide`, `navAdapter`, `indexSnapshot`, `vfs` or `workerEntry`.

What this is and is not: the new allowance is a precisely scoped, identity-bound exemption of the same kind as the existing compiler exemptions (exact shape, exact count, tied to a verified artifact). It is not a relaxation of the ban list. It does not make the lint a security boundary: the same heuristic limits recorded in ADR-0002 addendum (computed names, aliasing through data flow) still apply, and the profile cannot prove what the engine does at runtime.

### 6. CSP, WebAssembly, SharedArrayBuffer (static evidence only)
- No WebAssembly or eval is needed. The engine bundle has 0 hits for `eval(`, `new Function` and `WebAssembly` (Verified from `../py-engine/BUILD-OVERLAY-1.1.415.md`, a substring count on one build; the final lock re-scan in PR D is the evidence of record).
- The constant global probe `return globalThis; try{return this||Function("return this")()}` sits behind a `globalThis` check. Recommended: remove it by setting rspack `output.environment.globalThis: true` in the overlay build (PR B; Proposed, to be confirmed by re-scanning the rebuilt bundle). Fallback if that does not remove it: a sha-bound exemption argued from the source (reached only if `globalThis` is missing, and under a no-eval CSP it throws and falls back), recorded in `reviewedFindings`.
- `SharedArrayBuffer` (6 literal hits) and `Atomics` (2): from the buffer polyfill's `typeof` feature test, the cache manager's usage buffer and the vscode-jsonrpc shared-array cancellation classes (`BUILD-OVERLAY-1.1.415.md` lines 99-100). Reachability is NOT_VERIFIED. The offscreen document is not cross-origin isolated, so `SharedArrayBuffer` should be undefined in the worker. The e2e asserts inside the worker `crossOriginIsolated === false`, `typeof SharedArrayBuffer === "undefined"`, and that analysis completes. That is evidence the shared-array path is not needed, not proof it is unreachable.
- Inspector findings with the manifest applied (`BUILD-OVERLAY-1.1.415.md` line 146): 2 `needs-replacement` are the `process/browser` shim's `setTimeout(fn, 0)` with a function argument (fine under CSP; no string evaluation); 5 `needs-review` are `unicode-escape` findings. PR D records each of the five, by location and context, as inert (benign string content) in the lock justification; this ADR does not pre-judge them beyond the existing build record, which calls them benign strings (NOT_VERIFIED per item until PR D lists them).

### 7. Handler, cancellation, timeouts, network
- The offscreen handler gains an async Python branch injected as `python?: Pick<PyAnalyzer, "analyze" | "cancel">`; absent, a Python job is refused (fail closed).
- `cancel` is `worker.terminate()` through the runner (already how `driver.ts` works). No cooperative cancellation protocol and no SharedArrayBuffer cancellation. The founder budget is cancel acknowledged within 250 ms (packet A row 9); the device measurement is NOT_RUN.
- `PY_JOB_TIMEOUT_MS = 100_000` (Proposed; chosen to sit inside the existing driver deadline mechanism and to stay below the service-worker request timeout; PR F must verify against the actual client timeout and record it).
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
| Vite `new Worker(new URL(...))` | `untraceableImportProblems` refuses the non-literal form; the bundler would also inline or chunk the engine. |
| Module worker importing the engine | The engine is an IIFE self-library; in module strict scope its global assignment does not behave as the lock and the scan assume. |
| Concatenating glue and engine | Needs a byte-prefix identity scheme; two pinned files are simpler to hash and check. |
| Pyright in the offscreen document itself | Cancel acknowledgement budget (250 ms) cannot be met without terminating a worker; Pyright would enter the offscreen chunk and break the lint and size budget. |
| Worker created from the service worker | MV3 service workers cannot create a `Worker`; a sandbox page needs a manifest `sandbox` key, which the manifest lint bans. |
| Idle timers or a runner `release()` | More lifecycle state in an already fragile lifecycle (ADR-0002 V2); document close already reclaims. Revisit only on measured evidence. |

### 10. Decision delegation
The capability (a worker in an offscreen document) is already authorised by ADR-0002 decision 4 (reason `WORKERS`) and founder decisions B1 and C4 ("real-browser Worker integration"). The lint allowance is a precisely scoped, identity-bound exemption consistent with the exemption model founder decision C1 approved; it is not a weakening of the ban list. Founder condition C1 applies to the implementing PR (PR E and G): mutants, negative controls, an independent exact-head review, and actual build inspection plus browser CSP verification before merge. Caveat recorded: if a reviewer reads the new allowance as a change to a security criterion (C1 says only the founder changes those), exactly one founder packet is needed; implementing PRs E and G then wait, and independent PRs continue.

### 11. Verification plan
Hosted `chrome-e2e` Python fixture assertions (PR I1/I2; all NOT_RUN today):
- the worker is a real worker whose script URL is `chrome-extension://<id>/pyWorker.js`;
- zero CSP violations, including a negative control inside the worker (an attempted `eval` or `new Function` is blocked);
- every request from the worker target is the extension itself (no other origin);
- inside the worker `crossOriginIsolated === false` and `typeof SharedArrayBuffer === "undefined"`;
- exact definitions and the reference set, decoded from IndexedDB, equal the fixture expectation;
- the stored shard key carries the analyzer id (`pyright-codebax`);
- cancel is acknowledged and the worker target detaches; the offscreen document then closes.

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
  I["I1/I2: chrome-e2e py-engine job + fixture"]
  A --> B
  A --> C
  B --> D
  C --> E
  D --> E
  E --> F
  E --> G
  F --> G
  G --> H
  G --> I
  H --> I
```

Text description: A precedes everything; B and C are independent of each other; D needs B's rebuilt engine; E needs C and D; F and G follow E (G also needs F's handler branch); H merges only after G; the e2e job and fixture (I1/I2) need the whole chain. The edges are the intended merge order, not a claim that each is technically blocking; PR owners may adjust under the engineering workflow.

## PR sequence

| PR | Content | Depends on | Status |
|---|---|---|---|
| A | This ADR plus pointers in the ADR-0002 and ADR-0003 addenda (docs only) | none | this PR |
| B | Overlay build: `output.environment.globalThis: true`, rebuild, re-scan, record new hashes | A | Proposed |
| C | `workerEntry` / `startPyWorker` (worker-side wiring, unit tested) | A | Proposed |
| D | `py-engine.lock.json`, engine and typeshed scan, `reviewedFindings` | B | Proposed |
| E | `entrypoints/pyWorker.ts`, per-file lint profiles, build copy hook, `check-built` INCLUDED / NOT_INCLUDED / FAIL | C, D | Proposed |
| F | Offscreen handler Python branch (`python?: Pick<PyAnalyzer, "analyze" \| "cancel">`) | E | Proposed |
| G | `main.ts` wiring (`createPyAnalyzer`, `new Worker("/pyWorker.js")`), `offscreen-py-worker-construct` allowance, reachability tests | E, F | Proposed |
| H | Service worker routing, `PY_ANALYZER`, `PY_OPTIONS_TAG`, shard-key tests | G (merge after G) | Proposed |
| I1 | `chrome-e2e`: py-engine build job, `CODEBAX_REQUIRE_PY_ENGINE=1` build | E | Proposed |
| I2 | `chrome-e2e`: Python fixture and the assertions in decision 11 | G, H, I1 | Proposed |

## Risks

| Risk | Label |
|---|---|
| Default MV3 CSP lets a dedicated worker load `chrome-extension://<id>/pyWorker.js` without a `worker-src` key or a WAR entry | Proposed, NOT_VERIFIED until PR I2 |
| `importScripts` of the two packaged files works from the worker under that CSP | Proposed, NOT_VERIFIED |
| rspack `output.environment.globalThis: true` removes the `Function("return this")` probe | Proposed, confirm by re-scan (PR B) |
| `SharedArrayBuffer` / `Atomics` code is unreachable in a non-isolated worker | NOT_VERIFIED (evidence from e2e, not proof) |
| The 5 `unicode-escape` findings are inert | Proposed; recorded per item in PR D, NOT_VERIFIED until then |
| The `offscreen-py-worker-construct` allowance cannot be satisfied by any other shape (mutants and negative controls) | Proposed, required by C1 in PR E/G |
| The lint is heuristic (computed names, aliasing); it is defence in depth, not a boundary | Verified limit (ADR-0002 addendum) |
| A hash-pinned engine is only as good as the CI build that produced it; reproducibility across machines is not established | NOT_VERIFIED (ADR-0003 addendum: reproducible build DEFERRED) |
| Python and TypeScript shards collide or a wrong-commit shard is served | Release-blocking, Proposed mitigation in decision 8, NOT_VERIFIED until PR H tests |
| `PY_JOB_TIMEOUT_MS` is consistent with the service-worker request timeout | Proposed, NOT_VERIFIED |
| Cancel by `terminate()` meets the 250 ms budget on a device | NOT_RUN |
| Memory budgets (30 MiB idle, 512 MiB build tier, 30 s reclamation) | NOT_RUN |
| Native versus browser parity and Gate B accuracy | NOT_RUN |
| Licence of bundled dependencies in the engine and typeshed | NOT_RUN, blocks release |
| A reviewer reads the lint allowance as a security-criteria change | Caveat in decision 10; one founder packet if so |

## Not changed by this ADR
No code, manifest, workflow or lint change. ADR-0002 decision 4 and ADR-0003's PROVISIONAL engine status are unchanged; the pointers added to their addenda only reference this ADR.
