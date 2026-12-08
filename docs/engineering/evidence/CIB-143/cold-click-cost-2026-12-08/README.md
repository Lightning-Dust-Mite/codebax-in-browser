# CIB-143 evidence: request cost of the founder cold-click protocol, and a resumable bounded-batch runner

Jira: CIB-143. Authority: founder decision `cold_click` (2026-12-08, recorded in the campaign state): do not stop repeatedly on the anonymous GitHub quota; measure the actual request cost; use existing authenticated access only where it is already supported; otherwise schedule bounded batches across rate-limit windows; keep the live GitHub environment, the CPU throttle, the sample size and the latency criteria; no fixture substitution for mandatory live evidence.

**Status of the founder protocol itself: NOT_RUN.** This record measures the cost and delivers the runner. Nothing here is a protocol result, and no number below is click to paint. Statuses are not collapsed (PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED, NOT_VERIFIED).

## Summary

| Question | Answer | Status |
|---|---|---|
| API calls spent by ONE cold lookup on the product build, real github.com and api.github.com | **3** on a branch URL, or on a SHA URL whose `git/commits` answer is still in the browser HTTP cache (60 s); **4** on a SHA URL whose commit is not cached. Repository id, `matching-refs/heads` and `matching-refs/tags` are network calls every time. 20 cold runs in three sets (probe 1 n=9, probe 2 n=3, first batch n=8): 17 cost 3, 3 cost 4. Net log and quota agree exactly in every set (54 of 54, 11 of 11, 40 of 40 for the window). | PASS (measured; n small, see Limits) |
| Does a page visit already spend calls? | **Yes, when a trusted pointer reaches the code lines** (here: the real cursor and layout-triggered synthetic moves of a headed window): 1 to 4 extra calls per run before the measured lookup. See "Pre-prime confound". | PASS (observed); mitigation result below |
| Authenticated access already supported by the extension | **None.** No `Authorization` header, token setting or optional token path exists in `apps/extension` (`grep` of `Authorization`, `token`, `x-ratelimit` found only response-header reads and the manifest secret lint). Not used; `gh auth` was not touched, no credential was read or sent. | PASS (absence verified by search); using a token would need a product change and a permission decision (Level 2), NOT_RUN |
| Do conditional requests (ETag, `If-None-Match`, 304) spare the anonymous quota? | **No, not for this endpoint.** One anonymous `git/commits/<sha>` 200 raised `core.used` by 1; the same request with `If-None-Match` answered 304 and raised it by 1 again. `GET /rate_limit` itself is free (two reads, equal `used`). | PASS for the one endpoint tested, n=1; other endpoints NOT_VERIFIED |
| Schedule | 200 all-cold runs: **12 windows, about 11 h** at 3 calls, **16 windows, about 15 h** at 4 calls (table below) | computed from the measured cost |
| Resumable runner | `tools/chrome-e2e/coldClickRunner.mjs`, state and scheduler unit-tested with a mock clock | PASS (unit tests); live resume exercised in a first partial batch, see below |
| 200+ live runs, P95 and max, 4x throttle | not executed | **NOT_RUN** |

## Method

- Browser: Chrome for Testing 143.0.7499.4 (macOS x86_64, headful, throwaway profile, own port 9411 or 9412; no other port, profile or session touched). The hosted harness pins 158.0.8127.107, so the browser differs from CI.
- Extension: the BUILT product extension of this revision, loaded unpacked. The default build (`CODEBAX_SERVE_PARTIAL_TIER_A` off) for probe 1; the Tier A build (flag on, the build the earlier CIB-143 lookup evidence used) for probe 2 and the first batch, so that a partial index is served. The call count does not depend on the flag (resolution happens before the store is read). No harness bundle is evaluated in the service worker and no debugger is attached to it.
- Network: real github.com page (a `blob` URL) and real api.github.com. No `--host-resolver-rules`, no `Fetch.enable`, no proxy; every run records the document's `remoteIPAddress` and the runner refuses loopback or unobserved (`fixtureProblems`).
- Per run: open the blob page, settle 3 s, `ServiceWorker.stopWorker` from the page session and confirm `stopped`, read `GET /rate_limit` (anonymous, free), send the same `{kind:"shard"}` message the prime sends, read `GET /rate_limit` again. The delta of `resources.core.used` is the quota truth for the run.
- Per-request evidence: Chrome `--log-net-log` (no debugger on the worker, so it stays cold). `coldClickNetlog.mjs` lists the api.github.com requests, whether they went on the network, whether `If-None-Match` was sent, and the response status, and attributes them to a lookup's time window.
- Throttle: `Emulation.setCPUThrottlingRate` rate 4 on the page target before navigation. CDP throttles the page target only; the service worker is not throttled (the protocol's stated condition, V1-RESULTS).
- Metric of the runner: `cold_lookup_ms`, the worker round trip from the extension's content-script world after the worker was stopped. It is the prime without the pointer and the paint. **Click to paint is NOT_RUN.**
- Machine: macOS 15.7 (Darwin 24.6.0) x86_64, 12 logical CPUs; shared development machine; memory admission ADMIT before each live run.

## Measured cost (probe 1, default build, 9 cold runs after one index)

Raw: `probe1.raw.json` (runs, quota readings, per-request net-log list). `probe1.netlog.attribution.json` has the per-run attribution below.

| Run | Cell | Lookup ms (throttled page, not a gate figure) | Calls in the measured lookup (net log) | Quota delta | Extra calls just before it (page-visit prime) |
|---|---|---|---|---|---|
| 1 | ky SHA (indexed) | 534 | repo-id, heads, tags (commit from HTTP cache) = 3 | 3 | heads, tags (+ commit from cache) = 2 |
| 2 | ky SHA | 299 | 3 | 3 | 2 |
| 3 | ky SHA | 271 | 3 | 3 | 2 |
| 4 | ky branch `main` | 222 | repo-id, heads, tags = 3 | 3 | repo-id, heads, tags = 3 |
| 5 | ky branch `main` | 263 | 3 | 3 | heads = 1 |
| 6 | ky SHA of a tag | 301 | 3 (commit cached) | 3 | repo-id, heads, tags, **commit** = 4 |
| 7 | react SHA (large repo) | 291 | 3 (commit cached) | 3 | repo-id, heads, tags, **commit** = 4 |
| 8 | react SHA | 275 | 3 | 3 | 2 |
| 9 | react branch `main` | 326 | 3 | 3 | 3 |

- Setup index of ky@3541888 (production `index` message): 4 calls (repo-id, heads, tags, commit); the job ended `partial` (Tier A).
- Totals: 54 network calls to api.github.com in the net log, `core.used` 0 to 54. They agree exactly. The page's own `api.github.com/_private/browser/stats` POSTs (17) are not counted by the quota and are excluded.
- A SHA URL costs 4 when the commit has not been fetched in the last 60 s (index step, runs 6 and 7 page-visit resolutions), because `git/commits/<sha>` is the only read that keeps the default HTTP cache (`cache-control: public, max-age=60`); `matching-refs` is `no-store` and `repos/<owner>/<repo>` was always a network call. That is why a run on the same commit within 60 s of another costs 3.
- Variance across the cells measured: none in the measured lookup (3 in all nine); the repository size (ky versus react) and branch versus SHA versus tag-pointing SHA made no difference to the count. The `matching-refs/<prefix>` reads are prefix-filtered and returned one page each (`rel="next"` never seen), so a very large number of refs matching a prefix would add pages: NOT_VERIFIED, no such cell was found or measured.
- Every reply in probe 1 was a non-latency reply for the protocol (`incomplete` for ky because the default build does not serve a partial index; `unsupported-language` for `package.json` cells): these are COST samples only. Latencies in the table are informational and are not a cold-click latency.

## Pre-prime confound and its mitigation

In probe 1 the page itself triggered a resolution about two seconds after load, before the worker was stopped: lazy chunk loaded by a trusted pointer event (the real cursor over the headed window, or the synthetic mouse move Chrome sends after layout) and `client.prime` ran. That resolution is the extra-calls column. It matters twice: it adds 1 to 4 calls per run that the founder protocol will also pay when a pointer enters the code lines (it is the prime of a real visit), and it pre-warms the HTTP cache for the commit and the worker memo, so the measured lookup can look cheaper than a click with no prior intent.

Runner changes made after probe 1: input events are dropped with `Input.setIgnoreInputEvents` for the page before navigation, `lazy.js` network requests are watched, and a run where `lazy.js` was requested before the measured lookup, or where the page is not `visible`, is classified invalid (`pre-primed`, `page-hidden`) and is never a latency. Result of the check (probe 2, Tier A build, fresh profile, `probe2.raw.json`, 3 cost-only runs): none of the three runs was pre-primed (`lazy.js` not requested before the lookup, page `visible`), the net log shows exactly the lookup's own calls and nothing before it, and the quota deltas match: react SHA **4** (repo-id, heads, tags, commit; fresh profile, commit not cached), ky branch **3**, ky SHA **4**. Latencies were 1,327, 761 and 793 ms, far above probe 1 (222 to 534 ms): in probe 1 the page-visit prime had already opened the TLS/HTTP/2 connection to api.github.com and warmed the DNS and the HTTP cache, so probe 1's lookup latencies understate a cold click that has no prior intent. This is informational (n=3, a cost probe, not a protocol sample).

## Schedule (computed with `coldClickRunner.mjs --plan`, reserve 5 calls per window, 30 s per run)

The extension budget (55 per hour, in memory) is reset by every worker stop, so under this protocol it does not protect the IP's 60 per hour. The runner checks `x-ratelimit-remaining` before every run and sleeps to `x-ratelimit-reset` plus 5 s otherwise.

| Definition of a run | Calls per run | Runs per window | Windows for 200 | Minimum wall clock | Calls in total |
|---|---|---|---|---|---|
| All cold, branch URL, or SHA URL with the commit cached (measured) | 3 | 18 | 12 | about 11 h | 600 |
| All cold, SHA URL, commit not cached (measured) | 4 | 13 | 16 | about 15 h | 800 |
| All cold, plus a page-visit prime paid per run (uncontrolled pointer, probe 1: mean 5.6 per run) | about 6 to 7 | 7 to 9 | 23 to 29 | about 22 to 28 h | 1,200 to 1,400 |
| v1h-style mix (about 50 cold primes in 200+ valid clicks, the rest answered from the held shard at 0 calls) | 3 to 4 per cold | 13 to 18 cold | 3 to 4 | about 2 to 3 h | 150 to 200 |

The last row applies only if the founder defines "run" as a click rather than a cold prime; that definition is the founder's, and the all-cold reading is the conservative default (decision for the founder, not made here). Windows are fixed hourly windows that end at `x-ratelimit-reset`, so the wall clock is `(windows - 1)` hours plus the run time; a batch started shortly before a reset can use two windows back to back.

## What can legitimately reduce the cost without weakening the protocol

| Option | Evidence | Effect | Protocol impact |
|---|---|---|---|
| Distinct repositories per run versus the same repository with cleared extension state | Same repository and commit, worker stopped each time: every run paid repo-id, heads and tags again (probe 1 runs 1 to 3). A worker stop loses the repository-id memo, so nothing is saved by switching repositories | none | none; use the same pinned commits |
| Keep one browser profile across runs (HTTP cache persists) | Only `git/commits/<sha>` is cacheable (60 s); the other three reads are `no-store` or uncacheable | SHA URL 4 to 3 within 60 s of a previous run on the same commit | Browser cache is part of a real session. Whether the founder counts it as a cold state is NOT decided here; the runner keeps the profile (documented) and reports cost per cell |
| ETag, `If-None-Match`, 304 | Measured: a 304 still raised `core.used` by 1 (anonymous, `git/commits`, n=1) | **none** | not an option |
| Anonymous quota of another network (a different egress IP) | NOT_VERIFIED, not attempted | would multiply windows | operator decision; not done |
| Authenticated requests | Extension has no token path; adding one is a product and permission change | would lift the limit to a per-user quota | Level 2; NOT_RUN |
| Cost paid on a measured lookup or on a prior step | Pre-prime evidence above: when intent happens before pointerdown the calls are spent before the click; with a zero-dwell click they are inside it | changes what is on the clock, not the calls | the founder's definition of lead time; see `COLD-LOOKUP-OPTIONS` section 2 |

## Runner

`tools/chrome-e2e/coldClickRunner.mjs` (live), `coldClickSchedule.mjs` (pure logic), `coldClickNetlog.mjs` (net-log reader), tests `coldClickSchedule.test.mjs` and `coldClickNetlog.test.mjs` (`node --test tools/chrome-e2e/cold*.test.mjs`; the existing `pyright-overlay-build.yml` job runs `tools/chrome-e2e/*.test.mjs`, so CI picks them up without a workflow edit).

- Resumable by file, not by scheduler: `--state <file>` starts, `--resume` continues; the state is written atomically after every run, must live outside git (refused otherwise), and holds every run's raw latency, quota readings, reply, document IP, the extension tree and `background.js` hashes, the git revision, the Chrome version and a per-run GitHub-state timestamp. **No automatic resumption exists**: the script sleeps to the reset while it keeps running; if it is stopped, run it again with `--resume`.
- Before every run it reads the quota (free) and runs only if `remaining - reserve` covers the cost; unreadable quota halts it (BLOCKED, exit 4); 5 invalid runs in a row halt it.
- A run is valid only if the worker was confirmed stopped, the throttle was 4, the reply was a served shard (`indexed` or `partial`), the page was visible and not pre-primed. `rate-limited` and `too-many-requests` replies are invalid, never a latency. A quota delta above 4 marks a run `contaminated` (other users of the IP), kept out of the cost statistics.
- Summary is `PARTIAL` until 200 valid runs; only then is `P95 <= 100 ms and max <= 100 ms` judged (`meetsP95AndMax`), the same criterion as `benchmarks/mvp1/v1h/stats.mjs`.
- Modes: `--plan --cost N`, `--etag-check`, `--probe --out file`, `--state file [--resume] [--runs N] [--stop-after K]`. Environment: `CHROME_BIN EXT_DIR PORT` (ports 9333, 9339, 9340, 3333 and 9350 are refused), optional `CELLS`, `PROFILE_DIR`.

## First live batch (partial, NOT the protocol result)

`go` script of this session: two invocations of `coldClickRunner.mjs --state ... --runs 200 --stop-after 4` (the second with `--resume`), Tier A build, one window (`core` 60 at the start, 20 left at the end; probe 2 11 calls, index 4, runs 25: 40 of 40 by net log and quota), `first-batch.state.json` (every raw latency, quota readings, reply, document IP, tags), `first-batch.summary.json`.

| Item | Value |
|---|---|
| Runs | 8 attempted, 8 valid (worker stopped every time, throttle 4, reply `partial`, page visible, not pre-primed, document IP github.com address, not loopback), 0 contaminated |
| Cell | `sindresorhus/ky@3541888`, `source/errors/HTTPError.ts`, SHA URL (one file) |
| Raw `cold_lookup_ms` | 354.6, 1076.0, 329.1, 790.8, 497.1, 273.4, 408.4, 282.9 |
| P50 / P95 / max (nearest rank, n=8) | 354.6 / 1076.0 / 1076.0 ms; 8 of 8 above 100 ms |
| Calls per run | 3, 3, 3, 4, 3, 3, 3, 3 (mean 3.125); the 4 is the run whose commit was no longer cached after more than 60 s |
| Status | **PARTIAL**: n=8 of 200, one cell, informational. P95 and the 100 ms criterion are not judged (`meetsP95AndMax: null`). Not the protocol result. |

It also exercised the resume path: the second invocation read the state file, kept the profile and the index marker (no second index), decided from a fresh quota reading, and continued at run 5.

## Limits and NOT_RUN

- NOT_RUN: the 200-run protocol; click to paint (pointer, scroll or navigation, paint); the zero-dwell and modelled-approach groups; multi-file and multi-symbol targets (the default cell is one indexed file); wrong-commit negative controls; headless; the hosted CI browser.
- The cost is from n=9 runs plus a second probe on one machine, one IP, one day, three repositories. The count is structural (three or four reads) rather than statistical, but a repository with enough refs under one prefix to need a second `matching-refs` page is NOT_VERIFIED.
- Throttle effect: the lookup latency is the worker round trip, dominated by worker start and API round trips; the page throttle changes only the page-side part. The headline latency numbers in this record are informational.
- `Input.setIgnoreInputEvents` is a runner device to keep stray OS pointer input from priming; its effect on the page's timing is NOT_VERIFIED. A future click-based harness must lift it before the dispatched click.
- Default build versus Tier A: with the default build a partial index is answered `incomplete` (probe 1), so a served sample needs either a Tier A build or a target that indexes completely. Which build is "the product build" for the gate is not decided here.
- The anonymous quota is shared with every other unauthenticated use of the egress IP; contamination is detected only as a delta above the cost ceiling.
- The 304-counts finding is one endpoint, one request pair; the GitHub documentation describes 304 as free for authenticated requests, and this measurement did not reproduce that for an anonymous one.
- The state file and profile were kept outside the repository (`/private/tmp/...`) and are not committed; raw probe JSON is committed next to this file.

## Provenance

| Item | Value |
|---|---|
| Base | `origin/mvp-1.0` @3b408743 |
| Extension (probe 1, default build) | tree sha256 `562446bce61b02972c03ccfe0209ca8a40c486dcc632ee9b7d21d462dc4dc4c6`, `background.js` sha256 `6dc6960251eda8f8d02134f4463b32808741aefe3ee088b97574eefe9a43a087` |
| Extension (Tier A build, probe 2 and the first batch) | tree sha256 `5ab34c1b2b88cd0b27b10ab26587fb456ab278fe9fc71adfdb13448cd3ae9094`, `background.js` sha256 `f9eed23fe9ee044cff88311657fe6ebb4e2f1783c87961a0954ef5299f7546bc`, built from `eeeea4c0` (runner revision; the extension sources are those of the base `3b408743`), `CODEBAX_SERVE_PARTIAL_TIER_A=1` |
| Chrome | Chrome for Testing 143.0.7499.4 |
| Repositories | `sindresorhus/ky@3541888878c4d303a8bc2ad61815f4e048f55a5d` (indexed), `facebook/react` (cost only, unindexed) |
| Date | 2026-12-08 (UTC) |
