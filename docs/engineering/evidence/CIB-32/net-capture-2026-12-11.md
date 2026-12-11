# CIB-32 real-browser network capture evidence (2026-12-11)

Docs-only evidence. Source: lane job `cib32-net-capture` (finished 2026-12-11 00:44 local, 2026-12-10T16:44:38Z), report copied to `net-capture-2026-12-11.json` in this directory with the home path redacted to `~` (the only edit).

## Run identity

| Item | Value |
|---|---|
| Harness | `tools/chrome-e2e/netCaptureRun.mjs` (CIB-32, merged in #540), done-check `tools/chrome-e2e/netCaptureCheck.mjs` |
| Build under test | extension "Codebax in Browser" built from `mvp-1.1` head `3e24ea3dc82b9896f3fc85ab498ba14d7e3b511b` (`report.build.head`), tree dir `cbx-ext-cancel-after/apps/extension/.output/chrome-mv3`, 10 files, `extensionTreeSha256` `43912dbb1ce3afb73c5c103c0212279e08c4f9af19d5d49d1369b2d09785c9d1` |
| Harness code revision | `338441e4c65913fea91359d55d016973e319c0d1` (`origin/mvp-1.1`; the build head above is older and is the extension that ran, not the harness) |
| Browser | Chrome/143.0.7499.4 (HeadlessChrome UA), extension id `begneggcbajiaokbohfcbopilecegfjn` |
| Fixture | `sindresorhus/ky@35418888`, ports 9571 (debug/HTTP) and 9572 (TLS) |
| Phases | `idle` 60000 ms, `lookup` 3083 ms; both `inPhase: true`, `violations: []`, `captureErrors: []`, `hostProblems: []` |
| Report digest | `351f014c8b6380b733905c589307a8976950ef516e69928b07a0bf48820fb554` |
| n | 1 run |

## Recompute

Command: `node tools/chrome-e2e/netCaptureCheck.mjs docs/engineering/evidence/CIB-32/net-capture-2026-12-11.json`
Revision: `338441e4c65913fea91359d55d016973e319c0d1`. Exit status 0, output `netCapture: complete, 0 violations`. The same exit 0 was obtained on the unredacted original.

This recompute re-derives the stored verdict from the stored evidence; it does not re-run the browser.

## Per-criterion status

Judged from the report's `evidence.phases` and `verdicts`, not from the `outcome: complete` flag.

| Criterion | Status | Basis |
|---|---|---|
| Idle: 0 requests from any context | PASS | `idle` phase (60000 ms planned; start/end timestamps differ by 60002 ms) has `requests: []` and `serverRequests: []`. Contexts enabled for capture: `other`, `page`, `service_worker`; page navigation seen. Scope is limited to what CDP and the loopback server can see (see limitations); n=1. |
| Analyzer/offscreen context makes 0 requests during lookup | NOT_VERIFIED | All 4 lookup requests are from `service_worker`; none from an analyzer/offscreen context. But `setup.enabledContexts` does not include `offscreen` or `analyzer_worker`, so no such target was attached, and the report states the analyze path is not exercised. The absence is not evidence about a live analyzer. |
| Only allowlisted hosts on a lookup | PASS | `allowedHosts` = `api.github.com`, `codeload.github.com`. All 4 lookup requests are https GETs to `api.github.com` (repo, matching-refs heads, matching-refs tags, commits). `hostProblems: []`. The loopback server log (`serverRequests`) lists the same 4 host/path pairs, so the second view exists and agrees. `codeload.github.com` was not exercised. |
| Credentials omitted (no Authorization/Cookie) | PASS | The report stores header names only. The 4 lookup requests carry `accept, accept-encoding, accept-language, connection, host, origin, referer, sec-fetch-*, user-agent`; no `authorization`, `cookie` or `proxy-authorization`. The harness also processes `Network.requestWillBeSentExtraInfo`. Scope: the one fixture lookup only; it does not cover other request types. |
| Real-browser forged-message run | NOT_RUN | The harness does not cover it; the lookup used one production `shard` message from the content-script world only. |

Server-log second view: exists in the evidence (`serverRequests` per phase). Idle: 0 entries. Lookup: 4 entries matching the CDP view. The loopback log only sees traffic that reached the fixture server, so it does not establish completeness against browser-process requests.

## Report limitations (from `report.limitations`)

1. CDP Network does not report requests made by the browser process itself; the driver disables the known background networking and a loopback server log is the second view.
2. An attached debugger can keep the extension service worker alive, so this is not a measurement of a cold worker.
3. The lookup phase runs the production `shard` message once against a fixture; paths that need a real index (download, analyze) are not exercised here. Download and analyze paths are NOT_RUN.

Additional: single run (n=1); the lookup result was `status: unindexed`, `ok: true`.

## Review note (non-blocking)

The done-check (`netCaptureCheck.mjs`) is outcome-only: it passes when the report is well formed, its stored verdict derives from its evidence, `outcome` is `complete` and there are no violations. It does not assert that offscreen/analyzer contexts were attached, that the lookup reached a real index, or any per-criterion minimum (for example that at least one lookup request was seen). A passing done-check therefore does not by itself prove each ticket criterion. Not a blocker for this PR.

## Recommendation

CIB-32: KEEP_OPEN. Idle, host allowlist and credential criteria are PASS on one run; the analyzer/offscreen criterion is NOT_VERIFIED and the forged-message run is NOT_RUN, so the ticket is not fully passing. It could become CLOSEABLE(conditional) if the owner records one of the following:

1. Owner/founder decision to DEFER or WAIVE the forged-message real-browser run (record owner and resume trigger on the ticket), or provide a harness extension that covers it.
2. Either extend the capture to attach `offscreen`/`analyzer_worker` targets during a lookup that triggers analysis (needs a real index), or record the analyzer criterion as DEFERRED with an owner and trigger.
3. Accept n=1 and the CDP/server-log visibility limits, or request a repeat run.

No Jira transition is made by this PR.

## Note (added with the download-path evidence, 2026-12-11)

This report was produced under the two-phase plan (`idle`, `lookup`). PR #589 made the plan `idle`, `lookup`, `analysis`, `download`, so `node tools/chrome-e2e/netCaptureCheck.mjs net-capture-2026-12-11.json` at `mvp-1.1` after #589 returns exit 1 (`stored outcome complete but the evidence derives incomplete`). A re-check needs the checker from before the analysis phase existed: at `338441e4` (the #540 merge, this report's harness revision) it returns exit 0. The report content is unchanged. The newer run is `net-capture-download-2026-12-11.md`.
