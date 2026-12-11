# CIB-32 download-path network capture evidence (2026-12-11)

Docs-only evidence. Source: lane job `cib32-net-capture-download` (started 2026-12-11T05:15:36.573Z, finished 2026-12-11T05:16:58.109Z, 81536 ms). The report is copied to `net-capture-download-2026-12-11.json` in this directory with the home path in `build.dir` replaced by `~` (the only edit; the digest covers `evidence` only, so it is unaffected). Every number below was recomputed from that JSON with a throwaway script (not committed), and `node tools/chrome-e2e/netCaptureCheck.mjs <report>` returns exit 0 (`netCapture: complete, 0 violations`) at `origin/mvp-1.1` `bebdec56` on both the original and the copy.

This run is the first under the four-phase plan added by PR #589 (`idle`, `lookup`, `analysis`, `download`). It adds the `download` phase: one production `index` message after the analysis phase, answered by a loopback codeload tarball.

## Run identity

| Item | Value |
|---|---|
| Harness | `tools/chrome-e2e/netCaptureRun.mjs`, done-check `tools/chrome-e2e/netCaptureCheck.mjs` |
| Harness code revision | `bebdec562f574b7cf0da6bea8c58a3f3b6fa7d5f` (`origin/mvp-1.1` at the merge of #589), worktree `cbx-CIB-32-download-run` |
| Extension build under test | "Codebax in Browser" built from the same revision `bebdec56` (`report.build.head`), worktree `cbx-ext-mvp11-bebdec56`, `apps/extension/.output/chrome-mv3`, 10 files, `extensionTreeSha256` `32e8e330802a12cfdb746fa7f360eae5c67c5e08c7043cd00ff3993a1fbe98f0`. Built with `pnpm install --frozen-lockfile --offline` and `pnpm run build` in `apps/extension` (wxt build and its gates reported ok). Harness and build are the same revision, unlike the two earlier reports, whose build was `3e24ea3d`. |
| Browser | Chrome/143.0.7499.4 (HeadlessChrome UA), extension id `pfcjagofgagpjjpleppmmbnngfoflaia`, debug port 9681, TLS port 9682 |
| Fixture | `sindresorhus/ky@35418888` (commit `3541888878c4d303a8bc2ad61815f4e048f55a5d`) |
| Report digest | `6ddf8b51bd6da1ee8dc8890c953e671519ca5d99486e5c48f054d43953a29aff` (unkeyed sha256 of `JSON.stringify(evidence)`; recomputed equal) |
| Report file sha256 | original `6c1e9356ef6099f07437b222ca0b4188b5ea3a8753af1582360daceb9d611868`; committed copy `e7f49badd70fd53728b71a95ead1a698c4402d2f77668eee07266622f8d471c6` |
| Lane history | The first slice of the job failed in 0.0 min (rc 1) because the new harness worktree had no `node_modules` and `bundle.mjs` could not run; this was an environment gap (fixed with `pnpm install --frozen-lockfile --offline` in that worktree, no code change). The second slice produced this report (1.4 min, done-check passed). Only the second slice produced a report. |
| n | 1 run, 1 fixture, 1 machine |

## Recomputed numbers

| Phase | Window (end - start) | Planned | Requests | Non-local | Server log | Contexts | Verdict |
|---|---|---|---|---|---|---|---|
| idle | 60001 ms | 60000 ms | 0 | 0 | 0 | none | `inPhase: true`, 0 violations |
| lookup | 3061 ms | 3061 ms | 4 | 4 | 4 | 4 `service_worker` | `inPhase: true`, 0 violations |
| analysis | 4822 ms | 4822 ms | 2 | 0 | 0 | 2 `offscreen` | `inPhase: true`, 0 violations |
| download | 5048 ms | 5048 ms | 3 | 1 | 1 | 1 `service_worker`, 2 `offscreen` | `inPhase: true`, 0 violations |

- Gaps between phases: 6 ms, 6 ms, 6 ms. Every request is stamped inside its own phase window (0 outside).
- `violations: []`, `incompleteReasons: []`, `captureErrors: []`, `hostProblems: []`. Allowlist in the report: `api.github.com`, `codeload.github.com`.
- Idle hold: `ok: true`, monotonic 59998.664 ms, wall 60001 ms.
- Non-local hosts over the whole run: `api.github.com` 4 (lookup), `codeload.github.com` 1 (download). Nothing else.
- Credential header names: none of `authorization`, `cookie`, `proxy-authorization`, `x-api-key`, `set-cookie` appears in the header names of any request in any phase (header names only are stored).
- For lookup, analysis and download the set of non-local request host+path pairs equals the set of server-log host+path pairs, counts equal (4/4, 0/0, 1/1).

## The download phase

`download`: `started: true`, `terminal: complete`, `reason: null`, `offscreenBefore: 0` (the offscreen document was absent before the phase, so the document attached here is a cold one).

Requests (offset from phase start):

1. +3 ms, `service_worker`, `GET` type `Fetch`, `https://codeload.github.com/sindresorhus/ky/tar.gz/3541888878c4d303a8bc2ad61815f4e048f55a5d`, non-local. Header names: accept, accept-encoding, accept-language, connection, host, referer, sec-fetch-dest, sec-fetch-mode, sec-fetch-site, user-agent. Server log: the same host and path at +6 ms.
2. +152 ms, `offscreen`, `GET` type `Document`, `chrome-extension://pfcjagofgagpjjpleppmmbnngfoflaia/offscreen.html`, local (header names sec-ch-ua, sec-ch-ua-mobile, sec-ch-ua-platform).
3. +159 ms, `offscreen`, `GET` type `Script`, `.../chunks/offscreen-BwYEUeMA.js`, local (origin, referer, user-agent).

The two `offscreen` requests are the document loading its own HTML and bundle from the extension package; the judge classes `chrome-extension://<own id>/` as local. So the supported claim is zero non-local requests from the offscreen context, not zero requests of any kind from it.

Attach records (6 targets): the extension service worker (`background.js`) and the page were attached before resume. Two offscreen documents were attached `paused-before-resume`: one at 1796966207731 (inside the analysis window, which started at 1796966207699) and a second at 1796966212574, 47 ms after the download window start (1796966212527), with Network enabled 104 ms later and resumed 1 ms after that, inside the download window. The two offscreen requests of the download phase are stamped 152 and 159 ms after window start, after that resume. No `analyzer_worker` target was observed.

## What PASS means here

PASS for the download path, for this run, is exactly:

- Every request of the download phase is on the allowlist or local: the only non-local request is one https GET to `codeload.github.com`, and it is also in the loopback server log.
- No credential header name (`authorization`, `cookie`, `proxy-authorization`) on any request in any phase.
- The one non-local request of the phase came from the service worker context; the only other requests came from the offscreen document and are own-package loads.
- Zero non-local requests from the `offscreen` context (and no `analyzer_worker` observed) in the analysis and download windows; the loopback server received nothing during analysis.
- The job reached `complete` (so the fetch, extraction, analysis and store write ran under capture against the loopback fixture), and the document was cold with Network enabled before resume.
- Scope: n=1 run, one fixture, one machine, one Chrome build, a loopback tarball of a small fixture commit (not the GitHub CDN), and an unkeyed digest.

## Per-criterion status

| Criterion | Status | Basis |
|---|---|---|
| Download path (codeload tarball): every request allowlisted, https | PASS | `netCaptureCheck.mjs <report>` exit 0 at `bebdec56`; 1 of 1 download-phase non-local requests is https to `codeload.github.com`. n=1, one fixture. |
| Credentials omitted (no credential header names) | PASS | Every request of every phase, this run only. |
| Download-phase network requests from the service worker only; offscreen/analyzer non-local = 0 | PASS | As above; the offscreen requests are local own-package loads, listed above. |
| Driver reaches `complete` against the real product index flow | PASS | `download.terminal: complete`, `reason: null`, on the loopback fixture at `bebdec56`. This resolves the previously NOT_VERIFIED driver item for this run only. |
| Idle 0 requests; lookup allowlisted; analysis offscreen 0 non-local | PASS | Same report, same exit-0 check, n=1. These were PASS in the earlier reports under smaller plans; this is an independent re-run. |
| Analyzer worker context | NOT_VERIFIED | No `analyzer_worker` target observed; the TypeScript analyzer runs in the offscreen document. |
| Real GitHub CDN bytes, throughput, large repositories | NOT_RUN | The tarball is a small loopback fixture. |
| Cold service worker | NOT_VERIFIED | An attached debugger can keep the service worker alive (report limitation 2); only the offscreen document is shown cold. |
| Repeat runs, other fixtures, other machines | NOT_RUN | n=1. |

No ticket-level verdict is given here.

## What this does not prove

- Browser-process requests are invisible to CDP Network (report limitation 1); the loopback server log is the second view and only sees traffic that reached it.
- Integrity of the report is not authenticated: the digest is an unkeyed sha256 over the evidence. `netCaptureCheck.mjs` confirms internal consistency, not provenance. This document and the JSON copy are not attestations; re-running the lane job is the only way to regenerate the evidence.
- One non-extension service worker (`chrome-extension://nkeimhogjdpnpccoofpliimaahmaaome/thunk.js`, classed `other`) was attached during setup and made 0 requests in all phases; its origin is not identified by this report.
- The earlier reports `net-capture-2026-12-11.json` and `net-capture-offscreen-2026-12-11.json` now derive `incomplete` under the current checker; see the notes appended to their documents.

No Jira transition is made by this PR.
