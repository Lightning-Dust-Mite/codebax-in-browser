# CIB-32 security audit remainder (2026-12-10)

Evidence for the items `docs/engineering/evidence/RECON-2026-12-09/CIB-32.md` kept open. Base `origin/mvp-1.1` at `63a98fb8`; the new test is on top of it. No browser, build or full suite was run. Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED.

## 1. Vulnerability gate re-run after #458

| Field | Value |
|---|---|
| Revision | `63a98fb85e5082a2efa5710730d81946fd35fcbb` (origin/mvp-1.1, includes #458) |
| Commands | `pnpm audit --json > audit.json`, then `node tools/quality-gates/vulnerabilities.mjs audit.json` (the gate only evaluates a report file; it does not run the audit) |
| Exit status | audit 0; gate 0 |
| Output | report: `advisories: {}`, info/low/moderate/high/critical all 0, 1339 total dependencies (2 prod, 1321 dev, 76 optional); gate: `vulnerability gate: 0 advisories, 0 waived, none blocking` |
| Status | PASS (registry advisory API reachable; no waiver used) |

Not covered: the audit is a point-in-time registry answer; the gate is still not a CI job (protected path, owner action). The `require-like@0.1.2` licence snapshot drift is not addressed here.

## 2. Criteria checkable without a browser

| Criterion | Status | Evidence |
|---|---|---|
| Manifest: exact host list, WAR allow-list, no `<all_urls>` | PASS (existing) | `apps/extension/src/gates/manifest-lint.ts` and `gates.test.ts`; manifest in `wxt.config.ts`: `permissions ["offscreen"]`, `host_permissions ["https://codeload.github.com/*"]`, WAR only `lazy.js` for `https://github.com/*` |
| CSP review (`wasm-unsafe-eval` only if needed) | PASS (static) | `src/gates/extensionPagesCsp.ts`: `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com`; no eval, wasm eval, inline or wildcard. New test "CSP and fetch allowlist agree" asserts this and that connect-src equals `ALLOWED_HOSTS`. Real GitHub round trip under the CSP stays NOT_VERIFIED |
| Only allowlisted hosts (static) | PASS | `fetcher.test.ts` pins `ALLOWED_HOSTS`; new test: no http(s) URL host in shipped sources outside `github.com`, `api.github.com`, `codeload.github.com` |
| No network primitive outside the approved adapters | PASS | new test: global `fetch` called only in `src/fetcher.ts` and `src/githubApi.ts`; no XMLHttpRequest, sendBeacon, WebSocket, EventSource, RTCPeerConnection in shipped sources. Existing: `snapshot/purity.test.ts`, `gates/boundaries.test.ts`, offscreen lint in `manifest-lint.ts` |
| No telemetry code path | PASS (static) | new test: no analytics/telemetry vendor strings (google-analytics, gtag, sentry, mixpanel, segment, posthog, amplitude, plausible, datadog, hotjar, newrelic, bugsnag, logrocket) and no remote `<script src>` in shipped sources. Source scan only; it proves no known vendor string, not absence of every exfiltration path |
| Forged messages (unit) | PASS (existing) | `securityForgedSw.test.ts` (service worker). Offscreen and content-script contexts not separately listed: NOT_VERIFIED. `securityNoReceivers.test.ts` and `surfaceXss.test.ts` do not exist at this revision under those names |
| XSS fixtures | PASS (existing, unit) | `renderSinks.test.ts`, `lazy/panelHostXss.test.ts` |
| Built output scan (remote script/analytics) | NOT_RUN | no build was produced here; `check-built` gate scans the built output in CI |

New test: `apps/extension/src/securityNetworkStatic.test.ts` (6 tests).

Commands (cwd `apps/extension`, after `pnpm install --frozen-lockfile`): `npx vitest run src/securityNetworkStatic.test.ts src/securityForgedSw.test.ts src/renderSinks.test.ts src/gates/boundaries.test.ts src/fetcher.test.ts src/snapshot/purity.test.ts` exit 0, 6 files, 441 tests passed; `pnpm typecheck` exit 0; `npx biome check --error-on-warnings` on the new file clean.

## 3. Needs a real Chrome network capture: NOT_RUN

Idle = zero requests and analyzer context = zero requests. Smallest harness step: load the built extension (`pnpm build`) in a clean Chrome profile, open a GitHub repo page without triggering any intent, and record DevTools / CDP `Network` events for the service worker, offscreen document and content script for a fixed idle window (for example 60 s); assert zero extension-initiated requests. Then trigger one lookup and assert every request host is in the allowlist and the offscreen/analyzer target made none. This needs the browser harness and was not run.

## 4. Allow-list discrepancy

The coordinator's brief says the Jira allow-list text lists four hosts. In the CIB-32 description and its four comments read on 2026-12-10, no four-host list appears (the description says only "exact host list"; comment 31489 states `offscreen` + `https://codeload.github.com/*`; comment 31711 says "two GitHub hosts"). Code has two network hosts: `fetcher.ts` `ALLOWED_HOSTS` = `api.github.com`, `codeload.github.com`, and CSP `connect-src` the same two. Note also that `host_permissions` holds only `codeload.github.com` (ADR-0002); `api.github.com` is reachable by CSP and fetcher allowlist without a host permission (see the PARTIAL smoke note in `githubApi.ts`). If a four-host list exists elsewhere (threat model or another ticket), it is a documentation mismatch to be resolved by the owner; no code was changed.
