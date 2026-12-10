# CIB-32 follow-up: website advisory remediation (2026-12-10)

Base: origin/mvp-1.1 at 2cbeaf29. Founder delegation (2026-12-10): routine compatible dependency upgrades and security fixes.
Scope: `apps/website` (Docusaurus 3.10.2, ADR-0015). The extension production dependency set is untouched.

## Method

- Before: `pnpm audit --json` on the unmodified lockfile, `pnpm install --frozen-lockfile`.
- Change: four `overrides` entries in `pnpm-workspace.yaml` (pnpm 12 location). `@docusaurus/core` 3.10.2 is already the latest
  3.x release on npm, so no direct patch bump exists; every advisory is transitive, so overrides are the minimal supported fix.
  No advisory was ignored, suppressed or waived; no gate was edited.
- After: `pnpm install`, `pnpm audit`.

## Advisories before and after

| Advisory | Severity | Package (found) | Patched | Dependency path (root cause) | After |
|---|---|---|---|---|---|
| GHSA-5c6j-r48x-rmvq | high | serialize-javascript 6.0.2 | >=7.0.3 | core > bundler > copy-webpack-plugin / css-minimizer-webpack-plugin | 7.1.5, resolved |
| GHSA-qj8w-gfj5-8c6v | moderate | serialize-javascript 6.0.2 | >=7.0.5 | same | resolved |
| GHSA-m5mm-p8h7-m29v | low | serialize-javascript 6.0.2 | >=7.1.3 | same | resolved |
| GHSA-w5hq-g745-h8pq | moderate | uuid 8.3.2 | >=11.1.1 | core > webpack-dev-server > sockjs | 11.1.1, resolved |
| GHSA-5gmw-xhrv-c9v3 | critical | tinypool 1.1.1 | >=2.1.1 | core > tinypool | 2.2.0, resolved |
| GHSA-85c8-ppgw-ccpr | critical | tinypool 1.1.1 | >=2.1.2 | core > tinypool | resolved |
| GHSA-c4gv-fww2-jp3r | high | websocket-driver 0.7.5 | >=0.8.0 | core > webpack-dev-server > sockjs (> faye-websocket) | 0.8.3, resolved |
| GHSA-v36f-rjg3-3v46 | critical | websocket-driver 0.7.5 | >=0.8.0 | same | resolved |
| GHSA-9g4r-f5gq-qjrr | high | websocket-driver 0.7.5 | >=0.8.0 | same | resolved |
| GHSA-7487-9gcw-9w8w | high | websocket-driver 0.7.5 | >=0.8.1 | same | resolved |
| GHSA-v674-7268-hvqh | high | websocket-driver 0.7.5 | >=0.8.1 | same | resolved |
| GHSA-j7r2-xppq-m353 | high | websocket-driver 0.7.5 | >=0.8.2 | same | resolved |
| GHSA-mxfr-rg9v-vp3c | high | websocket-driver 0.7.5 | >=0.8.3 | same | resolved |
| GHSA-pgmr-8h6h-x8vv | high | websocket-driver 0.7.5 | >=0.8.3 | same | resolved |

Totals: before 14 advisories (3 critical, 8 high, 2 moderate, 1 low); after `pnpm audit`: "No known vulnerabilities found".
Unresolved risk-acceptance items: none (every advisory had a patched version reachable without architectural change).

## Exploitability in this context

All affected packages are website build-toolchain devDependencies. None ships in the static site output or in the extension.

- websocket-driver, uuid (sockjs): only loaded by webpack-dev-server, i.e. `docusaurus start` on a developer machine. Not part of `docusaurus build`.
- serialize-javascript: used at build time by copy-webpack-plugin and css-minimizer-webpack-plugin on trusted, repo-controlled config and assets.
- tinypool: build-time worker pool inside Docusaurus core, with options set by Docusaurus, not by untrusted input.

So practical exploitability is low, but severities are reported as the audit gate sees them and are fixed rather than waived.

## Compatibility of the major jumps

- serialize-javascript 6 to 7 (needs node >=20; repo requires >=22.18): consumers call the unchanged `serialize(value, options)` API.
- tinypool 1 to 2 (node ^20 || >=22): clean Docusaurus build, including static site generation worker use, succeeds.
- uuid 8 to 11.1.1: capped `<12` because 12+ drops CommonJS and sockjs uses `require('uuid')`; 11.1.1 is the lowest patched version.
- websocket-driver 0.7.5 to 0.8.3: same major line (0.x), API unchanged for faye-websocket and sockjs.
- The dev-server path (`docusaurus start`) was not exercised here (NOT_VERIFIED); only the build path was.

The overrides can be removed once a Docusaurus release pins the patched versions itself.

## Lockfile diff

`pnpm-lock.yaml` changes only: serialize-javascript 6.0.2 to 7.1.5 (and removal of its sole dependency randombytes 2.1.0),
tinypool 1.1.1 to 2.2.0, uuid 8.3.2 to 11.1.1, websocket-driver 0.7.5 to 0.8.3, plus the `overrides` stanza. No extension package changed.

## Verification (revision: this branch head on base 2cbeaf29, node v24.20.0)

| Check | Command | Result |
|---|---|---|
| Audit | `pnpm audit` | PASS, no known vulnerabilities |
| Website clean build | `rm -rf apps/website/.output apps/website/.docusaurus; pnpm --filter @codebax/website build` | PASS |
| Website output check | `pnpm --filter @codebax/website check:output` | PASS (102 files) |
| Website typecheck | `pnpm --filter @codebax/website typecheck` | PASS |
| Lint | `pnpm lint` | PASS |
| Bundle isolation (extension build guard) | `pnpm --filter <extension> build` prints `bundle isolation: 10 files scanned, 0 problem(s)` | PASS |
| Bundle isolation test | `vitest run tests/bundleIsolation.test.ts` in apps/extension | PASS (25 passed, 1 skipped, pre-existing skip) |
| Website tests | The website defines no test script | NOT_RUN (none exist) |
| Full suite / browser e2e | Heavy lane held by the benchmark campaign | NOT_RUN |
| Hosted CI | see the PR | see the PR |
