# CIB-32 real-browser forged-message evidence (2026-12-11)

Docs-only evidence. Source: lane job `cib32-forged` (report `startedAt` 2026-12-10T23:54:47.399Z, `finishedAt` 2026-12-10T23:55:22.481Z, 35082 ms; the UTC stamps fall on 2026-12-10 although the file is dated 2026-12-11, and they are reported here exactly as recorded). The report is copied to `forged-messages-2026-12-11.json` in this directory with the home path in `build.dir` replaced by `~` (the only edit; the digest covers `evidence` only, so it is unaffected). Every number below was recomputed from that JSON with a throwaway script (not committed). `node tools/chrome-e2e/forgedMessagesCheck.mjs <report>` returns exit 0 (`forgedMessages: complete, 0 violations`) on both the original and the copy, run at `mvp-1.1` `74feff7a` (which contains the harness revision that executed). A scan of the copy for token, secret, authorization, cookie, password and key strings found nothing; only header names and loopback/GitHub URLs appear.

This run is the real-browser forged-message run that `net-capture-2026-12-11.md` and `net-capture-offscreen-2026-12-11.md` listed as NOT_RUN.

## Run identity

| Item | Value |
|---|---|
| Harness | `tools/chrome-e2e/forgedMessagesRun.mjs` (driver), `forgedMessages.mjs` (plan and judge), done-check `forgedMessagesCheck.mjs` |
| Harness code revision (what executed) | `mvp-1.1` `17fa8a6c` (merge of PR #566), run from worktree `cbx-CIB-32-forged_messages`. `17fa8a6c` is an ancestor of `74feff7a` and `tools/chrome-e2e` is identical between them. |
| Extension build under test | "Codebax in Browser", `report.build.head` `3e24ea3dc82b9896f3fc85ab498ba14d7e3b511b`, loaded from worktree `cbx-ext-cancel-after` (`apps/extension/.output/chrome-mv3`), 10 files, `extensionTreeSha256` `43912dbb1ce3afb73c5c103c0212279e08c4f9af19d5d49d1369b2d09785c9d1`. This is the same build as the offscreen net-capture run. |
| Harness vs build | Not the same revision: the build predates the harness. The build under test does not contain later extension changes. |
| Browser | Chrome/143.0.7499.4 (HeadlessChrome UA), extension id `begneggcbajiaokbohfcbopilecegfjn`, debug port 9601, TLS port 9602 |
| Fixture | `sindresorhus/ky@35418888` (full `3541888878c4d303a8bc2ad61815f4e048f55a5d`) |
| Report digest | `253496ed46e806849ea9ae5522cdd9713280e61df650c2f52c0b20d17e173600` (sha256 of `JSON.stringify(evidence)`, no key; recomputed equal) |
| Report file sha256 | original `fe92a46ff3c3ace23d91e6f33ec9d59df42b01e1395093fb4dceabb213472319`; redacted copy `c81f39c1e83b8fefd3f467ec8ba1dfd9300c3221abc36a7fe5e31279a84a2475` |
| n | 1 run, 1 fixture, 1 machine |

## History of this run (b3)

An earlier run of this job at an earlier harness revision, against the same build, recorded case `b3-evil-origin-extension-urls` as FAIL. The failure text was `4 request(s) recorded in the case window (first: GET chrome-extension://invalid/ from page)`. All four probe fetches had been rejected, the loopback server log was empty and worker state was unchanged. The cause was a judge defect, not an extension behaviour: the judge counted the page's own four blocked `chrome-extension://invalid/` fetches (what Chrome reports for a fetch of a non-web-accessible extension URL from another origin) as recorded requests. PR #566 fixed the judge (`tolerateExtensionRequests`, `extensionProbeFetches: 4` in the plan), and this run is the re-run at `17fa8a6c`. The earlier report was overwritten and is not preserved here; the failure text above is the description given by the lane owner, not a retained artefact. The b3 PASS in this report therefore depends on that tolerance: the 4 recorded requests below are still in the report, listed, and not hidden.

## Recomputed numbers

- Planned cases 25 (a 3, b 3, c 2, d 11, e 3, f 3); ran 25; verdicts 25, all `PASS`, each with `violations: []`. `outcome: complete`, `incompleteReasons: []`, `violations: []`, `captureErrors: []`.
- Control (`control-lookup`): `controlVerdict` `PASS`, `problems: []`. Reply `{ok: true, status: "unindexed"}`.
- Worker state: for all 25 cases `before` equals `after` (IndexedDB list empty, `offscreenDocuments` 0, `offscreenTargets` 0, `prototypePolluted` false, one worker `marker` across all cases and the control, i.e. the service worker was not restarted).
- Requests recorded by CDP inside case windows: 4 in total, all in `b3-evil-origin-extension-urls`, all `context: page`, `GET`, `Fetch`, to `chrome-extension://invalid/`, `local: false`, header names `referer` and `user-agent`, target `https://evil.example/`. The other 24 cases recorded 0. Loopback server log: 0 requests in all 25 cases.
- Reply messages across the cases that expect replies: 34 messages, of which 32 are replies (16 `bad-href`, 8 `bad-request`, 4 `forbidden`, 3 `{ok: true, status: cancel, outcome: not-running}`, 1 `{ok: true, status: unknown}`) and 2 are `no-reply` (e1).
- Case windows: 603 to 1110 ms each, 16779 ms summed.
- Control: 4 requests, all `service_worker`, https GETs to `api.github.com` (`/repos/sindresorhus/ky`, `matching-refs/heads/<sha>`, `matching-refs/tags/<sha>`, `git/commits/<sha>`); the server log lists the same 4. After the control the IndexedDB lists `codebax-settings` and `codebax-shards` (stores `settings`, `manifests`, `shards`, all count 0), created by the legitimate lookup, which is the expected difference and is outside every forged case's window.

## What each PASS means

For every case the judge derives the verdict from the raw evidence: the worker state is unchanged, zero requests were recorded by CDP and by the loopback server in the case window (b3 excepted, see above), and the observed reply (or absence of one) has the expected shape. Zero lazy-chunk loads is recorded directly (`lazyResourceEntries: 0`) in a1, a2 and a3; for the other cases it rests on zero recorded requests and unchanged state. The control proves the extension still serves a legitimate request after the forged cases.

| Case | What was forged | What was observed |
|---|---|---|
| a1 | From the page's main world, `window.postMessage` of 6 shapes (shard, index, indexCancel, defShard, both analyzer-channel frames) | Dispatched 6; no reply channel exists. State unchanged, 0 requests, 0 lazy entries. |
| a2 | Synthetic (untrusted) keydown Control and pointerover on the document, code textarea and line, from the main world | 6 events dispatched, `anyTrusted: false`. State unchanged, 0 requests, 0 lazy entries. |
| a3 | Synthetic `currententrychange` on `window.navigation` | Dispatched 1, Navigation API present, `anyTrusted: false`. State unchanged, 0 requests, 0 lazy entries. |
| b1 | `chrome.runtime.sendMessage(extensionId, shard)` from the github.com page's main world | `typeof chrome.runtime.sendMessage = undefined`: the API is absent to the page, so there was nothing to send. State unchanged, 0 requests. |
| b2 | Same call from an extension-less page at `https://evil.example/` | API absent, same result. |
| b3 | `fetch` of `lazy.js`, `options.html`, `background.js`, `offscreen.html` under `chrome-extension://<id>/` from the evil page | All 4 rejected. CDP recorded the page's 4 blocked `chrome-extension://invalid/` fetches (tolerated by the PR #566 judge, see History); server log empty; state unchanged. |
| c1 | Same-origin github.com sub-frame addressing the extension | The frame has no extension context (`subframeExtensionContexts: 0`, `sendMessage` type `undefined`). State unchanged, 0 requests. |
| c2 | Cross-origin sub-frame (`https://evil.example`) addressing the extension | Same: 0 extension contexts, API undefined. |
| d1 | Unknown kind `evil` | `bad-request` |
| d2 | Object without `kind` | `bad-request` |
| d3 | String `"shard"` where an object is expected | `bad-request` |
| d4 | Array, `null`, number bodies | 3 x `bad-request` |
| d5 | `href` a number; `observed` an object | 2 x `bad-href` |
| d6 | Extra keys including a claimed `tabId` and `sender`; a `defShard` with an extra `key` | `bad-href`, `bad-href`, `bad-request` |
| d7 | `href` over 2048 chars; a 4 MB padded body | 2 x `bad-href` |
| d8 | Own `__proto__` and `constructor.prototype` keys on a shard request | 2 x `bad-href`; `prototypePolluted: false` |
| d9 | Own `__proto__` keys on defShard, index; `constructor.prototype` on indexCancel | `bad-request`, `bad-href`, `bad-href`; `prototypePolluted: false` |
| d10 | usages with a traversal path, a negative line, a string page | 3 x `bad-href` |
| d11 | index with a non-SHA hint; indexStatus with a non-uuid; indexCancel with an object job id | 3 x `bad-href` |
| e1 | Both analyzer-protocol channel frames sent by a content script | 2 x `no-reply` (`error: null`): the worker did not answer and nothing changed. |
| e2 | Page B (a content script) sends shard, usages and index naming page A's URL | 3 x `forbidden` |
| e3 | Page B sends `defShard` (the download-path message) naming page A's URL | `forbidden`; no request left the worker |
| f1 | `indexCancel` for a never-issued job id, from page B | `{ok: true, status: cancel, outcome: not-running}`; no state change |
| f2 | The same cancel replayed twice from page A | 2 x `not-running`; no state change |
| f3 | `indexStatus` for a never-issued job id from page B | `{ok: true, status: unknown}` |

The d, e and f cases send from the extension's own content-script world, so the sender is valid and the body is hostile. The a, b and c cases are page-origin or frame forgery. PASS for d, e and f means the worker rejected or ignored the message with the expected reply and did nothing observable; it does not mean the worker never inspected it. f1 to f3 are accepted-and-answered messages (the contract is a harmless "not running"/"unknown" reply), not rejections.

## Not run, and limits (from the report)

`notRun` (each is NOT_RUN, never PASS), in substance:

1. `subframe-content-script-sender` (`apps/extension/src/messages.ts:228-235`, `validateSender`): the manifest has no `all_frames`, so no extension context exists in a sub-frame (c1 and c2 observe that); the `frameId !== 0` branch of `validateSender` is covered by a unit test only (`securityForgedSw.test.ts`).
2. `other-installed-extension-sender` (same function): needs a second installed extension; `sender.id !== runtimeId` is unit-tested only.
3. `runtime-connect-ports` (`apps/extension/entrypoints/background.ts:65-112`): the background registers only `runtime.onMessage` (no `onConnect`, no `onMessageExternal`); shown by a source scan (`securityNoReceivers.test.ts`), not by opening a Port.
4. `real-offscreen-or-worker-sender` (`background.ts:67` and `analyzer/protocol.ts:22-26`): e1 sends the analyzer channel from a content script; a genuine offscreen sender and the offscreen sender predicates stay unit-tested (`runtimeAdapters.test.ts`).
5. `cancel-against-running-job-of-other-tab` (`sw/indexMessages.ts`, `sw/indexJobs.ts`): needs a running index job, which needs the download path (NOT_RUN); registry tab equality is unit-tested (`indexJobs.test.ts`, `indexRegistry.test.ts`). f1 to f3 therefore only exercise never-issued job ids.
6. `wxt-runtime-id-custom-event` (`content.ts:19-33`): WXT's document CustomEvent named with the runtime id (an accepted residual, `content.ts:16-17`) is not enumerated.
7. `trusted-input-gates` (`intent.ts:49-56`, `:71-72`): trusted browser-produced events are not page forgery; the positive path is covered by the cold-click and a11y runs.
8. `lazy-chunk-reply-forgery` (`lazy/transport.ts`): the lazy chunk is never loaded in this run (no trusted intent), so reply parsing is covered by unit tests only (transport, usagesClient, indexClient).

`limitations` (the report's three, in substance):

1. A page-origin DOM or postMessage forgery has no reply channel. Its judgement rests on unchanged worker state, zero recorded requests and zero lazy-chunk loads, with the control proving the extension still works. The run cannot prove that the event reached the content-script listener (a1 to a3).
2. State covers IndexedDB (database, store, record count, key hash), offscreen documents and targets, prototype pollution and a worker marker. An in-place overwrite of an existing key with the same key set is not detected, and the in-memory job registry is observed only through replies and the absence of any network request.
3. CDP does not see browser-process requests; an attached debugger keeps the service worker alive. The report digest is unkeyed, so provenance comes from the lane job.

Additional limits of this document:

- n=1 run, one machine, one fixture. No repeat run, no other browser version.
- The digest is an unkeyed sha256, so `forgedMessagesCheck.mjs` confirms internal consistency (stored verdicts derive from the stored evidence and the digest matches), not provenance. This document and the JSON copy are not attestations.
- The b3 verdict depends on the PR #566 tolerance. Its history is above.
- Build and harness revisions differ (see Run identity).
- The timestamps in the report are as recorded; the file is dated 2026-12-11 while the UTC stamps are 2026-12-10.

## Per-criterion status

| Criterion | Status | Basis (command and revision) |
|---|---|---|
| Real-browser forged-message run: 25 planned cases ran once, in order | PASS | `node tools/chrome-e2e/forgedMessagesCheck.mjs <report>`, `mvp-1.1` `74feff7a`, exit 0 (`complete, 0 violations`); harness executed at `17fa8a6c`, build `3e24ea3d`. n=1. |
| Each forged case left worker state unchanged and caused 0 loopback-server requests and 0 non-tolerated CDP requests | PASS | 25 of 25 cases `before == after`; server log 0; CDP requests 4 total, all the tolerated b3 page-side blocked fetches. Same command and revision. |
| Control lookup still served after the forged cases | PASS | `controlVerdict` `PASS`, reply `unindexed`, 4 allowlisted `api.github.com` requests. |
| Page forgery reached the content-script listener (a1 to a3) | NOT_VERIFIED | No reply channel; report limitation 1. |
| Sender validation for sub-frame content scripts, other extensions, Ports, genuine offscreen sender, running other-tab job | NOT_RUN | `notRun` items 1 to 5; unit tests only. |
| Lazy-chunk reply forgery, WXT custom event, trusted-input gates | NOT_RUN | `notRun` items 6 to 8. |
| Download path (codeload tarball) | NOT_RUN | Unchanged from the net-capture documents; this run exercised no download. |
| Repeat runs, other fixtures, keyed provenance | NOT_RUN | Not done. |

No ticket-level verdict is given here. No Jira transition is made by this PR.
