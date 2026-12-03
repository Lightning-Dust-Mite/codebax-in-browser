# V1 headed harness (CIB-19 follow-up)

Status: **harness only. No measurement has been taken** (NOT_RUN). Founder decision 8 (2026-12-03): the indexed cold click keeps P95 AND max <= 100 ms;
at least 200 headed, real-browser, multi-file, multi-symbol measurements are needed before any P99-versus-max distinction. Variant A already fails
(see `../V1-RESULTS.md`); this harness continues B and C (and re-runs A as the reference). It supersedes nothing: `../run_v1.mjs` is unchanged.

## What a run does (per variant, `run_v1_headed.mjs`)
1. Loads `targets.json` (8 pinned `github.com/<repo>/blob/<40-hex sha>/<path>` files: 4 Python, 4 TypeScript, from `pallets/itsdangerous`, `pallets-eco/blinker`, `unjs/ufo`, `unjs/consola`). Pinned file bytes are fetched once each with `gh api` (api.github.com, cached in `--cache-dir`, sha256 recorded).
2. Picks tokens by a deterministic rule (`tokens.mjs`, id `v1h-token-rule-1`, recorded per file in the output): identifiers defined exactly once, length >= 4, with a usage line >= 5 lines from the definition; ranked by `sha256(sha:path:name)`; 5 per file; usage line = smallest `sha256(sha:path:name:line)`. A click on the usage must scroll to the definition line, otherwise it does not count as a valid measurement.
3. Hard navigation, one page load per file; 5 tokens x 6 rounds = 30 clicks per load, 8 loads = **240 hard-navigation clicks per variant** (>= 200 required). The first click after each load is flagged `first_click_after_navigation`.
4. Soft navigation (`soft_nav_pairs`): after a pair's first file, navigate to the second file through the in-page link (file tree link when present, otherwise an injected same-origin anchor; the method is recorded). A page-world marker proves no reload happened (`soft_effective`). If the document was reloaded the clicks are labelled `soft_nav_attempt_reloaded`, not `soft_nav`. 2 rounds x 5 tokens per soft navigation. Variant C preloads the shard on route change (outside timing), like a route-watching product.
5. Stale-SHA negative controls (`stale_controls`): load an older commit of a pinned file and click. **Expected behaviour: REFUSED, never ANSWERED.** Mode `absent`: no shard exists for that key, expected reason `no-shard-for-key`. Mode `poisoned`: the pinned-SHA shard is planted under the stale key; the identity check inside the payload (repo, sha, path vs the URL) must refuse with `shard-identity-mismatch`. A control passes only if every click is REFUSED for the expected reason; otherwise exit code 3.

## Per-click record (`clicks[]`)
`variant, case (hard_nav|soft_nav|soft_nav_attempt_reloaded), file_id, lang, repo, path, sha, token, def_line, usage_line, shard_bytes, shard_entries, round, click_index_in_page, first_click_after_navigation (and the content script's own count), sw_woke, sw_start_events, idle_s, outcome (ANSWERED|REFUSED|MISS), correct, visibility, focused`, plus the decomposition, all in ms from the click event `timeStamp`:

| field | meaning |
|---|---|
| `input_delay_ms` | event timeStamp to handler start (input queueing) |
| `intent_ms` | to the identifier under the pointer being resolved (hit-testing, layout reads) |
| `lookup_start_ms` | to the moment the lookup begins |
| `lookup_ms` | lookup duration (storage read / SW message / memory, plus JSON parse and identity check) |
| `scroll_ms` | synchronous scroll and highlight cost |
| `ms` | to two consecutive animation frames after the result (total) |

`sw_woke` is derived from events, not a counter: the service worker reports `sw_start` to the harness server on every start; a click is "woke" when a start event arrives from the click dispatch until 500 ms after the result. The worker is never attached to over CDP.

## Output JSON
`conditions` records the exact setup: headed or headless, `cpu_throttle_rate` (null = none) and its note, idle seconds, navigation delay, window size, every Chromium flag, Chromium version, OS, CPU, memory, Node, start time, targets file sha256, harness git HEAD, token rule. `stats` comes from `stats.mjs`: nearest-rank P50, P95, max, count over 100 ms, `meets_p95_and_max` (an observation on that sample, never a verification), overall and by case, first click vs rest, SW woke, file, language, plus decomposition for first clicks vs others. **P99 appears only when n >= 200, labelled `P99 nearest-rank, n=<n>`**; below that the field says it is withheld. Only valid measurements (ANSWERED and the correct definition line) enter statistics; the rest are counted by reason.

Headed notes: the harness passes `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling` and brings the page to front; `visibility`/`focused` are recorded per click so a throttled, occluded window is visible in the data. Run on a logged-in desktop session and do not use the machine during a run. Headed runs lost the service worker in earlier V2 attempts (unexplained); B and C do not need it, A will show it via `sw_woke`.

CPU throttle: off by default. Optional `--cpu-throttle <n>` (CDP, page target only, not the extension); the value is recorded. Do not mix throttled and unthrottled results in one statistic.

## Politeness to github.com
One tab, one page load at a time, at least `--nav-delay-s` (default 20 s) between page loads, about 12 loads per variant (8 hard, 2 soft, 2 stale) and about 36 per campaign, a 30 s gap between variants, no retries (two consecutive navigation failures abort the run), no crawling or API use against the web UI, source bytes fetched once from api.github.com and cached. A GitHub error page ("Unicorn", rate limit) aborts with exit code 4 and is reported BLOCKED, not as a measurement.

## Launch (do not launch while heavy admission refuses)
```
python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy     # must exit 0
bash benchmarks/mvp1/v1h/run_v1_headed_all.sh            # prints the plan only
bash benchmarks/mvp1/v1h/run_v1_headed_all.sh --launch   # A, B, C sequentially, each behind admission, under campaign_resume.py run-marked
node benchmarks/mvp1/v1h/run_v1_headed.mjs --variant B --headed --out /tmp/B.json     # a single variant, by hand
```
Idle defaults: A waits 40 s before each click (260 clicks, about 3 h), B and C 3 s. Needs `gh` authenticated and Playwright resolvable (`PLAYWRIGHT_BROWSERS_PATH`) for the pinned Chromium. The completion marker id is `cib19-v1-headed-<UTC stamp>` (override `MARKER_ID`, `[A-Za-z0-9_-]+`).

Unit tests (light, no browser, no network): `node --test benchmarks/mvp1/v1h/stats.test.mjs benchmarks/mvp1/v1h/tokens.test.mjs`.

## Not covered (still NOT_VERIFIED after a successful run)
One machine and one browser build; the two-rAF metric has a floor near 33 ms; the shard is built by regex from one file plus padding (real per-snapshot lazy shards are not measured); no multi-candidate case (ambiguous names are excluded from the shard); the soft-navigation trigger is a programmatic click on a link, not a human click; token accuracy of the regex index is not part of this harness.
