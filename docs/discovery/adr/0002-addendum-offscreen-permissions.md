# ADR-0002 addendum: offscreen permission and codeload host (CIB-32 phase 1)

Status: phase 1 implemented (manifest gate plus inert offscreen document). Authority: founder decision 2026-12-03 (`FOUNDER-DECISIONS-2026-12-03.md` row 2), ADR-0002 decision 4, ADR-0006.

## What changed
- Manifest allows exactly `permissions: ["offscreen"]` and `host_permissions: ["https://codeload.github.com/*"]`. `lintManifest` compares exact lists, so any extra permission, `scripting`, wildcard host, `http://`, `<all_urls>`, other GitHub subdomain (including `api.github.com`; SW smoke showed it works without a host permission) or `web_accessible_resources` fails the build.
- `entrypoints/offscreen/` is an inert skeleton (no analyzer import, no network API, no handlers). It sits in the analyzer zone; `boundaries.ts` accepts only that one HTML document and requires `./relative` scripts, no inline script.
- `lintOffscreenDocument` runs in `check-built.ts`: `offscreen.html` must exist and its scripts must not reference fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon, remote importScripts or remote import(). This is substring lint, not a security control.

## Hardening after review (same PR)
- Top-level manifest key allowlist; `optional_permissions` (any value), `content_security_policy`, `declarative_net_request`, `sandbox`, `side_panel`, `commands` etc. fail the build. `content_scripts[0]` keys are pinned to matches/js/css/run_at (`world`, `all_frames`, `exclude_matches`, `match_origin_as_fallback` rejected).
- `offscreen.html` may contain only html/head/meta/body/title and exactly one local module script (no link, img, iframe, form, base, object, embed, svg, meta refresh).
- Vite's modulepreload polyfill (injects `fetch`) is disabled so the offscreen chunk is network-API free.
- Lint LIMIT: all bundle checks are substring/regex lint on minified output. Obfuscation is not detected: bracket or string-concatenated property names (`globalThis["fe"+"tch"]`, `navigator["send"+"Beacon"]`), aliasing via other bindings, or code assembled at runtime. This is not a security control; see NOT_VERIFIED network capture.

## Not implemented (separate tickets)
Snapshot download, tar extraction, size limits, cancellation, SHA/identity verification, analyzer worker wiring, user-intent trigger.

## NOT_VERIFIED
- Real Chromium offscreen lifecycle (createDocument/closeDocument with the built extension, reason WORKERS, reclamation per ADR-0002 V2).
- 200 response from a real `codeload.github.com` tarball fetch from an extension context with only this host permission.
- CSP lint under the real MV3 CSP (`script-src 'self'`, wasm-unsafe-eval needs); only a static inline-script check exists.
- Network-capture evidence that the analyzer worker/offscreen document issue no requests (design: Chromium with CDP `Network` capture, expected requests limited to the SW's codeload fetch; to be built with the download ticket).
- That WXT emits no `web_accessible_resources` for the offscreen page in every build mode (checked by the manifest lint on each build; `wxt dev` not exercised).

## Reference: lazy byte delivery decision (founder packet B, 2026-12-03)
True lazy byte delivery is approved with conditions (`../FOUNDER-DECISIONS-2026-12-03b.md` B2): packaged chunks, a narrowly scoped `web_accessible_resources` allowlist, `use_dynamic_url` where supported, supported GitHub origins only, no `scripting` permission without further founder authorization. This addendum's manifest gate is unchanged; the allowlist is not yet authorized in `lintManifest` and the mechanism is not implemented (NOT_RUN).
