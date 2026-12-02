# V1: modifier-click to painted result on a real github.com blob page (CIB-19)

Status: **NOT_VERIFIED** (preliminary probe-level data; read the limits first). The "cold click <= 100 ms" requirement is neither demonstrated nor refuted for the product: it is refuted for transport A (service-worker message) in this probe, and not refuted for transports B and C in this probe, with the measurement floor and gaps below.

## What was measured
- Page: `https://github.com/pallets-eco/blinker/blob/c3364059663df1ddce32799d6b1922af89a345f6/src/blinker/base.py` (real github.com, live React code view), token `NamedSignal` usage at line 494 whose definition is line 464.
- Probe extension (`v1-coldclick/`, throwaway, MV3): a content script on `https://github.com/*/blob/*` hit-tests the clicked token and looks up its definition line in a shard of about 1,500 name->line entries keyed by repo, commit SHA and path (the SHA comes from the URL, so a different commit never hits). Result is painted by scrolling to and outlining the target line.
- Transports (variant): **A** service-worker `runtime.sendMessage` lookup (shard in `chrome.storage.local`, SW idle-terminated by waiting 40 s between clicks, no debugger attached to the SW), **B** direct `chrome.storage.local` read from the content script, **C** shard preloaded into content-script memory.
- Timing: from the click event's `timeStamp` to two consecutive `requestAnimationFrame` callbacks after the highlight (a rendered-completion proxy). Click is a synthetic CDP `Input.dispatchMouseEvent` with the platform modifier, over the PAGE websocket only (no attachment to the extension, which would keep the SW alive).
- Conditions: headless Chromium 143 (Playwright chromium-1200), CPU throttled 4x via `Emulation.setCPUThrottlingRate`, Intel Mac (i7-8850H, 16 GiB, macOS 15.7.9). One load of the page per run; clicks reuse the page.
- Harness: `run_v1.mjs` (JS, archived-pending-port like the V2 harness; the typed successor belongs in `tools/bench`), data in `v1-data/`.

## Results (ms; raw in `v1-data/{A,B,C}-headless.json`)
| variant | clicks | P50 | P95 | max | over 100 ms | service worker woke |
|---|---|---|---|---|---|---|
| A: SW message, SW idle-terminated | 10 | 165 | 379 | 379 | 6 of 10 | 5 of 10 (median 216 ms when woken, 32.6 ms when not) |
| B: `chrome.storage.local` read in the content script | 30 | 32.3 | 48.2 | 222.2 | 1 of 30 | not used |
| C: shard in content-script memory | 30 | 32.0 | 34.0 | 80.5 | 0 of 30 | not used |

Reading (limited): a service-worker round trip after idle termination costs about 130-350 ms under this throttle and is the dominant cost; reading storage directly or holding the shard in the content script stays near the measurement floor. This is consistent with the ADR-0002 topology (content-script-resident shards, no SW on the click path).

## Limits and what is NOT verified
- **Measurement floor:** two animation frames at 60 Hz is about 33 ms, so about 32 ms is the floor of this metric, not product latency. Differences below that cannot be resolved.
- **Small n:** A has 10 clicks (P95 of 10 samples is the maximum). B and C have 30. The required repeated-run protocol (P50/P95/max over many runs and several tokens/files) is NOT done. The 222 ms outlier in B (first click) and 80 ms in C are single observations, unexplained.
- **Headless only.** A headed run was not done (headed runs lost the service worker in earlier V2 attempts; unexplained). Throttle emulation is not the same as slower hardware.
- **One file, one token, one commit.** No SPA navigation (Turbo-style soft navigation between files), no stale-index rejection test (the SHA-in-key logic exists but was not exercised by a negative control), no multi-candidate case.
- **SW termination is inferred** from a start counter (`sw_starts`) incremented by the SW script, not observed directly; for variant A, 5 of 10 clicks found the SW already running despite the 40 s wait (so "cold" and "warm" SW both appear in the data and are reported separately above).
- **Shard realism:** about 1,500 entries built from one file plus padding; real shards (per repo snapshot, loaded lazily) are not measured.
- **No keep-alive hacks** were used in the probe. The extension was never attached to by CDP.
- **Rendered completion** is approximated by two rAFs, not by a compositor/paint timestamp.
- github.com served HTTP 503 to the automated browser earlier in the session; the harness aborts with an explicit "github-unavailable" error in that case (see `v1-data/blocked-github-503/`, kept as evidence) and the run chain was resumed once a single gentle probe returned 200. No evasion was used.

## Reproduction
`node benchmarks/mvp1/run_v1.mjs <ext dir> <A|B|C> <clicks> <idle_s> <out.json> [headed]` with Playwright resolvable and `PLAYWRIGHT_BROWSERS_PATH` set; requires `gh` for the pinned file contents (shard source) and network access to github.com.
