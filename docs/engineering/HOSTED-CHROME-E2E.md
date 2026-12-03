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
