# Hosted real-Chrome verification (CIB-28)

Workflow `.github/workflows/chrome-e2e.yml`, harness `tools/chrome-e2e/`. It runs the BUILT extension of the checked-out head in a real
browser on a GitHub-hosted `ubuntu-24.04` runner: Chrome for Testing (version, URL and sha256 pinned in
`tools/chrome-e2e/chrome-for-testing.json`), headed, under Xvfb, loaded unpacked with `--load-extension`, driven over raw CDP (Node's
built-in WebSocket; no new dependency, no lockfile change).

## What each assertion proves

| Assertion id | Evidence |
|---|---|
| `extension-loaded-in-real-chrome` | the extension's service worker target exists in the browser |
| `offscreen-document-created-via-chrome-offscreen` | `chrome.runtime.getContexts` reports no offscreen document, then one after the production lifecycle created it |
| `analysis-complete-through-real-messaging` | the production SW client and port sent the job to the offscreen handler over `chrome.runtime` messaging, the real TypeScript compiler answered `complete`, and the shards were stored in the real IndexedDB store |
| `definition-positions`, `reference-positions-exact-set` | shards read back from the store and decoded by an independent decoder (`lib.mjs`) match literal (line, token) expectations in `fixture.mjs` for definitions, a shadowed name, cross-file imports and the exact set of occurrences resolving to one declaration (its use sites plus the declaration identifier, which the indexer lists as an occurrence of itself; a shadowing parameter is excluded) |
| `control-eval-and-new-function-blocked` | `eval` and `new Function` raise `EvalError` in the offscreen document and in the service worker |
| `controls-detected-on-every-required-offscreen-channel` | the DOM `securitypolicyviolation` event and `Audits.issueAdded` each saw both controls on the offscreen target; `Console.messageAdded` and `Log.entryAdded` are monitored too and reported in a matrix, but only channels that saw the controls are listed as backing the zero claim. Every channel is checked for violations regardless |
| `no-csp-violation-before-controls`, `no-csp-violation-outside-controls` | zero violations on any target, on any channel, other than the controls |
| `network-channel-*` | positive controls: fetches from the service worker and the offscreen document to the local fixture server are recorded; a fetch to a prohibited name is recorded and classified as prohibited |
| `no-prohibited-network-request-on-any-target` | every request on every attached target is `chrome-extension://<id>`, a blob of it, `data:`/`about:` (not network) or the fixture server on 127.0.0.1 |
| `offscreen-document-closed-after-job` | the lifecycle closes the document when the last lease leaves |

## Worker egress probes (CIB-29, measurement only)

After the network controls the harness creates a dedicated worker from `pyWorker.js` INSIDE the offscreen document (test harness only; the extension has no `new Worker` yet), attaches with wait-for-debugger, and probes from inside it: `fetch`, XHR, WebSocket, EventSource, `FontFace.load()`, a remote `importScripts` and a nested remote `Worker`. Every probe targets its own path on the REACHABLE local 127.0.0.1 server. External hosts cannot be used as evidence: `--host-resolver-rules=MAP * ~NOTFOUND` makes any external fetch fail whatever the CSP says, so "it failed" proves nothing. Each probe is judged by the server's per-path hit count plus CSP signals (`Network.loadingFailed` with `blockedReason: csp`, `Audits.issueAdded`) on the worker target.

- Output: `report.egress`, `report.measuredGaps` and the artifact `egress-probe.json` (per probe: outcome in the worker, server hits, CDP-seen requests, CSP signals, verdict; plus Chrome version, manifest CSP and the policy header Chrome serves with `pyWorker.js`). The job summary prints the table.
- On today's build the `connect-src` and `font-src` probes are EXPECTED to reach the server (the MV3 default policy constrains only `script-src` and `object-src`). That is reported as `MEASURED_GAP`, a baseline showing the probes can detect a leak. It is not a PASS and does not fail the job. `importScripts` and the nested worker are predicted to be stopped already; a hit there is reported as `UNEXPECTED_REACH` (not yet an assertion).
- Assertions only prove the probing worked: `egress-hit-counter-selftest` and `egress-worker-probes-executed`.
- Evidence class: OBSERVED BEHAVIOUR of one Chrome version in one run. It is not an enforced boundary, not a static heuristic and not artifact identity (`provenance.extensionTreeSha256`). A zero-hit result would be a finite negative, never complete containment. Not covered: blob or data workers, `sendBeacon`/navigation, WebTransport, WebRTC, and channels not yet imagined.

## Python worker verification (CIB-29 PR I2): job `chrome-e2e-python`

Workflow `.github/workflows/pyright-overlay-build.yml`, job `chrome-e2e-python` (`needs: build`, `contents: read`, no secrets). It reuses the same-run artifact handoff of `engine-build-gate`: the CI-built engine and typeshed are downloaded as untrusted data, the extension is built with `CODEBAX_PY_ENGINE_DIR` and `CODEBAX_REQUIRE_PY_ENGINE=1` (the build log must say `py engine: INCLUDED`, and the output bytes must equal this run's build-job hashes and the lock), then the harness runs with `PY_VERIFY=1`. `chrome-e2e.yml` is unchanged: it builds without the engine and records the Python items as `NOT_RUN` (`report.python`), outside the assertions. On a `pull_request` the job tests the merge commit; the exact-head evidence is a `workflow_dispatch` run on the branch (`provenance.json` records `githubSha`, `pullRequestHead` and `checkoutHead`). The path filter re-runs the workflow for harness, worker, entrypoint and analyzer changes only.

Nothing here enables Python in the shipped extension. The harness calls the production analysis step and client in the service worker with `language: "python"` (`swHarness.ts`: `analyzePython`, `startPython`, `cancelPython`); the routing switch `PYTHON_ANALYSIS_ENABLED` is read from `swWiring.ts` and must still be `false` (`python-routing-flag-still-false-in-source`). The offscreen handler routes by the request's language, so the real offscreen document and the real `new Worker("/pyWorker.js")` run unchanged. No extension source, manifest, CSP or lint profile is touched.

The fixture is `tools/chrome-e2e/pyFixture.mjs` (three Python files and one non-Python file). Its expectations are literal `(file, line, token)` sites written from Python semantics and ADR-0004, never from engine output, with a unit test pinning their columns (`pyLib.test.mjs`). They mirror the cases `tools/pyright-browser/src/behaviour.ts` already measures under Node, so a browser-only difference is attributable to the browser path.

| Assertion id (all `python-...`) | What it proves |
|---|---|
| `engine-in-built-extension-matches-lock`, `routing-flag-still-false-in-source` | the built extension carries the locked engine and typeshed; the shipped routing is unchanged |
| `worker-constructed-once-from-pyWorker-js-by-the-offscreen-document` | across three sequential analyses exactly one `pyWorker.js` target was attached, by the offscreen session, and none by any other parent |
| `no-csp-violation-during-the-analyses`, `worker-script-served-with-the-manifest-csp` | zero CSP signals while analysing; the policy served with the worker script (when Chrome reports the response, else `NOT_VERIFIED`) |
| `worker-imported-engine-and-typeshed-from-the-extension-origin` | complete verdicts (the worker throws without both engine globals), every observed engine request on the extension origin with status 200 |
| `analysis-complete-through-real-messaging`, `shards-published-for-every-python-file-and-no-other` | the real client, port and offscreen handler returned `complete` and the shards are in the real IndexedDB store, none for the non-Python file |
| `definition-positions`, `stdlib-import-is-external`, `reference-positions-exact-set` | shards decoded independently match the literal expectations (aliases resolve through, a constructor call maps to the class and never to `__init__`, a renamed import resolves, `import os` is external, the exact set of occurrences resolving to the class) |
| `all-string-entry-gap-unchanged` | the `__all__` string entries still have no occurrence: a KNOWN, measured engine gap recorded as a gap, never as support |
| `repeated-analyses-are-byte-identical` | three sequential analyses give identical shard bytes |
| `worker-fetch-to-local-server-csp-blocked` | the E2 control, from inside the production worker: a fetch to the reachable local server is rejected, hits the server zero times and carries a CSP signal |
| `worker-requests-only-extension-origin-or-the-declared-control` | the production worker's own requests are extension-origin, or the declared control |
| `worker-not-cross-origin-isolated`, `no-coop-coep-served-with-extension-documents-or-worker` | `crossOriginIsolated` is false in the worker and no COOP/COEP header is served with the offscreen document or the worker script (`background.js` is in the assertion's filter but is not required, and it was not observed in the latest hosted run; the assertion requires only a non-empty observed set, so the service worker is not covered by this claim). MEASURED, not asserted: the first hosted run observed `typeof SharedArrayBuffer === "function"` in the extension worker, which contradicts ADR-0010's wording (no SharedArrayBuffer). Extension contexts expose the constructor without isolation. The product relies on never sending a SAB-backed view (driver, runner and worker entry refuse non-ArrayBuffer views, unit-tested), which is NOT_VERIFIED in real Chrome here |
| `cancel-job-was-in-flight-in-the-worker`, `cancel-ack-within-250ms`, `cancel-worker-terminated-within-30s`, `cancel-released-without-the-client-forcing-the-document-down`, `cancel-job-ends-cancelled-and-publishes-no-result` | a cancel while the worker is held by the debugger inside the job's message handler: ack from the `client.cancel` call to the `cancel-ack` message (budget 250 ms), the worker target detached (budget 30 s), no forced release, no result, nothing in the store (`cancelled-job-published-nothing-to-the-store`) |
| `worker-respawns-after-cancel-and-answers-correctly` | a fresh worker answers the next job correctly |
| `cancel-while-engine-busy-ack-and-termination` | only when the worker was shown CPU-busy (a CDP evaluate went unanswered for 60 ms) without any debugger; otherwise `NOT_VERIFIED` in `python-evidence.json` |
| `offscreen-document-stays-while-the-lease-is-held`, `offscreen-document-stays-through-cancels-and-respawn`, `worker-released-when-the-offscreen-document-closes` | the lifecycle: one offscreen document while a lease is held, the worker goes with it when it closes |

What is measured but never asserted, in `python-evidence.json`: worker JS heap after a forced GC following each analysis, the heap of a fresh worker after the cancel, the offscreen heap, the wall time of each analysis, and the growth across the three analyses of one worker (indicative only: three runs of a tiny fixture on one hosted runner; nothing in the product disposes the previous Program: this is where that would show). `NOT_VERIFIED`: memory release to the OS after termination, terminating a worker that is busy when the busy check did not catch it, the worker script's served CSP when the response was not observed, network events of the engine `importScripts` when not visible on the worker session, and everything the rest of this document lists (Mac, device performance, the 30 MiB budget, github.com).

The cancel check holds the worker in the debugger so "mid-analysis" is deterministic. That proves cancel and termination of a job in flight; it does not by itself prove that a worker spinning inside the engine can be terminated, which is what the busy check tries and reports. If the debugger-held worker does not terminate, the harness resumes it and records `harnessResumedDebuggerBeforeTermination`: that is a harness artifact, not a product finding.

## Design limits (also written into every `report.json` as `notVerified`)

- The harness runs inside the real service worker and composes the same production modules `swWiring.ts` composes, keeping the lifecycle in a variable so it can hold the offscreen document open for the controls. It does NOT exercise `background.js`'s `handleMessage`, the GitHub API or codeload fetchers, the content script or `lazy.js`: those need github.com, which this job must not contact.
- The snapshot is a small fixture passed to the analyzer. The fixture server only serves the control probes.
- The offscreen JS heap numbers in the report are informational. A hosted Linux runner is NOT acceptance evidence for the 30 MiB budget, Mac behaviour or real-device performance.
- CDP Network covers every attached renderer, worker and service-worker target. Browser-process traffic is not visible to it; it is suppressed by flags and by the resolver rule `MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`.
- `--load-extension` is used (Chrome for Testing keeps it). The userns sandbox is enabled by lifting the AppArmor restriction on the ephemeral VM. If that fails, the assertion `chrome-sandbox-enabled` FAILS the run unless the dispatch input `allow_no_sandbox` is set; `report.chrome.noSandbox` always records the mode.

## CSP coverage, stated precisely

- Offscreen document: the DOM `securitypolicyviolation` event and `Audits.issueAdded` are the two channels that saw both negative controls, so they are the two that back the zero-violation claim. `Console.messageAdded` and `Log.entryAdded` are monitored but carried no CSP messages in Chrome 158 and are reported as not backing it.
- Service worker: `Audits.issueAdded` only. A `securitypolicyviolation` handler can only be added during a worker's initial evaluation, which a debugger-attached harness cannot do, so the DOM channel does not exist for workers.
- Requests and violations that happen BEFORE the harness attaches to a target are not seen (browser-level auto-attach with wait-for-debugger covers documents created after attach; the service worker already runs when attached, though `Audits.enable` and `Runtime.enable` replay what was buffered).

## The exact-set expectation includes the declaration identifier

`reference-positions-exact-set` expects the use sites of `add` AND its declaration identifier `util.ts:1:16`. That is the indexer's documented behaviour, not a value tuned to one run: `apps/extension/src/indexer/ts/indexSnapshot.ts` visits every identifier (line 215, `ts.isIdentifier(node)`), including declaration names, and its unit test `indexSnapshot.test.ts` line 75 is titled "answers declaration sites with themselves" (`expect(r.at("a.ts", 1, "add")).toEqual(def("a.ts", 1, 16))`). The shadowing parameter must stay out of the set.

## Provenance

`provenance.json` records the PR head and base SHAs, the git tree id of `apps/extension`, the sha256 of the packaged extension zip, the Chrome for Testing version and zip sha256, and the run id. `extension-files.sha256` lists every file of the loaded build. Same-tree guard (`provenance.guard`, also `report.guard`): on a `pull_request` the job tests the PR head's own build, so the head and base `apps/extension` tree ids are only RECORDED (`guard: recorded`, `treesEqual` shows whether they match) and a difference is not an error. On a manual `workflow_dispatch` the `base_ref` input names the branch under verification and the guard is ENFORCED (`guard: enforced`): the job fails when `apps/extension`, `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml` differ from that branch, and when `base_ref` is missing. The decision is `guardDecision` in `tools/chrome-e2e/lib.mjs`, unit-tested in `harness.test.mjs`.
