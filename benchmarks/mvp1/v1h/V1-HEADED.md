# V1 headed harness (CIB-19 follow-up)

Status: **harness only. No measurement has been taken** (NOT_RUN). Founder decision 8 (2026-12-03): the indexed cold click keeps P95 AND max <= 100 ms;
at least 200 headed, real-browser, multi-file, multi-symbol measurements are needed before any P99-versus-max distinction. Variant A already fails
(see `../V1-RESULTS.md`); this harness continues B and C (and re-runs A as the reference). `../run_v1.mjs` is unchanged.

## What the metric is (and is not)
`pointerdown_to_paint_ms`: the pointerdown event `timeStamp` to two consecutive animation frames after the result is applied (floor about 33 ms at 60 Hz). It is **not click-to-result**: it starts at pointerdown, not at click/mouseup. CDP dispatches `mouseMoved`, `mousePressed`, `mouseReleased` back-to-back (no human dwell), so the release and CDP traffic can land inside the timed region. The harness leaves 600 ms of silence after the press before it first polls for the result, so polling does not run inside the timed region of normal clicks; slower clicks may still be perturbed by the poll and the release. Both are declared perturbations, not corrected.

## What a run does (per variant, `run_v1_headed.mjs`)
1. Loads `targets.json` (8 pinned `github.com/<repo>/blob/<40-hex sha>/<path>` files: 4 Python, 4 TypeScript; `pallets/itsdangerous`, `pallets-eco/blinker`, `unjs/ufo`, `unjs/consola`). Pinned file bytes are fetched once each with `gh api` (api.github.com, cached, sha256 recorded).
2. Picks tokens by a deterministic rule (`tokens.mjs`, `v1h-token-rule-1`, recorded): identifiers defined exactly once, length >= 4, with a usage line >= 5 lines from the definition, ranked by `sha256(sha:path:name)`, 5 per file. A click on the usage must scroll to the definition line to count as valid.
3. **Cold samples.** The gated group is the first click after every navigation. Per variant: 5 visits x 8 files = 40 hard navigations (one page load each, each followed by 5 tokens x 2 reps = 10 clicks), plus one soft navigation per pair per visit (2 pairs x 5 = 10, each followed by 10 clicks) = **50 cold first clicks** and about 500 headline clicks (>= 200 valid required). The gate needs `--min-cold` (default 40) cold samples. For variant A the "cold after SW idle" group (clicks where the worker restarted) is gated separately.
4. Soft navigation (`soft_nav_pairs`) through the in-page link (file-tree link, else an injected anchor; method recorded). A page-world marker proves no reload (`soft_effective`); otherwise the case is `soft_nav_attempt_reloaded`. Variant C preloads the shard on route change outside timing.
5. Aux probes (non-headline, first visit only): one multi-candidate name (defined twice, so not in the shard) and one imported name (no definition in the file). Expected outcome MISS. They are reported in `aux_probe_cases_not_headline` and never enter any statistic.
6. Stale-SHA negative controls. **Expected behaviour: REFUSED, never ANSWERED.** `absent`: no shard for the key (`no-shard-for-key`). `poisoned`: the pinned shard planted under the stale key; the payload's own repo/sha/path check must refuse (`shard-identity-mismatch`). Statuses are distinct: `PASS_REFUSED`, `FAIL_ANSWERED`, `FAIL_NOT_REFUSED`, `NOT_RUN` (navigation failed, no click ran, or the run ended before the controls). A branch-name URL (`/blob/main/...`) is out of scope: the probe never resolves a ref to a SHA and answers REFUSED `no-sha-in-url`.

## Statistics and the gate (`stats.mjs`)
- Nearest-rank P50/P95, max, count over 100 ms. P99 only when n >= 200 **and** the samples are independent; warm repeats and "overall" are dependent (same pages and tokens), so their P99 is always withheld, with the reason. Each group reports `distinct_file_token_pairs` next to n.
- Headline statistics use valid measurements (ANSWERED, correct line, timed). **`gate.cold_*.meets_p95_and_max` is `false` if any headline click is not valid, and `null` (not decidable) if the cold n is below `--min-cold`, or any click had a hidden or unfocused page or unknown visibility.** `gate.blockers` lists why. `all_clicks` counts every failed, timed-out, wrong-line or refused click as over the threshold. `meets_*` is an observation on this sample, never a verification of the product requirement.
- Per-click `visibility`, `focused`, `dpr`, `refresh_hz` are recorded and grouped (`by_visibility_focus`).
- Exit codes: 0 ok; 1 error; 2 too few valid; 3 control FAILED; 4 github.com unavailable (BLOCKED); 5 some headline click not valid; 6 too few cold; 7 controls NOT_RUN; 130/143 interrupted.

## Per-click record
`case, file_id, lang, repo, path, sha, token, def_line, usage_line, expect, shard_bytes, shard_entries, visit, round, click_index_in_page, first_click_after_navigation, sw_woke, sw_start_events, idle_s, outcome, correct, as_expected, visibility, focused, dpr, refresh_hz`, and the decomposition in ms from the pointerdown timeStamp: `input_delay_ms`, `intent_ms` (identifier resolved), `lookup_start_ms`, `lookup_ms`, `scroll_ms`, `pointerdown_to_paint_ms`. `sw_woke` comes from `sw_start` events the worker reports to the harness server (the worker is never attached to). The output also carries `conditions` (headed, throttle, idle, flags, Chromium, OS, CPU, memory, targets hash, harness git HEAD), `scope_limits[]`, `warnings[]` (variant A warns when most valid clicks were not SW-cold), and is written atomically every 10 clicks and at the end (also on SIGINT/SIGTERM).

## Politeness to github.com
One tab, one page load at a time, at least `--nav-delay-s` (default 20 s) between page loads, no retries (two consecutive navigation failures abort; 5 consecutive click errors abort), no crawling, source bytes fetched once from api.github.com and cached. Per variant: 40 hard + 10 soft + 2 stale = 52 page loads; per campaign about 156, over roughly 8 hours, about one load per 3 minutes on average. A GitHub error page aborts with exit 4 (BLOCKED).

## Launch (not while heavy admission refuses)
```
python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy     # must exit 0
bash benchmarks/mvp1/v1h/run_v1_headed_all.sh            # prints the plan only
bash benchmarks/mvp1/v1h/run_v1_headed_all.sh --launch   # A, B, C sequentially, each behind admission, under campaign_resume.py run-marked
node benchmarks/mvp1/v1h/run_v1_headed.mjs --variant B --headed --out /tmp/B.json     # a single variant, by hand
```
Run time (estimate, not measured): about 500 clicks per variant. A waits 40 s before each click: roughly 6 to 7 hours; B and C wait 3 s: roughly 1 hour each; plus 30 s between variants. Total about 8 to 9 hours. Raising `--visits` adds one page load (>= 20 s) and one cold sample per file per visit. Needs `gh` authenticated and Playwright resolvable (`PLAYWRIGHT_BROWSERS_PATH`), a logged-in desktop session, and no other use of the machine. The probe talks to `--port` (the harness serves Chromium a copy of the extension with the service-worker port rewritten); the CDP port is chosen by Chromium and read from the profile's `DevToolsActivePort`. Marker id `cib19-v1-headed-<UTC stamp>` (override `MARKER_ID`, `[A-Za-z0-9_-]+`, validated before anything starts). Raw output (`benchmarks/mvp1/v1-data/headed-*/`) is gitignored.

Unit tests (light, no browser, no network): `node --test benchmarks/mvp1/v1h/*.test.mjs`.

## Not covered (still NOT_VERIFIED after a successful run)
See `scope_limits[]` in every output (`scope.mjs`): regex-built padded shard; `correct` judged by the harness's own regex index (circular); single-candidate local names only; one machine and browser build; programmatic soft navigation; pointerdown trigger and dependence of samples.
