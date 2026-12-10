# CIB-14: Chrome Web Store policy note (store-policy notes acceptance item)

Status: **Proposed** discovery note. Date: 2026-12-10. Base: `origin/mvp-1.1` `0464511c`. Jira: CIB-14 (acceptance: "measured results, recommended execution topology, store-policy notes"). Related: ADR-0002, `adr/0002-addendum-offscreen-permissions.md`, `browser-support-tiers.md`, `threat-model-draft.md`.

**This note decides nothing, submits nothing and claims no store approval.** No Chrome Web Store (CWS) submission exists. `READY_FOR_RELEASE` is false. Every artefact in section 5 is DRAFT / NOT_SUBMITTED.

## 1. Evidence labels

- **VERIFIED(url, 2026-12-10)**: read on 2026-12-10 from the named official page through a summarising fetch tool (so quotes are short and a page may have been paraphrased; re-read before any submission).
- **VERIFIED(repo)**: read from this repository at the base above.
- **NOT_VERIFIED**: not read from a primary source in this task. Not a claim.

## 2. What the store requires (official sources)

| # | Claim | Label |
|---|---|---|
| P1 | MV3 logic must be self-contained: "the full functionality of an extension must be easily discernible from its submitted code"; external resources may supply data but must not contain logic; loading a `<script>` from outside the package is a violation. If reviewers cannot determine the functionality, the submission may be rejected or removed. | VERIFIED(https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements, 2026-12-10) |
| P2 | `eval()` or other mechanisms that execute a string fetched from a remote source violate the policy; only the Debugger API and User Scripts API are exempt. Sandboxed pages are exempt from the remote-code restriction but must stay analyzable. | VERIFIED(same page) |
| P3 | That page makes **no statement about WebAssembly**. Whether bundled wasm is treated specially by review is therefore NOT_VERIFIED. | VERIFIED(absence on same page); store treatment NOT_VERIFIED |
| P4 | MV3 `content_security_policy.extension_pages`: `script-src`, `object-src`, `worker-src` may use only `self`, `none`, `wasm-unsafe-eval` (and localhost for unpacked). `eval` and `new Function` are blocked outside sandboxed iframes. Remote JS, including CDN libraries, is not allowed. | VERIFIED(https://developer.chrome.com/docs/extensions/develop/migrate/improve-security, 2026-12-10) |
| P5 | Offscreen API: `reasons` is a fixed enum (`WORKERS` (the document needs to run its own workers; page wording not quoted); others include `DOM_PARSER`, `BLOBS`, `IFRAME_SCRIPTING`, `AUDIO_PLAYBACK`, ...); `justification` is a required developer-written string and Chrome may show it to the user; one offscreen document per installed extension; only the `runtime` extension API is available inside it; the URL must be a static bundled HTML file; only `AUDIO_PLAYBACK` has a lifetime limit (30 s without audio). `createDocument` needs Chrome 109+, `runtime.getContexts` 116+. | VERIFIED(https://developer.chrome.com/docs/extensions/reference/api/offscreen, 2026-12-10) |
| P6 | Permissions policy: "Request access to the narrowest permissions necessary"; where several permissions enable a feature choose the one with least access; do not "future proof" with permissions for later plans. | VERIFIED(https://developer.chrome.com/docs/webstore/program-policies/permissions, 2026-12-10) |
| P7 | Single purpose: "An extension must have a single purpose that is narrow and easy to understand"; unrelated functionality belongs in a separate extension. | VERIFIED(https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines, 2026-12-10) |
| P8 | Review time: most extensions are reviewed "within a few days, but it can take up to a few weeks"; pending more than three weeks is the stated point to contact support. | VERIFIED(https://developer.chrome.com/docs/webstore/review-process, 2026-12-10) |
| P9 | Signals that can lead to closer (in-depth) review: new developers, new extensions, dangerous permission requests, significant code changes. Extra scrutiny for broad host patterns (`<all_urls>`, `https://*/*`, `*://*/*`), sensitive permissions (`tabs`, `downloads`; `cookies`, `webRequest` combined with hosts), large or hard-to-read code. Obfuscated code is not permitted; minified code is allowed but slower to review. | VERIFIED(same page) |
| P10 | Privacy practices tab (Developer Dashboard): single purpose description; a justification field per declared permission; a remote code justification ("No, I am not using remote code" is an option); data-type disclosures and usage certifications (including Limited Use); privacy policy URL. Disclosures should match the privacy policy. | VERIFIED(https://developer.chrome.com/docs/webstore/cws-dashboard-privacy, 2026-12-10) |
| P11 | User data: a privacy policy is required for products that handle user data, including local-only handling; web browsing activity is user data; Limited Use: permissions that collect data may be used only to provide or improve the single purpose, no personalised advertising, humans generally may not read the data; prominent in-product disclosure with consent is required before collecting; data must be sent over a secure connection (HTTPS/WSS), with native messaging to a local program exempt from that rule. | VERIFIED(https://developer.chrome.com/docs/webstore/program-policies/user-data-faq, 2026-12-10) |
| P12 | Whether reading the DOM of github.com pages through a content script counts as "web browsing activity" collection for the disclosure forms, and whether the store accepts "does not collect or transmit user data" for this product, is a store-side interpretation. | NOT_VERIFIED |
| P13 | Firefox (AMO) and Safari review policies. | NOT_VERIFIED (not read; see `browser-support-tiers.md` for the engine/extension facts, which are a separate question). |

## 3. Mapping onto this product (VERIFIED(repo) unless stated)

| Area | Product today | Store implication |
|---|---|---|
| Permissions | `permissions: ["offscreen"]` only; `ALLOWED_PERMISSIONS` in `src/gates/manifest-lint.ts` is exactly `["offscreen"]`; `optional_permissions` and other keys fail the build. | Matches P6. `offscreen` is a low-risk permission by the P9 signals (not in the listed sensitive set; that list is not exhaustive, so NOT_VERIFIED that it triggers no extra review). A justification text is still needed (P10). |
| Host permissions | `https://codeload.github.com/*` only (`ALLOWED_HOST_PERMISSIONS`). Content script matches `https://github.com/*` (`entrypoints/content.ts`) and the web-accessible `lazy.js` is limited to `https://github.com/*` with `use_dynamic_url`. | Not a broad pattern (P9). Content-script matches grant host access to github.com, so the host justification must cover both hosts. In-depth review likelihood is NOT_VERIFIED; the new-developer and new-extension signals apply regardless (P9). |
| Offscreen reason | `OFFSCREEN_REASONS = ["WORKERS"]`, justification "Runs the local code-analysis worker for the current repository. It makes no network request and is closed when the job ends." (`src/analyzer/offscreenLifecycle.ts`). | `WORKERS` is a documented enum value (P5). Whether reviewers accept a code-analysis worker as a fit for `WORKERS` is NOT_VERIFIED. Note P5 "Chrome may show" the justification to the user: keep it accurate. Offscreen has no lifetime limit for `WORKERS`; the product closes it itself. Firefox has no `offscreen` API (Bugzilla 1807830, per `scripts/manifestFor.ts`), so this is a Chromium-only surface. |
| Remote code | None. The analyzer, TypeScript compiler (about 4 MB chunk, ADR-0002 addendum) and the lazy chunk are bundled in the package. The offscreen bundle is AST-linted to contain no `eval`, `Function`, `WebAssembly`, `fetch`, etc. with a few documented exemptions in the compiler's own text (a build lint, "not a security control"). | Consistent with P1/P2. A bundled 4 MB minified compiler matches the P9 "large or hard-to-review code" signal; minified is allowed. Remote-code justification answer would be "No" (P10). |
| CSP | `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com` (`src/gates/extensionPagesCsp.ts`); no `wasm-unsafe-eval`, no `unsafe-eval`. | Allowed values per P4. `api.github.com` is in `connect-src` but not in `host_permissions`; it is a CSP allowlist entry, not a permission. |
| Data | Local-first; fetches repository archives from codeload; no analytics (`threat-model-draft.md`). Privately: private repositories are not supported today (ADR-0021 is the open design). | P11/P12: a privacy policy and a truthful data-type disclosure are still needed; the correct checkbox answers are NOT_VERIFIED and need an owner decision. A future token flow (ADR-0021) would change this (see section 4). |

## 4. Risks if the architecture changes (no decision taken)

| Change | Store-policy implication | Label |
|---|---|---|
| WASM engines (needs `'wasm-unsafe-eval'` in `extension_pages`, e.g. survey item N3) | The token is an allowed MV3 CSP value (P4). The mv3-requirements page is silent on wasm (P3), so review treatment of a bundled wasm engine is unknown; reviewability ("functionality discernible from submitted code", P1) becomes harder for binary blobs; the product's current CSP gate, offscreen AST lint (`WebAssembly` is banned) and ADR-0002 addendum would all need a founder-level change. Wasm must be packaged, never fetched. | Allowed value VERIFIED; review treatment NOT_VERIFIED |
| Native companion with `nativeMessaging` (ADR-0022; that ADR is not in the `mvp-1.1` tree, so its text is NOT_VERIFIED here) | Adds a permission beyond "narrowest" (P6) and needs its own justification; a companion binary lives outside the package, which sits next to P1 ("logic must be in the package") and needs a defensible story that it is a user-installed local program, not remote logic; native messaging is exempt from the secure-transmission rule (P11). Whether `nativeMessaging` triggers in-depth review: NOT_VERIFIED. | Partly VERIFIED, rest NOT_VERIFIED |
| Private-repo tokens (ADR-0021) | Authentication information is user data (P11): privacy policy, prominent disclosure and consent before collection, data-type checkboxes change; possible `storage` permission and `api.github.com` host permission. | VERIFIED (policy); product design is outside this note |
| More host patterns (other forges) | Moves toward the P9 scrutiny list; contradicts the founder decision of 2026-12-03 (ADR-0002) unless changed by the founder. | VERIFIED(repo, P9) |

## 5. Store-submission artefact checklist (all DRAFT, NOT_SUBMITTED)

| Artefact | State | Draft text or note |
|---|---|---|
| Single purpose statement | DRAFT | "Navigate code on github.com (definitions, references, hover) for Python and TypeScript repositories, analysed locally in the browser." |
| Permission justification: `offscreen` | DRAFT | "Hosts one offscreen document that runs the local code-analysis worker (reason WORKERS) for the repository the user is viewing; it makes no network request and is closed when the job ends." |
| Host permission justification: `https://codeload.github.com/*` | DRAFT | "Downloads the public repository archive of the repository the user is viewing so it can be analysed locally. No other host is requested." |
| Content script justification: `https://github.com/*` | DRAFT | "Adds navigation controls to the GitHub code view the user is already looking at." |
| Remote code justification | DRAFT | "No, I am not using remote code." Re-check against section 4 if wasm or a companion is adopted. |
| Privacy practices: data-type disclosures and certifications | NOT_RUN | Owner decision needed (P12). |
| Privacy policy URL and text | NOT_RUN | The website has `security-and-privacy.md`; whether it satisfies P11 is NOT_VERIFIED. |
| Store listing text, screenshots, icons, category | NOT_RUN | |
| Developer account, fee, verification | NOT_RUN | Founder-owned; no purchase made. |
| Submission and review | NOT_SUBMITTED | No store review time is observed for this product (P8 is the documented generic range only). |

## 6. CIB-14 acceptance coverage

"store-policy notes": this document. "least-privilege permissions list": section 3 (VERIFIED(repo)). Measured results and the recommended topology are other items and are not covered here.
