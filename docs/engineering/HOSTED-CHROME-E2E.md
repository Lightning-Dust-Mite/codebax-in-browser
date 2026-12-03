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

## Design limits (also written into every `report.json` as `notVerified`)

- The harness runs inside the real service worker and composes the same production modules `swWiring.ts` composes, keeping the lifecycle in a variable so it can hold the offscreen document open for the controls. It does NOT exercise `background.js`'s `handleMessage`, the GitHub API or codeload fetchers, the content script or `lazy.js`: those need github.com, which this job must not contact.
- The snapshot is a small fixture passed to the analyzer. The fixture server only serves the control probes.
- The offscreen JS heap numbers in the report are informational. A hosted Linux runner is NOT acceptance evidence for the 30 MiB budget, Mac behaviour or real-device performance.
- CDP Network covers every attached renderer, worker and service-worker target. Browser-process traffic is not visible to it; it is suppressed by flags and by the resolver rule `MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`.
- `--load-extension` is used (Chrome for Testing keeps it). The userns sandbox is enabled when the runner allows it; otherwise the report records `noSandbox: true`.

## Provenance

`provenance.json` records the PR head and base SHAs, the git tree id of `apps/extension`, the sha256 of the packaged extension zip, the Chrome for Testing version and zip sha256, and the run id. `extension-files.sha256` lists every file of the loaded build. The job refuses to run when its branch changes the extension, `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml` relative to the PR base, so a PR stacked on the reviewed head reports on that head's extension byte for byte.
