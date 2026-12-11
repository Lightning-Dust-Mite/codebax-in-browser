# CIB-32 analyzer/offscreen network capture evidence (2026-12-11)

Docs-only evidence. Source: lane job `cib32-net-capture-offscreen` (started 2026-12-10T23:30:48.948Z, finished 2026-12-10T23:32:05.412Z, 76464 ms). The report is copied to `net-capture-offscreen-2026-12-11.json` in this directory with the home path in `build.dir` replaced by `~` (the only edit; the digest covers `evidence` only, so it is unaffected). Every number below was recomputed from that JSON with a throwaway script (not committed), and `node tools/chrome-e2e/netCaptureCheck.mjs` returns exit 0 (`netCapture: complete, 0 violations`) on both the original and the copy.

This run complements `net-capture-2026-12-11.md` (the earlier run, which covered only idle and lookup). That earlier run left the analyzer/offscreen criterion NOT_VERIFIED because no offscreen target was attached; this run adds an `analysis` phase with the offscreen document attached.

## Run identity

| Item | Value |
|---|---|
| Harness | `tools/chrome-e2e/netCaptureRun.mjs`, done-check `tools/chrome-e2e/netCaptureCheck.mjs` |
| Harness code revision (what executed) | `ab6a0e5117ae9a7fc4e2593fd4afc503f4b303e0` (`origin/mvp-1.1` after PR #563, which contains the idle-window-length fix). The job ran from worktree `cbx-CIB-32-net-capture-offscreen`, whose HEAD is that commit. |
| Extension build under test | "Codebax in Browser" from `report.build.head` `3e24ea3dc82b9896f3fc85ab498ba14d7e3b511b` (`mvp-1.1` at the merge of #533), loaded from worktree `cbx-ext-cancel-after` (`apps/extension/.output/chrome-mv3`), 10 files, `extensionTreeSha256` `43912dbb1ce3afb73c5c103c0212279e08c4f9af19d5d49d1369b2d09785c9d1` |
| Harness vs build | Not the same revision. The build predates #563; the harness includes it. Between the two revisions the extension sources changed only in `apps/extension/src/tar.ts` (plus tests); #563 itself changes only `tools/chrome-e2e`. The tar change is not in the build under test. The idle-hold fix lives in the harness, so it applies to this run; the build under test does not contain later extension changes. |
| Browser | Chrome/143.0.7499.4 (HeadlessChrome UA), extension id `begneggcbajiaokbohfcbopilecegfjn`, debug port 9575, TLS port 9576 |
| Fixture | `sindresorhus/ky@35418888` |
| Report digest | `4474d3537ff6404f9f5dde20a7c59b8aea90238d6b544d5ae57cfa2fda02b8b7` (sha256 of `JSON.stringify(evidence)`, no key) |
| Report file sha256 (original) | `2070ef3e4a8c3a42eb65c4df73d1ab4857be2e81aeb65cf6beb008dc3d58c30b`; (redacted copy) `fbef4e8b65ad9f01aad2a34b7d81f4ec2c87c050a7e0b01669bfa8012f915a08` |
| n | 1 run, 1 fixture, 1 machine |

## Recomputed numbers

| Phase | Window (end - start) | Planned | Requests | Non-local | Server log | Verdict |
|---|---|---|---|---|---|---|
| idle | 60001 ms | 60000 ms | 0 | 0 | 0 | `inPhase: true`, 0 violations |
| lookup | 3058 ms | 3058 ms | 4 (all `service_worker`) | 4 | 4 | `inPhase: true`, 0 violations |
| analysis | 4769 ms | 4769 ms | 2 (all `offscreen`) | 0 | 0 | `inPhase: true`, 0 violations |

- Idle hold: `ok: true`, monotonic elapsed 59999.373101 ms, wall elapsed 60001 ms. The monotonic reading is 0.627 ms below the plan; the judge applies a 250 ms tolerance (`MONOTONIC_TOLERANCE_MS`) and the verdict is in-phase. The wall window is 1 ms above the plan.
- Gaps between phases: 5 ms (idle to lookup), 6 ms (lookup to analysis). All requests are stamped inside their own phase window.
- `violations: []`, `incompleteReasons: []`, `captureErrors: []`, `hostProblems: []`.
- Lookup: `status: unindexed`, `ok: true`, `replyReceived: true`. The 4 requests are https GETs to `api.github.com` (`/repos/sindresorhus/ky`, `matching-refs/heads/<sha>`, `matching-refs/tags/<sha>`, `git/commits/<sha>`); the server log lists the same 4 host/path pairs. No `authorization`, `cookie` or `proxy-authorization` header name appears in any request of any phase.
- Analysis: `status: complete`, `cached: true`, `storeEntries: 1`, `offscreenBefore: 0`, `offscreenDuring: 1` (the offscreen document was created by this phase). `serverRequests: []`, so nothing reached the loopback server during the analysis window.
- Attach: 5 targets recorded. The offscreen target (`offscreen.html`) is `paused-before-resume`: attached at 1796945520142, Network enabled and resumed at 1796945520261 (119 ms later), inside the analysis window (start 1796945520107). Its two requests are stamped 1 ms and 11 ms after resume. `enabledContexts` and `observedContexts` both list `offscreen`, `other`, `page`, `service_worker`; no `analyzer_worker` was observed.

## The two requests inside the analysis phase

Both are from the `offscreen` context, `local: true`, with an own-extension origin (`chrome-extension://begneggcbajiaokbohfcbopilecegfjn/`):

1. `GET` type `Document`, `.../offscreen.html` (header names `sec-ch-ua`, `sec-ch-ua-mobile`, `sec-ch-ua-platform`), t = resume + 1 ms.
2. `GET` type `Script`, `.../chunks/offscreen-BwYEUeMA.js` (header names `origin`, `referer`, `user-agent`), t = resume + 11 ms.

These are the offscreen document loading its own HTML and its own bundle from the extension package. The judge (`netCapture.mjs`) classifies a `chrome-extension://` URL whose host equals the extension's own id as `local` ("URLs that never leave the browser"), and `judgeAnalysis`/`judgeLookup`/`judgeIdle` look only at non-local requests. So the claim the judge supports is: zero non-local requests from the offscreen context during the analysis window, with two local own-package loads that are listed here rather than hidden. It is not "zero requests of any kind from the offscreen document". The two loads are also the evidence that the offscreen document was actually being captured (the capture is not vacuous for that target), and they were seen only because the target was attached before it resumed.

## Per-criterion status

| Criterion | Status | Basis (command and revision) |
|---|---|---|
| Idle: 0 requests from any context for the planned window | PASS | `idle` has `requests: []`, `serverRequests: []`, window 60001 ms, monotonic 59999.373 ms. `node tools/chrome-e2e/netCaptureCheck.mjs <report>`, revision `ab6a0e51`, exit 0. n=1. |
| Analyzer/offscreen context makes 0 non-local requests during an analysis that runs through the production path | PASS | Analysis phase in-phase (status complete, cached, 1 store entry, offscreen 0 before / 1 during), offscreen attached before resume, 0 non-local requests, server log empty. Same command and revision, exit 0. Scope and limits below. |
| Analyzer worker context | NOT_VERIFIED | No `analyzer_worker` target was observed; the report's own limitation says the TypeScript analyzer runs in the offscreen document, so no worker is expected. Absence of an observed worker is not evidence about a worker the capture could not see. |
| Only allowlisted hosts on a lookup | PASS | 4 of 4 lookup requests are https to `api.github.com` (allowlist `api.github.com`, `codeload.github.com`); `hostProblems: []`; server log agrees. `codeload.github.com` was not exercised. |
| Credentials omitted | PASS | Header names only are stored; none is a credential header in any phase. Scope: the requests of this one run. |
| Download path (codeload tarball) | NOT_RUN | Stated in the report's limitations; the analysis uses the fixture snapshot of `run.mjs`, not a tarball fetch. |
| Real-browser forged-message run | NOT_RUN in this report | Nothing in this report covers it. The run was later completed as a separate lane job; see `forged-messages-2026-12-11.md`. |

No ticket-level verdict is given here.

## What this proves and does not

Proves, for this one run: in a real Chrome with the built extension loaded, with CDP Network enabled on the offscreen document before it was resumed, the analysis of the fixture snapshot through the production service-worker, offscreen and analyzer path (completed and cached) produced no non-local network request from the offscreen context and no request at all that reached the loopback server; the idle window and the allowlisted lookup stayed within their rules.

Does not prove:

- Anything beyond n=1 run, one fixture (`sindresorhus/ky@35418888`), one machine. No repeat and no other repository, language or size.
- Requests the browser process makes itself are not visible to CDP Network (report limitation 1); the harness disables the known background networking and a loopback server log is the second view. That log only sees traffic that reached the fixture server, so it cannot show completeness against traffic that bypassed the host-resolver mapping.
- An attached debugger can keep the service worker alive, so this is not a cold-worker measurement (limitation 2).
- The `local` carve-out means own-package loads are not counted as network. The judge's definition of local (data:, blob:, about:, and the extension's own origin) is what is being trusted.
- Integrity of the report is not authenticated: the digest is an unkeyed sha256 over the evidence, so anyone who edits the evidence can recompute it. `netCaptureCheck.mjs` confirms internal consistency (the stored verdict derives from the stored evidence and the digest matches), not provenance. This doc and the report copy are not attestations; re-running the lane job is the only way to regenerate the evidence.
- The done-check is outcome-based; the criteria above were judged from `evidence.phases`, `setup.attach` and `verdicts`, not from `outcome: complete` alone.
- The lookup returned `unindexed`, so the lookup path of a real index and the download path were not exercised.
- One non-extension target of type `service_worker` at `chrome-extension://nkeimhogjdpnpccoofpliimaahmaaome/thunk.js` (a different extension id, classified `other`) was attached during setup; it made 0 requests in all phases. Its origin is not identified by this report.

## Open items

- Real-browser forged-message run: not covered by this report; see `forged-messages-2026-12-11.md` for the separate run.
- Download path: NOT_RUN.
- Repeat runs, other fixtures and a cold-worker measurement: not done.

No Jira transition is made by this PR.

## Note (added with the download-path evidence, 2026-12-11)

This report was produced under the three-phase plan (`idle`, `lookup`, `analysis`). PR #589 added a fourth phase, `download`, so `node tools/chrome-e2e/netCaptureCheck.mjs net-capture-offscreen-2026-12-11.json` at `mvp-1.1` after #589 returns exit 1 (`stored outcome complete but the evidence derives incomplete`). A re-check needs the checker from before #589: at `406b85f8` (the first parent of the #589 merge) it returns exit 0. The report content is unchanged. The download path that this report lists as NOT_RUN is covered by `net-capture-download-2026-12-11.md`.
