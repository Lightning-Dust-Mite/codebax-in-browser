# CIB-32 real-browser security measurements on a 1.0 head (2026-12-12)

Docs-only evidence. Founder rule: copied 1.1 evidence does not count for 1.0, so the net-capture and forged-message harnesses were run on `origin/mvp-1.0` head `6e284d147f6f594ef47ef8d0777a01fdcc1bf7fc` (merge of #605; contains #595 harness and #594 security unit tests). Reports are copied here with the home path redacted to `~` (the only edit; both done-checks return exit 0 on the copies).

## Run identity

| Item | Value |
|---|---|
| Revision (harness and build) | `6e284d147f6f594ef47ef8d0777a01fdcc1bf7fc`, fresh worktree, `pnpm install --frozen-lockfile` (node_modules complete; pnpm exited 1 only on the ignored `core-js` build-script notice), `pnpm build` in `apps/extension` exit 0 (built gate ok) |
| Extension tree | 10 files, `extensionTreeSha256` `8e509e523d2cc5c8792baa50b62782bc089a2be11f07aa4edfbb4e544c59d316`, extension id `iinocmkdpbmgfojcbaablfkjajfcikik` |
| Browser | Chrome/143.0.7499.4 (Chrome for Testing, headless) |
| Fixture | `sindresorhus/ky@3541888878c4d303a8bc2ad61815f4e048f55a5d` |
| Mechanism | lane jobs `cib32-10-net-capture` (ports 9691/9692) and `cib32-10-forged` (9693/9694), admitted after one transient swap-I/O REFUSE and retry |
| n | 1 run each. Host not idle (load average about 2.4 to 4.2 on 12 cores, other sessions present). |
| Network note | Both harnesses serve the GitHub hosts from a loopback HTTPS server (host-resolver MAP); no real github.com traffic and no anonymous quota use occurred. |

## Net capture

Command: `node tools/chrome-e2e/netCaptureRun.mjs` (env CHROME_BIN, EXT_DIR, PORT, TLS_PORT, JOB), exit 0 (lane slice ok, 1.4 min). Check: `node tools/chrome-e2e/netCaptureCheck.mjs docs/engineering/evidence/CIB-32/net-capture-1.0-2026-12-12.json` exit 0, `netCapture: complete, 0 violations`. Capture contexts attached: `offscreen`, `other`, `page`, `service_worker`; `captureErrors` and `hostProblems` empty.

| Phase | Status | Notes |
|---|---|---|
| idle | PASS | 60000 ms planned, 59999 ms monotonic hold; 0 CDP requests, 0 server requests |
| lookup | PASS | 4 service_worker GETs to api.github.com only (repo, matching-refs heads, tags, commits), no authorization/cookie/proxy-authorization header; server log agrees; reply `unindexed`, ok |
| analysis | PASS | offscreen document attached during run (offscreenBefore 0, during 1); analysis `complete`; the only offscreen requests are 2 local `chrome-extension://` loads (offscreen.html, chunk script), 0 network requests from offscreen/analyzer; 0 server requests |
| download | PASS | tarball GET to codeload.github.com from service_worker only, no credential header, terminal `complete`; new offscreen document made only 2 local extension loads |

## Forged messages

Command: `node tools/chrome-e2e/forgedMessagesRun.mjs`, exit 0 (1.2 min slice). Check: `node tools/chrome-e2e/forgedMessagesCheck.mjs docs/engineering/evidence/CIB-32/forged-messages-1.0-2026-12-12.json` exit 0, `forgedMessages: complete, 0 violations`.

| Item | Status | Notes |
|---|---|---|
| 25 planned cases (a 3, b 3, c 2, d 11, e 3, f 3) | PASS | 25 of 25 ran, 25 PASS, no violations; worker state unchanged per case |
| Control lookup | PASS | legitimate lookup still served after the forged cases |

Caveat (same as the 1.1 report): case b3 records 4 page-originated blocked `chrome-extension://invalid/` fetches that the judge tolerates; they are listed in the report, not hidden.

## Limitations

n=1, host not idle, loopback fixture standing in for GitHub, CDP cannot see browser-process requests, an attached debugger can keep the service worker alive, Chrome 143 rather than the pinned 158 in chrome-for-testing.json. Digests: net-capture file sha256 `3b8351dc18e542064cf7eb739bfa398389a9afd2384e19d7b17791bc909daeb1`, forged file `d3bbd725bcc174fb1c198f63b74e8f2dfff65903af71b66aac77eac50e2f1fdc` (originals, before redaction). Other CIB-32 acceptance items (manifest lint, XSS fixtures, licence scan, token store, CSP) are outside this measurement and are not claimed here. No Jira changes.
