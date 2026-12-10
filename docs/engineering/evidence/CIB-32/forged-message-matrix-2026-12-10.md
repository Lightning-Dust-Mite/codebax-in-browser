# CIB-32 forged-message and XSS coverage matrix (2026-12-10)

Closes the unit-level part of the item `security-audit-remainder-2026-12-10.md` and `RECON-2026-12-09/CIB-32.md` left as NOT_VERIFIED: forged-message coverage for contexts other than the service worker, and XSS fixtures for every rendering surface. Base `origin/mvp-1.1` merged to `0464511c` (includes #497: the offscreen handler answers `unsupported-language` before any lib decode). No browser, build or full suite was run. Real-browser forged-message behaviour stays NOT_RUN (Jira 32163). `validateSender` (`src/messages.ts`) and the analyzer sender predicates (`src/analyzer/protocol.ts`) are not protected paths. No defect was found: no forged message was accepted.

## Receiving contexts and who checks the sender

| Context | Receives messages? | Sender check | Test |
|---|---|---|---|
| Service worker (`entrypoints/background.ts`) | yes: control plane (defShard, shard, usages, index, indexStatus, indexCancel) and analyzer replies | `validateSender` (id, top frame, tab present, github.com origin, href equals sender URL); index status/cancel: `jobTab` (same id, frame, origin); analyzer replies: `senderIsOffscreen` | `securityForgedSw.test.ts`, `messages.test.ts`, `securityForgedContexts.test.ts` (new), `runtimeAdapters.test.ts` |
| Offscreen document (`entrypoints/offscreen/main.ts`) | yes: analyze, cancel, wire frames | `senderIsServiceWorker` (id, no tab, exact script URL) in the port and again in the handler | `runtimeAdapters.test.ts`, `offscreenHandler.test.ts`, `securityForgedContexts.test.ts` (new, entrypoint level) |
| Content script | no receiver | none needed | `securityNoReceivers.test.ts` (ported from mvp-1.0 `571eec6b`) |
| Lazy chunk (content-script world) | no receiver | none needed | same |
| Options page | no receiver | none needed | same |
| Popup | does not exist | | same |
| Dedicated workers (py/analyzer) | parent channel only, not an extension messaging context | parent id | `workerPort.test.ts` |
| Web page `postMessage` | no `window` message listener anywhere in content/lazy/options (a page cannot reach any extension code that way) | | `securityNoReceivers.test.ts` |
| `externally_connectable` (other extension or web page) | manifest declares none, no static content script, no native messaging (the predicate is also run on manifests that do contain `externally_connectable`, a content script or `nativeMessaging`, and flags them); the service worker registers only `onMessage` and `tabs.onRemoved` | | `securityForgedContexts.test.ts` (new, chrome, edge, firefox), `securityForgedSw.test.ts` ("registers no external, connect or other listener") |

## Matrix: message type x receiving context x forged sender

Forged senders: A another extension id, B missing or empty sender id, C content-script tab with the right id where no tab is allowed, D tab absent where one is required (extension page), E content-script origin spoof (service-worker URL, or github URL, from a tab), F web page or no identity, G URL lookalike (query, fragment, `startsWith`, host suffix, userinfo, downgraded scheme, sibling subdomain), H subframe or no frame id, I own offscreen or own service worker, J other github page than the request names.

| Message type | Context | Forgeries asserted refused | Where |
|---|---|---|---|
| defShard, shard, usages, index | service worker | A B D E(github host lookalikes) G H I J | `securityForgedSw.test.ts` (pre-existing) |
| indexStatus, indexCancel | service worker | A B D G H I (J excluded: the job is bound to the tab, cross-tab case covered) | same |
| unknown kind, array, null, string | service worker | all of the above, `bad-request` or `forbidden`, no data, no network | same |
| analyze, cancel, result, progress, error, cancel-ack, wire frame, bare wire or analyzer envelope with bad version | service worker control plane | A B C(tab with offscreen URL) F H, listener returns false, no reply, no fetch | `securityForgedContexts.test.ts` (new) |
| result, progress, error, wire frames | service worker analyzer port | C A B I F G (lookalike url) | `runtimeAdapters.test.ts` (pre-existing) |
| analyze (typescript, python), cancel, cancel-ack | offscreen document, real entrypoint | 13 forgeries A B C(3 variants) E F G(query, fragment) D I and empty id: no reply, libs not decoded, no `Worker` created. Positive control: a typescript analyze from the real service worker is answered and decodes the libs, so the zero-decode claim is not vacuous |
| analyze (unsupported language `cobol`) | offscreen document, real entrypoint | same 13 forgeries: no reply. Since #497 this language is answered before any decode, so for this row only the no-reply claim is made, not the no-decode claim. Explicit control: from the real service worker it is answered `unsupported-language` with no decode and no worker | `securityForgedContexts.test.ts` (new) |
| analyze, cancel | offscreen port and handler | A B C F I G | `runtimeAdapters.test.ts`, `offscreenHandler.test.ts` (pre-existing) |
| frame spliced into a real message | offscreen document | forged tail does not complete or corrupt the real message | `securityForgedContexts.test.ts` (new) |
| any | content script, lazy chunk, options | no receiver registered (AST scan with negative controls) | `securityNoReceivers.test.ts` |
| empty runtime id with empty or undefined sender id | `validateSender`, `senderIsServiceWorker`, `senderIsOffscreen` | refused | `securityForgedContexts.test.ts` (new; found by mutation, see below) |

## XSS fixtures (rendering surfaces)

Render-sink AST scan of all shipped sources: `renderSinks.test.ts` (pre-existing). Behavioural fixtures:

| Surface | File | Payload corpus |
|---|---|---|
| usages panel | `lazy/panelHostXss.test.ts` (pre-existing) | script, img onerror, svg onload, attribute breakout, javascript:, iframe srcdoc, entities, RLO |
| click-path notice (every kind), unindexed offer label, back chip, `setText` | `lazy/surfaceXss.test.ts` (ported from mvp-1.0, #439) | script, img, svg, javascript:, entities, RLO, control chars, 200 KB strings |
| options page (sha, host, config fingerprint, analyzer id and version) | `options/viewXssCorpus.test.ts` (new) | 18 payloads: script, img onerror, svg onload, javascript:, data:, double and single quote breakouts, tag-closing breakout, template-literal and mustache text, entities, RLO and isolates, zero-width and BOM, control chars, unpaired surrogate, fullwidth lookalike brackets, two 300 KB strings; asserts the element sequence equals the benign baseline, no handler or URL attribute, nothing evaluated |
| indexing view | same file (new) | No hostile data reaches the DOM as markup by construction: `phase` and `status` only select fixed strings, and the one caller string, `label`, is an `aria-label` attribute value. The test asserts the label stays an attribute, the visible text is the fixed text, and no element is added. Mutation proof of the sink check: changing the label to `innerHTML` turns `viewXssCorpus.test.ts` and `indexProgressView.test.ts` red |
| stale chip | fixed text only, no repository-derived string | n/a |

## Mutation checks (own runs, not committed)

Each mutation was applied alone to the source, the focused files were run, then the file was restored. 26 mutations: 24 killed. Two survived and were closed with new tests in `securityForgedContexts.test.ts` (then re-run: both KILLED). One is an equivalent mutant: dropping `typeof sender.url !== "string"` in `validateSender` still refuses, because `new URL(undefined)` throws inside `withoutHash` and the result is `null`.

| Mutation | Result |
|---|---|
| validateSender: drop id, frameId, tab, origin check; origin `endsWith`; drop href equality; no hash strip | killed |
| validateSender: drop empty runtime id guard | survived, then killed by the new empty-id test |
| validateSender: drop url type check | equivalent mutant (see above) |
| senderIsServiceWorker: drop tab, drop id, `startsWith` | killed |
| senderIsServiceWorker: drop empty runtime id guard | survived, then killed by the new empty-id test |
| senderIsOffscreen: drop tab, `startsWith` | killed |
| runtimePort `acceptSender` always true; offscreen handler accepts all | killed |
| index job status/cancel: drop id, frame, origin | killed |
| swHandler, shardQuery, usagesQuery: drop the validateSender call | killed |
| background: drop the analyzer-traffic guard | killed (new test) |
| options page: `textContent` replaced with `innerHTML` | killed (new corpus) |
| indexing view: label written with `innerHTML` instead of the aria-label attribute | killed (new corpus and existing view test) |

Commands (cwd `apps/extension`): `npx vitest run src/securityForgedContexts.test.ts src/securityNoReceivers.test.ts src/lazy/surfaceXss.test.ts src/options/viewXssCorpus.test.ts` and the neighbours listed above; `pnpm typecheck`; `npx biome check --error-on-warnings`.

## Not covered

Real-Chrome forged-message behaviour (a real `chrome.runtime` sender object, real `externally_connectable` absence at install time) is NOT_RUN; the fakes model the sender fields the extension reads. The receiver scan is syntactic (an aliased registration is not detected). Dynamic-import and eval aliasing limits of the render-sink scan are as stated in `renderSinks.test.ts`.
