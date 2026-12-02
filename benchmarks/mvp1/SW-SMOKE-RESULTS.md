# CIB-26: real-network smoke of the service worker's GitHub fetches

Status: PARTIAL evidence for the permission and CORS question that PRs #58, #69 and #70 listed as NOT_VERIFIED. It tests the requests, not the shipped handler.

## What was run
`run_sw_smoke.mjs` loads the built extension (`wxt build`, main at `fe5d7f0`) in Chromium 143.0.7499.4 (Playwright chromium-1200, `--headless=new`, macOS, Intel) twice: with the manifest as shipped (no `host_permissions`) and with `host_permissions: ["https://api.github.com/*", "https://codeload.github.com/*"]` added to a copy. From the service worker it makes the credential-free, referrer-free GETs of `githubApi.ts` and `fetcher.ts` against one small public repository (`pallets/click`, anonymous, 5 requests per variant, 2026-12-02 UTC): `GET /repos/{o}/{r}`, `git/matching-refs/heads/main?per_page=100`, `git/commits/<all-zero sha>` (expected 404), `/repositories/{id}/git/matching-refs/...` (the id-pinned form) and a codeload tarball URL for an all-zero sha (expected 404). Raw output: `sw-smoke/results.json`. The harness imports `playwright`, which the repository does not depend on; it was run with `PLAYWRIGHT_BROWSERS_PATH=~/.cache/codebax-toolchain/browsers` from a scratch directory whose `node_modules` points at the toolchain cache.

## Result
| request | no `host_permissions` | with `host_permissions` |
|---|---|---|
| `api.github.com` repo, matching-refs, commits (404), `/repositories/{id}/...` | 200 / 200 / 404 / 200, readable JSON, final host api.github.com | same |
| `codeload.github.com` tarball URL | `TypeError: Failed to fetch` (consistent with a CORS block; a network error would look the same) | readable response (404 for the all-zero sha) |

`x-ratelimit-remaining` is readable from the service worker (59 on the first call), so `x-ratelimit-remaining`, one of the headers the rate-limit detection of `githubApi.ts` and `fetcher.ts` reads, is available. The `Accept: application/vnd.github+json` request header did not trigger a CORS failure.

## What this supports and what it does not
- The API requests work from an extension service worker without any host permission. A codeload response (here a 404) is unreadable without a host permission and readable with one, so the tarball download probably needs a host permission for `https://codeload.github.com/*`; a successful 200 tarball was not shown to fail without it. `api.github.com` was not needed for these requests. Adding the codeload permission is a new install-time permission warning, so it is recorded as a proposal for the founder packet (CIB-33), not applied here.
- NOT_VERIFIED: a successful tarball download and whether it needs the permission (only a 404 was observed); the other headers the shipped code reads (`content-length`, `link`, `retry-after`, `x-ratelimit-reset`: only `x-ratelimit-remaining` was probed); that the result depends on GitHub's current api.github.com CORS policy and on plain GETs with the `Accept` header only; the Chromium build and machine are stated here but not recorded in `results.json`; the full handler path including `runtime.onMessage` from a real content script (github.com answered 503 to the headless browser in V1, so the content-script half cannot be exercised here); headed Chrome and other Chromium versions; behaviour when the unauthenticated rate limit (60 requests per hour) is exhausted; repository rename and `/repositories/{id}` redirects for a renamed repository.
- One repository and one network path on one day: this is a smoke check, not a measurement.
