# V1: modifier-click to painted result on a real github.com blob page (CIB-19)

Status: **NOT_VERIFIED** (preliminary probe-level data; read the limits first). The "cold click <= 100 ms" requirement is neither demonstrated nor refuted for the product. In this probe transport A (service-worker message) exceeded 100 ms in 6 of 10 clicks (5 with a service-worker restart, plus one unexplained 165 ms click without one); transports B and C stayed under 100 ms in 29 of 30 and 30 of 30 clicks, near the measurement floor. Headless, n=10/30/30, one file and one token: see the limits.

## What was measured
- Page: `https://github.com/pallets-eco/blinker/blob/c3364059663df1ddce32799d6b1922af89a345f6/src/blinker/base.py` (real github.com, live React code view), token `NamedSignal` usage at line 494 whose definition is line 464.
- Probe extension (`v1-coldclick/`, throwaway, MV3): a content script on `https://github.com/*/blob/*` hit-tests the clicked token and looks up its definition line in a shard of about 1,500 name->line entries keyed by repo, commit SHA and path (the SHA comes from the URL, so a different commit never hits). Result is painted by scrolling to and outlining the target line.
- Transports (variant): **A** service-worker `runtime.sendMessage` lookup (shard in `chrome.storage.local`, SW idle-terminated by waiting 40 s between clicks, no debugger attached to the SW), **B** direct `chrome.storage.local` read from the content script, **C** shard preloaded into content-script memory.
- Timing: from the click event's `timeStamp` to two consecutive `requestAnimationFrame` callbacks after the highlight (a rendered-completion proxy). The timed region includes the content script's hit-testing (layout reads), the lookup, `scrollIntoView` and the outline. Click is a synthetic CDP `Input.dispatchMouseEvent` with the platform modifier, over the PAGE websocket only (no attachment to the extension, which would keep the SW alive).
- Conditions: headless Chromium 143 (Playwright chromium-1200), CPU throttled 4x via `Emulation.setCPUThrottlingRate`, Intel Mac (i7-8850H, 16 GiB, macOS 15.7.9). One load of the page per run; clicks reuse the page.
- Harness: `run_v1.mjs` (JS, archived-pending-port like the V2 harness; the typed successor belongs in `tools/bench`), data in `v1-data/`.

## Results (ms; raw in `v1-data/{A,B,C}-headless.json`; P50 is the median, P95 is nearest-rank `ceil(0.95 n)`, so the P95 of 10 samples is the maximum; linear interpolation would give 312.9, 47.75 and 33.8 for A, B and C)
| variant | clicks | P50 | P95 | max | over 100 ms | service worker woke |
|---|---|---|---|---|---|---|
| A: SW message, SW idle-terminated | 10 | 165 | 379 | 379 | 6 of 10 | 5 of 10 (median 216 ms when woken, 32.6 ms when not) |
| B: `chrome.storage.local` read in the content script | 30 | 32.3 | 48.2 | 222.2 | 1 of 30 | not used |
| C: shard in content-script memory | 30 | 32.0 | 34.0 | 80.5 | 0 of 30 | not used |

Reading (limited): in the 5 clicks where the service worker had restarted, the click took 165-379 ms (median 216), about 130-350 ms above the floor; for A this is plausibly dominated by service-worker start and message passing, but that rests on 5 samples from one headless run. Reading storage directly or holding the shard in the content script stayed near the measurement floor. This does not contradict the ADR-0002 topology (content-script-resident shards, no SW on the click path); it does not test shard size, several files, or SPA navigation.

`sw_woke` is an unreliable cold/warm label: it compares a start counter (written by an asynchronous storage get-then-set in the SW) read before and after the click, which is racy. One A click (run 9) was labelled not woken yet took 165 ms, and the not-woken group is 31.4, 31.7, 32.6, 33.1 and 165 ms. That click is unexplained. The 4x CPU throttle is applied to the PAGE target only, not to the extension service worker, so A's service-worker start cost is not throttled; the A figures therefore say little about slow hardware.

## Limits and what is NOT verified
- **Measurement floor:** two animation frames at 60 Hz is about 33 ms, so about 32 ms is the floor of this metric, not product latency. Differences below that cannot be resolved.
- **Small n:** A has 10 clicks (P95 of 10 samples is the maximum). B and C have 30. The required repeated-run protocol (P50/P95/max over many runs and several tokens/files) is NOT done. The 222 ms outlier in B (first click) and 80 ms in C are single observations, unexplained.
- **Headless only.** A headed run was not done (headed runs lost the service worker in earlier V2 attempts; unexplained). Throttle emulation is not the same as slower hardware.
- **One file, one token, one commit.** No SPA navigation (Turbo-style soft navigation between files), no stale-index rejection test (the SHA-in-key logic exists but was not exercised by a negative control), no multi-candidate case.
- **SW termination is inferred** from a start counter (`sw_starts`) incremented by the SW script, not observed directly; for variant A, 5 of 10 clicks found the SW already running despite the 40 s wait (so "cold" and "warm" SW both appear in the data and are reported separately above).
- **Shard realism:** about 1,500 entries built from one file plus padding; real shards (per repo snapshot, loaded lazily) are not measured.
- **No keep-alive hacks** were used in the probe. The extension was never attached to by CDP.
- **Rendered completion** is approximated by two rAFs, not by a compositor/paint timestamp.
- github.com served HTTP 503 ("Unicorn!" page) to the automated browser earlier in the session. `v1-data/blocked-github-503/B-headless.json` is kept as evidence: it is a run from BEFORE the title check existed, in which all 30 clicks errored with "token row never settled in viewport" and the note records the page title "Unicorn! · GitHub". The harness now aborts with an explicit "github-unavailable" error on that title and exits non-zero when no click produced a timing. A watcher then retried one page load every 20 minutes and resumed the chain on the first HTTP 200. No evasion was used.

## Reproduction
`node benchmarks/mvp1/run_v1.mjs <ext dir> <A|B|C> <clicks> <idle_s> <out.json> [headed]` with Playwright resolvable and `PLAYWRIGHT_BROWSERS_PATH` set; requires `gh` for the pinned file contents (shard source) and network access to github.com.

## Run 2 (2026-12-03): n = 30 per variant, headless, github.com reachable again
Status: **NOT_VERIFIED for the product criterion; variant A does not pass.** Same harness, page, token, 4x CPU throttle and headless Chromium 143 as above (raw: `v1-data/run2/{A,B,C}-headless.json`). The founder decision of 2026-12-03 keeps the requirement at P95 AND max <= 100 ms for the indexed cold click and does not allow relaxing it from headless data.

| variant | n | P50 | P95 (nearest rank) | max | over 100 ms | service worker woke |
|---|---|---|---|---|---|---|
| A: service-worker message, worker idle-terminated (40 s) | 30 | 215.1 | 280.9 | 342.5 | 28 of 30 | 28 of 30 |
| B: `chrome.storage.local` read in the content script | 30 | 32.3 | 68.0 | 158.6 | 1 of 30 | not used |
| C: shard in content-script memory | 30 | 31.9 | 113.0 | 114.3 | 2 of 30 | not used |

Reading (limited):
- A fails the requirement by a wide margin in this setup: 28 of 30 clicks are over 100 ms, and the two fast clicks (32.2 and 46.3 ms) are the ones where the worker had not been terminated. This supports keeping shards out of the service-worker path (ADR-0002 decision 2) but is one headless run on one file and one symbol. Neither B nor C meets P95 and max <= 100 ms in this run (B max 158.6 ms; C P95 113.0 ms, max 114.3 ms), so no variant is verified.
- B and C have a median at the measurement floor (about 32 ms, two animation frames at 60 Hz). Both have outliers above 100 ms: B's first click took 158.6 ms; C's first click took 114.3 ms and click 19 took 113.0 ms (others 98.4, 96.0, 75.4, 61.4). With n = 30 the nearest-rank P95 is the 29th value, so for C it is 113.0 ms and for B 68.0 ms. On this data neither B nor C meets "P95 and max <= 100 ms"; whether that is a property of the transport, of the first click after page load, or of the 4x throttle on this machine cannot be told apart from these runs.
- In this run the first click is the slowest or near-slowest for B and C (158.6 and 114.3 ms against a rest-of-run median of about 32 ms), which suggests a one-time first-use cost; the product needs the first click after navigation to meet the bound.

## What is still required (founder decision 2026-12-03)
- Headed, real-browser runs with multiple files and multiple symbols, including soft navigation and a stale-SHA negative control; at least 200 headed measurements before any evidence-based distinction between P99 and max is proposed. Headed runs lost the service worker in earlier V2 attempts (unexplained): headed variant B and C do not need the worker.
- A decomposition of the first-click cost (hit-testing, layout reads, shard lookup, scroll, paint) to see whether it is controllable.
- NOT_VERIFIED here: everything in "Limits" above except that github.com is reachable again; one machine, one file, one token, one commit, 4x throttle emulation.
