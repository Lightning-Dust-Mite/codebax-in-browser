# ADR-0009: True lazy delivery of the lazy chunk (CIB-29 / CIB-27)

Update 2026-12-06: the founder chose Option A (one deferred lazy chunk) for MVP 1.0, with a CANDIDATE bound of 17920 B gzip that is not applied; see "Decision (2026-12-06, CIB-77)". The header below is otherwise the status at CIB-29. Superseded in part: the lazy budget is now 20480 B gzip (notes of 2026-12-07) and the transport allowance has merged (note of 2026-12-08, CIB-77).

Status: follow-up A IMPLEMENTED and built in CI (CIB-29, PR #103: separate `lazy.js`, exact WAR entry, built-output gates; see "Follow-up A: implemented" below). The load mechanism is still PROPOSED as a browser behaviour (nothing has run in a browser); the WAR allowlist POLICY below is ACCEPTED WITH CONDITIONS under the delegated authority, citing the founder decision of 2026-12-03 "packet B" (durable record: `FOUNDER-DECISIONS-2026-12-03b.md`, section B2; `FOUNDER-DECISIONS-2026-12-03.md` itself lists rows 1-12 only). The status moves to ACCEPTED only on an independent reviewer PASS.

Evidence labels used below: **Implemented** (in the repository at the merge of this PR), **Verified** (observed, with the command or source named), **Proposed** (design, not built), **NOT_VERIFIED** (needs a real browser or a build that was not run).

## Context
ADR-0002 decision 1 gives the always-loaded content script a 5 KiB gzip bootstrap and a lazy chunk (bootstrap + chunk <= 50 KiB gz). Today delivery is only lazily *executed*, not lazily *delivered*: WXT 0.21.5 builds content scripts as a single IIFE (`node_modules/wxt/dist/internal/builders/vite/index.mjs:160`, `formats: ["iife"]`), so the literal `import("../src/lazy/boot")` in `entrypoints/content.ts` is inlined and every byte ships and is parsed with the bootstrap (Verified by source reading; the comment in `content.ts` says the same). `entrypoints/lazy.ts` builds a separate `lazy.js` only so the size gate has an artifact; it is never loaded. The mobile target (<= 30 KiB gz initial JS) and the semantic index later make real byte deferral necessary. Distinction used throughout: **lazy execution** (code present, not run) versus **lazy byte delivery** (bytes not fetched, parsed or held until user intent).

Founder decision (packet B, 2026-12-03): true lazy delivery APPROVED WITH CONDITIONS: prefer separate packaged extension chunks; a narrowly scoped `web_accessible_resources` (WAR) allowlist; `use_dynamic_url` where supported; `matches` restricted to the supported GitHub origins; must not expose credentials or tokens, private source, semantic index contents, privileged endpoints, unnecessary analyzer assets or arbitrary extension resources; no remote executable code; no `scripting` permission (needs further authorization); required verification: threat-model review, browser compatibility checks, manifest validation, forged-message negative tests, resource-exposure tests, CSP validation, actual bundle inspection, real-browser functional verification; bootstrap <= 5 KiB gz and existing desktop budgets preserved; never silently weaken a gate.

## Decision (Proposed)
1. **Separate packaged file, one WAR entry.** The chunk is the already-built unlisted script `lazy.js` (`entrypoints/lazy.ts`, IIFE, self-contained). The manifest gets exactly one WAR entry: `{ "resources": ["lazy.js"], "matches": ["https://github.com/*"], "use_dynamic_url": true }` on Chromium (`chrome-mv3`, the only target built today). No other resource, no wildcard, no `extension_ids`, no `<all_urls>`. `matches` is the same single origin pattern as `content_scripts[0].matches` (the lint derives both from one constant).
2. **Load path.** The bootstrap replaces the inlined literal import by `import(browser.runtime.getURL("/lazy.js"))`, executed in the content script's isolated world after the first user intent (unchanged `createIntentTrigger`). Page-world `<script>` injection is rejected (T2: the page could then observe and tamper with the chunk, and GitHub's `script-src` does not list `chrome-extension:`); `scripting.executeScript` is rejected (`scripting` is not authorized); `fetch` plus `eval`/`new Function` is rejected (remote-code class, and the lint bans it).
3. **Consequences of that path (Proposed, each NOT_VERIFIED in a browser).**
   - `lazy.js` is IIFE output evaluated as a module: it has no exports, so it must start itself (as `entrypoints/lazy.ts` already does by calling `bootChunk()`), and a second `import()` of the same URL is a no-op, which the trigger's existing "load once" behaviour must tolerate. Handing a handle back to the bootstrap, if ever needed, must use the isolated world's own globals, never a DOM event or `postMessage` (page-visible and forgeable).
   - The `import()` specifier is no longer a literal, so `boundaries.ts` cannot trace that one edge. The chunk's own imports remain covered because `entrypoints/lazy.ts` is itself scanned. The content-script lint must therefore allow exactly one non-literal `import()` whose argument is `browser.runtime.getURL("/lazy.js")` (or its minified equivalent) and nothing else (follow-up, see Implementation plan).
   - The chunk must be self-contained: no further `import()` or shared chunk. Octohint's failure (RESULTS.md:72) was a transitive shared chunk (`assets/isArrayLike-....js`) not listed in WAR: "Denying load of chrome-extension://.../assets/....js. Resources must be listed in web_accessible_resources" under `use_dynamic_url: true` on Chromium 143. That also is Verified evidence that, on that Chromium, a content-script dynamic `import()` of a packaged file requires WAR. check-built must fail if `lazy.js` contains any `import(` or `import ` statement.
4. **Other browsers (no support claimed).** WXT omits `use_dynamic_url` for Firefox and Safari targets (`internal/manifest.mjs:287`), consistent with it being a Chromium feature, but we have no evidence of WAR-loaded content-script chunks working in either, so they keep the current inline bootstrap (lazy execution only). The lint is browser-agnostic and has no target gate: it requires the exact entry to carry `use_dynamic_url: true`, so a Firefox or Safari WAR (which WXT emits without that key) fails the lint today, and no Firefox or Safari WAR is possible until the lint and this ADR are changed deliberately. Firefox and Safari behaviour: NOT_VERIFIED (CIB-62 and CIB-61 are the feasibility records).

```mermaid
flowchart LR
  A["github.com page loads"] --> B["content.js bootstrap<br/>about 3.2 KB gz"]
  B -->|"no intent"| C["nothing else fetched"]
  B -->|"first modifier key or pointer over code"| D["import runtime.getURL lazy.js"]
  D --> E["lazy.js from the extension package"]
  E --> F["chunk runs in the isolated world"]
```

What bytes load when (Proposed; NOT_VERIFIED in a browser). The bootstrap is the only extension JS delivered on page load. `lazy.js` is requested only after a user-intent event on a supported file view, from the package, never from the network. The bootstrap size shown (about 3.2 KB gz, 3244 B) is the figure quoted by the coordinator for the current build, not re-measured here.

## Threat model (this decision)
```mermaid
flowchart TB
  subgraph PW["Page world (untrusted: GitHub JS, user content)"]
    P["page scripts"]
  end
  subgraph IW["Isolated world (extension content script)"]
    CS["bootstrap and lazy chunk"]
  end
  subgraph EXT["Extension package"]
    WAR["lazy.js (the only WAR file)"]
    PRIV["background, offscreen, shards, analyzer: NOT exposed"]
  end
  P -.->|"may request the WAR URL if it learns it"| WAR
  CS -->|"import"| WAR
  P -.-x|"no access"| PRIV
```

Trust boundaries (Proposed). The page world is untrusted and can reach `lazy.js` only through the WAR entry; it has no route to the background, the offscreen analyzer, the shard store or any other extension file. The content script in the isolated world is the only importer of the chunk. Dashed lines are things the page may attempt; the crossed edge is denied by the manifest.

Threats and mitigations:
- **T-L1 page reads the chunk.** Any github.com script that learns the URL can fetch `lazy.js` bytes. Mitigation: the chunk is public by construction. It must contain no tokens, no credentials, no repository or private source text, no semantic index or shard data, no analyzer, no endpoint addresses beyond what the manifest already states. Index and snapshot bytes arrive only by extension messaging, never inside the chunk. Enforced by `lintChunk` (no eval, fetch, postMessage, Node modules, TypeScript residue) plus the planned no-`import(` rule and the existing boundary scan; a check-built string scan for credential-like content is a follow-up.
- **T-L2 fingerprinting by extension presence.** Without WAR a page cannot probe the extension. With a static WAR URL, a page that knows the extension id can probe `chrome-extension://<id>/lazy.js`. `use_dynamic_url: true` makes that URL a per-session dynamic id (Chrome docs, fetched 2026-12-03: "only allow resources to be accessed through a dynamic ID", regenerated on browser restart or extension reload), so the static probe fails. Residual: WXT dispatches a document CustomEvent whose name embeds the runtime id on every load and has no opt-out (accepted residual in `content.ts`, T11), so the extension id is already page-visible; the dynamic URL still prevents confirming the file, but the id itself is not hidden. This ADR does not claim fingerprint resistance. Second residual: the dynamic URL itself may be page-observable (resource-timing or PerformanceObserver entries for the content script's `import()` request, or any DOM or event channel that carries the URL); impact is low per T-L1 because the chunk is public by construction, but it would let a page request the chunk for the rest of the session. NOT_VERIFIED, to be checked in the same spike as Q2. Whether `runtime.getURL` returns the dynamic URL under `use_dynamic_url`: the Chrome page does not say; NOT_VERIFIED (Q2).
- **T-L3 forged messages and events.** The chunk has no transport yet (`unavailableClient`) and `lintChunk` forbids `postMessage`, so there is nothing for a page to forge a message to. The only page-influenced input is DOM events: `intent.ts` and `routeWatch.ts` have no `isTrusted` check (Verified by grep), so a page can dispatch synthetic key or pointer events and cause the chunk to load. Impact: loads public bytes earlier than necessary; no privilege gained. Hardening (reject `event.isTrusted === false`) is proposed as a follow-up with its own test, not done here. Forged-message negative tests for the future transport are NOT_RUN (no transport).
- **T-L4 page CSP versus `import()` of a `chrome-extension://` URL.** GitHub's `script-src` observed on 2026-12-03 (`curl -sI https://github.com/Lightning-Dust-Mite/codebax-in-browser`, logged-out) is `github.githubassets.com 'sha256-...'` with `default-src 'none'`, `connect-src` an explicit list without `chrome-extension:`, and `worker-src` limited to github.com asset paths. That blocks page-world `<script src=chrome-extension://...>` and likely page-world `fetch` of the URL, which is helpful but is not relied on as a control (CSP can change, and other origins could be affected). Whether an isolated-world `import()` of the WAR URL is exempt from the page CSP is NOT_VERIFIED; that is the first thing the real-browser spike must establish, because a CSP block would make this mechanism unworkable. Extension pages keep the default MV3 CSP (no `content_security_policy` key, enforced by lint).
- **T-L5 over-exposure by later changes.** A new WAR resource, a wildcard, an added match origin or `extension_ids` silently widens the exposure. Mitigation: exact-allowlist lint (below), so a widening needs a deliberate lint and ADR change.
- **T-L6 remote code.** The chunk is a packaged file; the lint continues to ban `eval`, `new Function`, remote `import()` and network APIs in content bundles.

```mermaid
sequenceDiagram
  participant U as User
  participant B as Bootstrap (isolated world)
  participant X as Extension package
  participant C as lazy.js
  U->>B: first modifier key or pointer over code
  B->>B: runtime.getURL lazy.js
  B->>X: import(url), allowed by WAR for github.com
  X-->>B: lazy.js bytes
  B->>C: evaluate, chunk starts itself
  C-->>U: navigation on click (later tickets)
```

Load sequence (Proposed; NOT_VERIFIED). The chunk is requested once, after intent, through the WAR entry; evaluation starts the chunk itself because the IIFE exports nothing.

## manifest-lint changes
Today `lintManifest` rejects any `web_accessible_resources` (`manifest-lint.ts:87`). Replacement (Implemented in this PR, with tests): the key is on the top-level allowlist; WAR must be **absent or exactly** one entry whose keys are exactly `resources`, `matches`, `use_dynamic_url`, with `resources` equal to `["lazy.js"]`, `matches` equal to the single content-script match pattern `https://github.com/*`, and `use_dynamic_url` strictly `true`. Everything else fails closed: an empty array (still an error: it must be absent or the exact entry), an extra or wildcard resource, an extra match origin, `<all_urls>`, `extension_ids` (any value, including `"*"`), a missing or non-`true` `use_dynamic_url`, a second entry, a string entry (MV2 form). Existing rules are unchanged: `permissions` stays exactly `["offscreen"]` so `scripting` still fails, `host_permissions`, top-level key allowlist, content script shape, `externally_connectable` and CSP rules all remain. "Absent or exact" keeps CI green until the build actually emits the entry; making it required is the follow-up flip (below). The flip to "required and exact" must land together with the `lintChunk` and check-built content checks of `lazy.js` (no `import(`, residue and network rules, listed in WAR), never before them.

## check-built and size changes (Proposed, not implemented here)
When the config emits the WAR: (a) require `lazy.js` to exist and to be listed in the manifest WAR; (b) report bootstrap gz (gated at <= 5 KiB, unchanged) separately from deferred bytes (`lazy.js` gz, gated by the existing 50 KiB bootstrap + chunk budget and by the mobile <= 30 KiB initial target, which then counts only the bootstrap, so the mobile claim becomes measurable per initial JS); (c) the content script must contain no inlined chunk: its gz drops by the chunk size, and a regression test fails if `lazy.js` content reappears in `content.js`; (d) `lazy.js` must contain no `import(`/`import ` statements and passes `lintChunk`; (e) bundle inspection of the real build output replaces the current vacuity note in `size-gate.ts`. None of the existing gates is relaxed.

## Follow-up A: implemented (CIB-29)
Implemented (code in the repository, CI build and gates green on PR #103; Verified = observed in the CI log, not in a browser):
- `wxt.config.ts` declares exactly `{resources:["lazy.js"], matches:["https://github.com/*"], use_dynamic_url:true}`. `entrypoints/content.ts` loads it with `import(/* @vite-ignore */ browser.runtime.getURL("/lazy.js"))` from `createIntentTrigger`'s `loadChunk`. `entrypoints/lazy.ts` is unchanged in behaviour (starts `bootChunk()` itself).
- `untraceableImportProblems(source, rel)` accepts that single non-literal `import()` only in `entrypoints/content.ts`, once; `lintManifest` accepts it in a built content script only in the form `import(<alias>.runtime.getURL("/lazy.js"))`, at most once, and rejects any other `import()` and any static import there.
- `lintChunk` (lazy.js) additionally rejects `import(`, static imports, any URL (allowlist empty), credential-shaped strings and references to private extension files or analyzer assets; `evaluateBuilt` (`src/gates/built-gate.ts`, run by `scripts/check-built.ts`) requires the exact WAR entry, `lazy.js` present and carrying the chunk code, exactly one lazy load in the bootstrap, no chunk code inlined in it, `lazy.js` not a content script, and the budgets below. `warErrors` now REQUIRES the exact entry (the flip), in the same change as these checks.
- `isTrusted` (T-L3 hardening): `intent.ts` and `routeWatch.ts` ignore events whose `isTrusted` is not `true`.

Measured sizes (Verified, CI run on PR #103, `wxt build` with `node scripts/check-built.ts`, gzip level 9):

| File | Raw | Gzip | Budget |
|---|---|---|---|
| `content-scripts/content.js` (bootstrap, loaded on every github.com page) | 5597 B | 2151 B | 5 KiB (unchanged) |
| `lazy.js` (deferred, requested after intent) | 3716 B | 1656 B | 4 KiB (new, about 2.5x headroom) |
| initial JS on page load | | 2151 B | mobile target 30 KiB |
| bootstrap + chunk | | 3807 B | 50 KiB (unchanged) |

The bootstrap was about 3244 B gzip while the chunk was inlined (figure quoted by the coordinator, not re-measured here); it is now 2151 B, so about 1.1 KB gzip of bytes moved out of the page-load path. `manifest.json` is 550 B raw.

```mermaid
flowchart LR
  subgraph Before["Before: chunk inlined"]
    A1["content.js about 3.2 KB gz<br/>bootstrap + chunk bytes"]
  end
  subgraph After["After: chunk delivered lazily"]
    A2["content.js 2151 B gz<br/>page load"] -->|"first user intent"| A3["lazy.js 1656 B gz<br/>from the extension package"]
  end
  Before --> After
```

Before, every github.com page parsed one script of about 3.2 KB gzip that contained the chunk. After, page load carries only the 2151 B bootstrap, and the 1656 B `lazy.js` is requested from the package after the first user intent. Sizes are CI measurements; the request timing is NOT_VERIFIED in a browser.

What the WXT 0.21.5 source says (Verified by reading `node_modules/wxt/dist`, refines the plan above):
- WXT adds a web-accessible-resource entry itself only for content-script CSS with `cssInjectionMode: "ui"` (`internal/manifest.mjs:205`); an unlisted script gets none. The WAR entry must therefore be in `wxt.config.ts`, and WXT passes a user-written MV3 entry through unchanged (it only rejects MV2 string entries, `validateMv3WebAccessibleResources`). `use_dynamic_url` is added by WXT only to its own generated entries, so it is written out explicitly.
- Every entrypoint is built in Vite library mode as its own `iife` (`internal/builders/vite/index.mjs:160`), so `lazy.js` is self-contained with no shared chunk (Q3 partly answered: the output is a single `(function(){...})();` after `iifeAnonymous` strips the `var lazy =` prefix, which is valid as a module body as well). `check-built` still fails if a later change adds an `import(` or static import.
- The unlisted-script wrapper (`virtual/unlisted-script-entrypoint.mjs`) runs `main()` on evaluation, which is what makes the chunk start itself.
- CI showed the non-literal `import()` survives the production build in exactly the form the lint expects (one call, `import(<alias>.runtime.getURL("/lazy.js"))`; `evaluateBuilt` counts it and the build passed), and the build printed no warning about it.

## Implementation plan
1. This PR: ADR plus the exact-allowlist lint and tests (Implemented). T11 in the threat model is amended to point here.
2. Follow-up A (DONE in CIB-29, see above; the browser spike remains follow-up B): spike the load path in `chrome-mv3`: `wxt.config.ts` WAR entry (manifest hook, `use_dynamic_url: true` is also what WXT itself adds for generated WAR on non-Firefox/Safari), `content.ts` `import(browser.runtime.getURL("/lazy.js"))`, the lint rule for the single non-literal `import()`, check-built changes above, then flip WAR from "absent or exact" to "required and exact".
3. Follow-up B: real-browser verification (headed Chromium): WAR load works from the isolated world on a real github.com file page; CSP does not block it; resource-exposure test (page `fetch` of the dynamic and the static URL, of `manifest.json`, `background.js`, `offscreen.html` all fail); `runtime.getURL` returns the dynamic URL; no request for `lazy.js` before intent; synthetic-event behaviour; network capture with zero non-allowlisted requests.
4. Follow-up C: `isTrusted` check on intent events and a credential-pattern scan of `lazy.js` (both DONE in CIB-29, unit-tested; forged-message tests for the future transport remain NOT_RUN, no transport exists).

## What CI can and cannot verify
CI (`.github/workflows/ci.yml`) runs lint, `tsc`, vitest and `pnpm build` (build plus manifest lint plus size gate) with no Playwright or Chromium step (Verified: no match in `.github/`). CI can therefore verify the manifest allowlist, bundle residue lint, size gates and, after follow-up A, that `lazy.js` is a separate file listed in WAR. It cannot verify any browser behaviour.

## Addendum (2026-12-04, ADR-0013): the commit hint is the single DOM-read exception
The lazy chunk (never the bootstrap) may read one value from the page DOM: the commit SHA hint `payload.refInfo.currentOid` of the `react-app.embeddedData` script, with `refInfo.name` and `payload.path` for the self-consistency check, parsed once per route with a byte cap. The hint is untrusted: it can only make the service worker refuse, never select a commit. This does not widen `chrome.*` use: the request is the same single validated shard message with one optional `observed` key. No other DOM text is read. See ADR-0013 section 5. NOT_VERIFIED: nothing is implemented; hint stability across soft navigation is unmeasured.

## Addendum (Containment 2026-12-04): chunk messaging disabled until the lint gate allows it
- **What is disabled:** the chunk's only extension-API reference (the shard request send in `src/lazy/boot.ts`) is replaced by a stub `RuntimePort` whose `sendMessage` rejects. `transport.ts`, the shard client, the outcome kinds and their tests are unchanged. Every shard request therefore ends `unavailable`: Go to Definition is refused, never answered wrongly, and no message leaves the chunk. This is temporary and marked `TEMPORARY CONTAINMENT (CIB-27): re-enable via narrow lintChunk allowance, ADR-0009 T-L3`.
- **Why:** PR #153 merged with `lazy.js` calling the extension runtime messaging API while `lintChunk` still bans every `chrome.`, `browser.` and `.runtime` reference in the chunk (T-L3 above: "no transport yet"), so the built gate failed on main. The relaxation edit of the gate was repeatedly refused by the host permission classifier, so the gate was not weakened and the code was contained instead.
- **Re-enable steps (the integration task):** (1) an operator edit of `src/gates/manifest-lint.ts` adding a narrow allowance for exactly one `chrome.runtime.sendMessage(<identifier>)` call, a general extension-API check run on the source with that text removed, and an error on more than one such call; (2) negative controls and mutation tests in `chunk-gate.test.ts` (second call, two-argument external messaging, literal or object argument, callback, `onMessage`, `connect`, `getURL`, `storage`, `id`, `tabs`, `browser.*`, alias); (3) narrow `RuntimePort.sendMessage` to `ShardRequest` and wire it in `boot.ts`; (4) update T-L3 in this ADR and the threat model (a transport now exists, forged-message tests), plus the founder record row D6; (5) remove the containment guard `src/lazy/containment.test.ts` assertion for the one approved call; (6) real-Chrome verification in a separate harness PR.
- **Owner and trigger:** the operator who may edit `manifest-lint.ts` (the host classifier refused the agent edit five times); trigger: that edit lands.
- **Not cancelled:** Go to Definition and the architecture in T-L3 / the shard-query design are unchanged; only the send is off.
- **Status 2026-12-08: ENDED.** The gate allowance merged in PR #247 and the real send was wired in PR #243 (`src/lazy/boot.ts` calls `chrome.runtime.sendMessage(m)`); see "Note 2026-12-08 (CIB-77)" at the end. The text above stays as the record of the containment.

## Addendum (2026-12-05, CIB-17): content-side timers in the lazy chunk
- **Question:** `apps/extension/src/lazy/transport.ts` says "no timeout: timers are forbidden", while ux-spec 3.2 bounds a loading state at 8 s (CANDIDATE) with a timer.
- **What ADR-0002 says:** nothing forbids a content-side timer. ADR-0002 (runtime topology) says only that the content script is a tiny dormant bootstrap that "does nothing until a supported blob/PR route" and loads the lazy chunk on intent; the one `setTimeout`/`setInterval` ban in ADR-0002 (`0002-addendum-offscreen-permissions.md`, offscreen allowlist ban list) applies to the offscreen document only. The rule that actually governs content-side timers is ux-spec FP-6: no idle work, timers only during an interaction (tooltip dwell, the in-flight request bound of 3.2, bounded restore frames), each cleared on completion, cancel or route leave. No gate (`lintChunk`, `built-gate`) bans a timer in `lazy.js` either. No conflict to escalate.
- **Settled rule (spec, not yet implemented):** the lazy chunk may use exactly ONE timer, armed only while a request is in flight and cleared on reply, cancel, route leave or close (the "no idle work" rule of ux-spec FP-6 and the same shape as the 10 s tip-read deadline of ADR-0013 section 8). No `setInterval`, no polling, no timer while idle.
- **Status of the code comment:** the `transport.ts` header describes TODAY's code (no timer is armed) and is left unchanged on purpose: the lazy chunk has about 2 B of gzip headroom (per the audit and ADR-0012; NOT_VERIFIED, not re-measured; ADR-0013 A5), so no byte of any file in the chunk is touched by this docs change. Whoever adds the 8 s timer owns an ADR-0009 budget note and must reword that comment, since "timers are forbidden" will then be wrong.

## Decision (2026-12-06, CIB-77): Option A, one deferred lazy chunk, for MVP 1.0

Status: **Accepted** as a founder decision of 2026-12-06 (durable record: `../FOUNDER-DECISIONS-2026-12-04.md`, section "Fourth decision packet", item P4-1). It resolves the "second on-demand chunk" comparison that P3-2 required before any budget change. The numeric budget below is a **candidate**, **NOT applied**: this change edits no code, workflow, protected path or size-gate constant, and `LAZY_CHUNK_BUDGET_GZ_BYTES` stays 4096 B until a separate, operation-specific authorization.

### Decision

- **Option A (a single deferred `lazy.js`) is chosen for MVP 1.0.** It supersedes Option B (a small core chunk plus an on-demand `advanced.js`) as the preferred design.
- **Candidate upper bound for the single lazy chunk: 17920 B gzip.** It is subject to (1) verification against the actual hosted build of the real composition and (2) the existing protected-operation authorization for editing the size gate. Neither has happened, so 17920 B is a proposal and not a gate.
- **No eager loading.** A larger budget is not a reason to load the semantic engines or advanced functionality eagerly. Everything beyond the bootstrap stays behind user intent, exactly as before.
- **Preserved unchanged:** the bootstrap budget (5 KiB gz), the dormant-runtime budgets, the 50 KiB bootstrap-plus-deferred aggregate, and the desktop and mobile acceptance criteria (mobile initial JS is the bootstrap only, 30 KiB target).
- **Not reopened without materially new evidence.** B remains a future optimization candidate, to be reconsidered only on measured first-use latency, memory or mobile benefit.

### Alternatives and measured evidence

Measured on hosted CI from the `built file:` log lines of a draft measurement PR (#227, never to be merged; no protected gate edited; every build was red on the budget and WAR gates, as expected for a measurement). Both shapes use the same composition code with inert stubs (the notice view is a stub and `handle.navigate` refuses), so the sizes **under-state** the shipped product. Gzip level 9, bytes.

| | A: single `lazy.js` | B: `lazy.js` core + `advanced.js` |
|---|---|---|
| `lazy.js` gz (raw) | 15369 (44120) | 7237 (18820) |
| `advanced.js` gz (raw) | none | 10055 (27987) |
| deferred total gz | 15369 | 17292 (+1923 over A, +12.5%) |
| `content.js` bootstrap gz | 2151 | 2173 (+22) |
| current `main` for reference | `lazy.js` 9760 raw / 4060 gz | not applicable |
| hosted run | ci 47482103381 at c2f0f5e | ci 47482910677 at fd2859f |

Gate-red messages observed (verbatim): A: `built gate: lazy chunk 15369 B gzip exceeds the 4096 B chunk-only budget` (the only error). B: `manifest lint: build file advanced.js is not covered by any bundle lint and is not declared (scripts, html, svg, wasm, json)`; `built gate: content-scripts/content.js: content script contains an import() other than the lazy chunk getURL import (ADR-0009)`; `built gate: lazy chunk 7237 B gzip exceeds the 4096 B chunk-only budget`; and the pinned WAR literal `["lazy.js"]` (`built-gate.test.ts`, `py-worker-build.test.ts`) failed when the WAR rule was edited.

Budget method (applied here, not yet to any gate): per file, measured gz x 1.15 rounded up to a multiple of 256 B; total, measured sum x 1.10 rounded up to 256 B.
- A: 15369 x 1.15 = 17674.35, rounded up: **17920 B**.
- B (for comparison only): `lazy.js` 8448 B, `advanced.js` 11776 B, deferred total 19200 B (17292 x 1.10 = 19021).
- Both stay far inside the 51200 B bootstrap-plus-deferred ceiling; the bootstrap (2151 B) is far below the 30720 B mobile initial-JS target in both.

An earlier scratch estimate (rolldown 1.3.4 outside the repository build; A 12739, B 14144, duplication +1405 B gz) was 2.0 to 2.6 KB smaller than the hosted measurement. Scratch estimates and hosted measurements differ and the hosted one governs; the estimate is not evidence of the shipped size.

### Trade-offs

| | A | B |
|---|---|---|
| Protected-gate edits | about 3 (the allowance patch, one budget constant) | about 10 (adds the WAR rule, the content `import()` literal, uncovered-file rules, per-file and total budgets, markers, boundaries) |
| Web-accessible files | one | two |
| Cross-chunk handshake | none | a typed handle across the isolated-world boundary (Q3), untested in a browser |
| Duplicated modules | none | route, messages and shard-definition constants duplicated, plus a second WXT wrapper |
| First Find Usages | chunk already loaded | `advanced.js` loads at click time (slower first acknowledgement) |
| Size | 15369 B gz | 17292 B gz |
| First-use cost of the first click | one larger parse (about 15 KB gz) | a smaller first parse (about 7 KB gz); NOT_MEASURED |

The architect's two-sided rule chose B only if all of: (1) B shortens the cold-click p95 by at least 10 ms; (2) the first Find Usages acknowledgement p95 is at most 100 ms; (3) the handle handshake works in Chrome; (4) B's overhead is at most 1.5 KiB gz over A with no new duplicated modules. Condition (4) **FAILS on measurement** (+1923 B is more than 1536 B). Conditions (1) to (3) are **NOT_MEASURED**.

### Limitations (labelled)

- **NOT_VERIFIED / NOT_MEASURED:** parse and compile time, first-use latency, JS heap, dormancy of a second chunk, and the isolated-world handshake, all in a real browser. No real-browser A/B run exists. If one is wanted it needs a measurement-only relaxation of the gates on a draft branch, which needs operation-specific authorization.
- The measured sizes use inert stubs; the real product is larger. The 17920 B figure must be re-derived from the real build before any gate is edited, and a larger real size changes the number, not the choice.
- Reconsider B only if a hosted real-browser A/B run shows the first-use delay of the single chunk matters (a cold click over 100 ms, or intent-to-ready too slow), or a measured memory or mobile benefit appears.

### Protected-operation context

Recorded so the chunk decision is not mistaken for authorization. The narrow runtime messaging (`chrome.runtime.sendMessage` for the validated request), exact-commit `location.assign` cross-file navigation, and a `location.reload` only on a trusted user action were **approved at product-design level** (founder items P2-3 and P3-1). **Host-level authorization of the gate edits is separate and has NOT been granted**; the edit of the protected paths (`apps/extension/src/gates/**`, the containment test, `tools/quality-gates/**`) is pending an operator-reviewed patch (a campaign working document, not in the repository). The size-gate constant is a protected operation too. Until each is authorized, the containment addendum of 2026-12-04 stays in force and Go to Definition is refused, not answered wrongly. Update 2026-12-08: the gate edit was committed and merged in PR #247 (`a2802f2`, 2026-12-06); its description states the protected paths were committed under the operator's native commit approval. No separate authorization record is in the repository. A static call-count restriction is not proof of runtime safety; negative controls and an independent security review remain required.

### Package-size reporting requirement (founder item P4-4)

This is a reporting requirement, not a new numeric budget. For every developer preview and every release candidate, measure and report **separately**, with tool, command, revision and environment (per `../DOC-CONVENTIONS.md`):

1. bootstrap (`content.js`) gzip;
2. the deferred lazy chunk gzip;
3. the Python engine files;
4. the TypeScript engine files;
5. typeshed and analyzer data;
6. the compressed ZIP size;
7. the unpacked install size;
8. runtime memory and loading costs (first-use latency, heap), each as its own number.

Install size is **not** dormant cost and **not** first-use cost: a large engine file that is never loaded on a page does not enter the bootstrap or the dormant budget, and the report must not add the figures together or compare them as one number. Any figure not measured is reported NOT_VERIFIED, never estimated into a total. The existing budgets (bootstrap, dormant, aggregate) are unchanged by this requirement.

## Proposed addendum (not applied): T-L3 transport re-enabled, three approved calls, two-slot timer rule

Status: **PROPOSED** text. It describes the end state once the gate patch and the wiring land and **must not take effect before then**. It supersedes the "Containment 2026-12-04" addendum only when the wiring change merges, and then replaces the "exactly ONE timer" sentence of the CIB-17 addendum. Nothing here is implemented in a browser; real-browser behaviour is NOT_VERIFIED. Several files named below (`lazy/sink.ts`, `lazy/refresh.ts`, `routeWatch.ts`) are the intended homes of the code and are not on `main` today (`navigate.ts`, `transport.ts` and `advancedController.ts` are).

Update 2026-12-08 (CIB-77): the gate patch (PR #247) and the wiring (PR #243) have merged, and `lazy/sink.ts`, `lazy/refresh.ts` and `routeWatch.ts` exist on `mvp-1.0`. Section 1 below now describes the merged state; the "not applied" wording above is the original text. Evidence and remaining gaps: "Note 2026-12-08 (CIB-77)".

### 1. T-L3 (forged messages and events): the transport is re-enabled

- **What changes:** the containment of 2026-12-04 ends. Under Option A the single lazy chunk may contain exactly three call shapes, enforced by `lintChunk(src, allow)` and by `src/lazy/containment.test.ts` (both protected):
  - `chrome.runtime.sendMessage(<identifier>)`: at most one in the whole chunk, in the transport owner file only. It is the chunk's only extension API reference. One argument, a bare identifier; no callback, no extension id, no options.
  - `location.assign(<identifier>)`: at most one, in the core navigation sink file only. It is intended to be reached only through the mint/commit guard (`navigate.ts`) with a same-origin path-and-anchor URL. NOT_VERIFIED until the wiring change, because `navigate.ts` is unwired today (no chunk file imports it).
  - `location.reload()`: at most one, in the Refresh wiring only. It must be a trusted user action, but that condition is **NOT enforced today**: the stale-chip click handler has no `isTrusted` check and its shadow root is open, so page script can click it. REQUIREMENT of the wiring change: the Refresh action (or the chip's handler) rejects `event.isTrusted !== true`, with a test. Until then the trusted-refresh condition does not hold and must not be claimed.
  - Everything else is rejected by the unchanged rules plus two new ones: `location` may only be read (`href`, `hash`, `pathname`, `search`, `origin`, `host`, `hostname`, `protocol`, `port`); no `history`, Navigation API navigation, `pushState`/`replaceState`, `open(`, `.click(`, `.submit(`, `requestSubmit`, or bracket access to those members; and the `chrome`/`browser` globals may appear only inside the one approved send (aliasing such as `const c = chrome` fails). A hosted build whose minified `lazy.js` contains the word `chrome` or `browser` anywhere else (including a bundled helper or string) therefore FAILS CLOSED; the source adapts, not the gate. (Only if Option B is ever revisited: a second chunk would get an allowance of zero for all three shapes and reach the core only through the typed handle.)
- **Threats and mitigations (replaces "there is nothing for a page to forge a message to"):**
  - The page cannot call `chrome.runtime.sendMessage` from the main world, and the chunk runs in the content script's isolated world. The send carries a request validated by the chunk's own builder and the service worker validates the sender on receipt: PARTIALLY_VERIFIED by static read only (`validateSender`: extension id, frameId 0, a tab, github.com origin, and the sender URL equals the request href; the manifest has no `externally_connectable`), with unit tests in `messages.test.ts`; not run in a browser. The service worker, not the chunk, decides which commit is answered. The page-DOM commit hint stays untrusted: it can only make the service worker refuse.
  - Replies are parsed by `parseShardReply` and `parseUsagesReply`; a reply must carry its own `{sha, path}` identity and `binding` is taken from the reply, never from the click-time hint.
  - The chunk registers no `onMessage` listener and no `connect` (rejected by the extension-API rule), so no message can be pushed into it.
  - Page-dispatched synthetic DOM events only cause an earlier load (`isTrusted` rejection is in place for intent and route events); a cross-file navigation requires a trusted gesture (`classifyGesture`) and the one-use mint (`navigate.ts`, unwired: NOT_VERIFIED until wiring). A reload does NOT yet require a trusted gesture (see above).
  - Residual: the allowed shapes are text lint on minified output, not a proof. The minified forms `e=>chrome.runtime.sendMessage(e)`, `e=>location.assign(e)` and `()=>location.reload()` are NOT_VERIFIED on a hosted build; if the minifier emits another shape the gate fails closed and the source adapts, not the gate.
- **Verification still owed (NOT_RUN):** forged-message negative tests against the real service worker handler; the independent security review of the gate patch on its exact head; a real-Chrome run of send, sink and Refresh in a separate harness change.

### 2. Timer rule: from one timer to two slots

The CIB-17 addendum allowed exactly one timer, armed only while a request is in flight. The Find Usages and indexing flows need more, so the rule becomes (as implemented in `src/lazy/advancedController.ts`: `BOUND_MS`, `POLL_MS`, `ACK_MS`):

- **At most two timers exist at any moment, one per slot, and none while idle.** Every timer is created by an injected `Scheduler` (`arm`/`clear`); the chunk reaches no global `setTimeout`/`setInterval`, so tests drive time and the idle-work audit can count armed timers.
- **Usage slot.** Armed only while a lookup request is in flight (the symbol lookup, then each usages page): the 8 s bound (`BOUND_MS = 8000`) that turns a request that never settles into `unavailable`. Cleared on settle, abort, route leave, close or destroy. Requests in this slot are strictly sequential, so it holds one timer.
- **Index slot.** One timer at a time, never two, re-armed by the single running stage:
  - start request in flight: 8 s bound; on expiry the client is destroyed (its best-effort cancel reaches a job that did start) and `unavailable` is shown;
  - a job is held and NO request is in flight: the 500 ms progress poll (`POLL_MS = 500`). This is an explicit relaxation of the one-timer rule (a timer armed while no request is in flight), allowed only while a job is held and cleared when the job completes, fails, is cancelled or abandoned, on route change and on destroy; it is not an idle timer, because idle means no job is held;
  - poll request in flight: the 8 s bound (the poll timer has fired, so the slot is free); expiry counts as a failed poll, and after `MAX_FAILED_POLLS` in a row the poll stops;
  - cancel request in flight: the 250 ms ack expectation (`ACK_MS = 250`), then the rest of the 8 s bound; expiry destroys the client.
- **Forbidden still:** `setInterval`, a timer while idle (no request in flight and no job held), a third concurrent timer, a timer in the bootstrap, and a polling fallback for route changes (WXT's own location watcher stays unused; route watching listens to the Navigation API only).
- **Where it is enforced:** VERIFIED by static read of `advancedController.test.ts` (not run for this document): the fake scheduler records `maxArmed` and the tests assert `maxArmed <= 2` and zero armed timers when idle. RESIDUAL: no gate scans for timers; `lintChunk` does not ban `setTimeout` or `setInterval`, so a timer outside the scheduler would not be caught by lint. A gate for that is a separate packet.
- **Comment to reword with the wiring change:** the `src/lazy/transport.ts` header says "no timeout: timers are forbidden"; the 8 s bound lives in the controllers' slots, so that comment must be reworded when the transport is wired.
- **Not claimed:** the CPU or battery cost of the 500 ms poll on a real device is NOT_MEASURED; the 500 ms value is the controller's constant, kept from the CIB-21 design.

## NOT_VERIFIED / NOT_RUN
- Everything in a real browser: isolated-world `import()` of the WAR URL, page-CSP exemption, `use_dynamic_url` URL semantics, resource exposure, forged DOM events, headed functional run.
- Local build: `wxt build` was NOT_RUN on the author's machine for CIB-29 (heavy admission refused); the build, bundle inspection and sizes above come from CI only. The 3244 B figure for the inlined bootstrap is the coordinator's, not re-measured.
- Built `manifest.json` and `lazy.js` contents were not downloaded or read by the author; the built gates passing on them is the evidence.
- Firefox and Safari behaviour; mobile (<= 30 KiB) measurement; forged-message tests (no transport exists).
  - Update 2026-12-08: a transport now exists. A fixture-page round trip in hosted Chrome is PASS; forged-message tests against the real service-worker handler are still NOT_RUN ("Note 2026-12-08 (CIB-77)").
- Durable record of packet B.

## Open questions
- Q1 (resolved): the durable record of packet B is `docs/discovery/FOUNDER-DECISIONS-2026-12-03b.md` section B2 (Q-9).
- Q2: Under `use_dynamic_url: true`, does `browser.runtime.getURL` in a content script return the dynamic URL, and does `import()` of it pass the WAR check? Octohint's failure (static-id chunk specifiers denied) suggests only getURL-derived URLs can work. Resolve in the spike.
- Q3: Is an IIFE `lazy.js` evaluated via `import()` accepted as a module in the isolated world with WXT's `defineUnlistedScript` wrapper, and are its globals shared with the bootstrap? If not, a custom Vite ES-module chunk build is needed (more config).
- Q4: Does the 50 KiB budget now mean the chunk alone, since it is delivered separately? Kept as bootstrap + chunk (stricter) until decided.

See also: `FOUNDER-DECISIONS-2026-12-04.md`, P3-1 (cross-file navigation design approved at design level; no gate edit authorized) and P3-2 (8192 B gzip as a CANDIDATE lazy-chunk budget; final decision to be documented here). Decided 2026-12-06: Option A, candidate 17920 B gzip, not applied (P4-1, section "Decision (2026-12-06, CIB-77)" above); the 8192 B candidate of P3-2 is superseded as the working candidate by that measured comparison.

## Note 2026-12-07: lazy chunk budget raised to 18432 B gzip

Founder decision (2026-12-07): `LAZY_CHUNK_BUDGET_GZ_BYTES` 17920 -> 18432 B (72 x 256 B, 18 KiB). Option A (one deferred chunk) stands.
- Why: the live-journey fixes (hit-test through GitHub's overlay textarea, a visible placement for the index view and panel, one host with priority, string refusal, retry) cost about +380 B gzip over the 17876 B of #276, and the partial-index lazy slice (ADR-0007 addendum, ADR-0016) is forecast at +100 to +200 B. Eight size-only cuts brought the UX PR from 18258 B to 17973 B; the remaining cuts would have removed safeguards (line-count guard, string-literal refusal) and were not taken.
- Unchanged: bootstrap 5 KiB, the 50 KiB bootstrap + chunk bound, mobile initial JS, dormant-runtime, aggregate, memory and latency budgets.
- Headroom policy: routine optimisation inside the approved budget is delegated. Track headroom and forecast upcoming costs per PR; when a budget is genuinely insufficient, evaluate the whole foreseeable feature scope instead of asking for repeated small increases. If growth becomes material, revisit the multi-chunk alternative (Option B above) with measured performance and maintainability evidence.

## Note 2026-12-07 (second): lazy chunk budget raised to 20480 B gzip, whole-scope

Founder decision (2026-12-07, product-design approval only): `LAZY_CHUNK_BUDGET_GZ_BYTES` 18432 -> 20480 B (80 x 256 B, 20 KiB), sized for the whole foreseeable feature scope. Option A (one deferred chunk) stands.
- Unchanged: bootstrap 5 KiB, the 50 KiB bootstrap + chunk bound, latency and memory budgets.
- Review triggers (an architecture review is opened; the budget does NOT increase automatically): (1) the actual `lazy.js` exceeds 19968 B gzip; (2) a single slice adds more than 500 B gzip.

## Note 2026-12-08 (CIB-77): runtime messaging re-enabled; status of the review, round-trip and record items

Records only; no decision changes. Founder approval of the narrow messaging and the three sinks is the product-design approval of P2-3 and P3-1 (`FOUNDER-DECISIONS-2026-12-04.md`); budget decisions stay as in the two notes above.

- **T-L3 transport: Implemented.** PR #247 (`a2802f2`, merged 2026-12-06) added `LAZY_CHUNK_CALLS = { send: 1, assign: 1, reload: 1 }` to `lintChunk` (`manifest-lint.ts`), with owner pins and negative controls in `chunk-gate.test.ts` and `containment.test.ts`. PR #243 replaced the containment stub in `boot.ts` with `chrome.runtime.sendMessage(m)`. The allowance is three shapes, wider than the "exactly one send" wording of the CIB-77 ticket; the two extra shapes are the founder-approved Option A sinks of section 1 above.
- **Refresh trusted gesture: Implemented** (the gap named in section 1): the stale chip ignores a click with `isTrusted` not exactly `true` (`lazy/surface.ts`, tested in `staleChip.test.ts`) and `boot.ts` requires `navigator.userActivation.isActive` before reloading.
- **Independent exact-head reviews: on record, transcribed** in `security-review-CIB-77-runtime-messaging.md`: PR #247 head `4dee2e1` PASS blocking=0 (after an earlier FAIL at `40b1d0a`), PR #243 head `de58081` PASS blocking=0. A review of the current tip is NOT_VERIFIED.
- **Real-browser round trip: PASS on a fixture page, hosted Chrome for Testing 158**, run 47851149092 on an identical `apps/extension` tree (`docs/engineering/RUNTIME-MESSAGING-ROUNDTRIP-CIB-77.md`). Live github.com is NOT_RUN. The minified `chrome.runtime.sendMessage(e)` shape passes the built gate in CI, which settles the "minified forms NOT_VERIFIED" residual of section 1 for that build.
- **Size:** `lazy.js` 18530 B gzip in CI run 47859668866 (budget 20480 B, review trigger 19968 B); the later headroom is the founder's to track, not changed here.
- **Not met, needs a code change (not made here):** the CIB-77 criterion "the runtime port is narrowed to the shard request type". `RuntimePort.sendMessage(message: unknown)` in `transport.ts` is unchanged, and `boot.ts` also sends usages and index requests (`kind: "index"`, `indexStatus`, `indexCancel`, in `indexClient.ts`) through the same port. The types-only `ChunkPort` and `ChunkRequest` of `port.ts` are imported type-only by `usagesClient.ts` and `handle.ts`, but the shard path in `boot.ts` and `transport.ts` still uses the `unknown`-typed port. Narrowing needs an operator or founder scope decision (shard only, or the `ChunkRequest` union of `port.ts`) and a source change in the lazy chunk; it is open.
- **Still owed (NOT_RUN):** forged-message negative tests against the real service-worker handler; unit tests of `validateSender` exist (`messages.test.ts`) and were not re-run for this note.
- The threat model carries the matching row, "T-L3" below the table.
