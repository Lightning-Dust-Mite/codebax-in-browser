# CIB-20 V2: uninterrupted 100-navigation product-path session (2026-12-09)

Evidence record for the V2 growth criterion ("no monotonic growth over 100 navigation cycles").
Docs and data only; no source changed. Raw data was produced outside git by lane job
`v2-product-path-session` (20:56-21:57 local, 61.3 min).

## Verdict

**FAIL under the PROPOSED, UNRATIFIED growth parameters** (`parametersRatified: false`; founder
item 17 is pending). This is not a ratified V2 verdict. It is also **not** an extension-leak
finding: see "Honest reading".

| Series | Verdict | Measured | Net (last 10 - first 10) | Note |
|---|---|---|---|---|
| tree@pre (whole browser tree) | FAIL | 100/100 | +18.7 MB (bound 10 MB) | primary series |
| ext@post_+0s | PASS | 100/100 | -1.3 MB | primary series |
| ext@pre | NOT_VERIFIED | 1/100 | n/a | extension process torn down before the next baseline |
| ext@post_+30s | NOT_VERIFIED | 0/100 | n/a | extension process absent at +30 s in 100/100 navigations |
| Egress ledger | PASS (clean) | 100 navs | n/a | 0 unknown requests at the fixture; see limitation on unresolved names |
| Offscreen release <= 30 s | 100/100 observed and released in limit | | | 0 late, 0 not released, 0 alive at end, 0 overlaps |

Session outcome `complete`, one browser launch (pid 25375), no cleanup failures. Service worker
was deliberately stopped before navigations 10, 19, 28, ... to stay under the product's API cap
(see `perturbations` in the growth file).

## Setup

Build mvp-1.1 `9a13e9b2ecad650b1feeed7eca05e62d774f7fc1`, Google Chrome for Testing 143.0.7499.4
(macOS, x64, 12 cores, 16 GB), Node v24.20.0, extension tree sha256
`0914187a01e0a0ce49ef240a2bd087608d33950c8ce61ff70e322c01c8a9cae0`. A local TLS fixture is
mapped as github.com (and related hosts) with `--no-proxy-server`. Harness: chrome-e2e
`productPathRun.mjs`, a single uninterrupted session, so unlike the chunked runner it satisfies
the continuity requirement (no browser restart mid-run).

## Per-kind attribution (recomputed)

Pre-navigation samples, per-kind summed MB, mean of navigations 2-11 versus the last 10
(navigation 1 excluded as startup transient):

| Kind | Navs 2-11 | Last 10 | Change |
|---|---|---|---|
| browser | 58.8 | 71.0 | +12.2 |
| gpu-process | 32.3 | 40.4 | +8.1 |
| renderer | 86.0 | 90.4 | +4.4 |
| utility | 35.1 | 35.0 | -0.1 |

Eight processes at every pre sample from navigation 2 on (constant count). The
extension-bearing renderer (`renderer+ext`) appears as a separate kind only at navigation 1, so
extension-specific growth cannot be attributed from this run.

## Honest reading

Whole-browser tree growth is driven mainly by the browser and GPU processes (+20.3 MB of the +24.6 MB per-kind total; the official +18.7 MB uses first-10 versus last-10 including navigation 1, so the two windows differ). These are Chrome internals and the fixture page, not demonstrably the extension. Extension attribution is NOT_VERIFIED. The result is not
PASS, and it is not evidence of an extension leak.

## Limitations

- Single run, one host; Chrome for Testing on macOS only.
- Local fixture standing in for github.com.
- 10 MB detection floor over 100 navigations: drift below about 0.1 MB per navigation is invisible.
- Growth parameters are proposed and unratified (founder item 17).
- No run yet against the mvp-1.0 build.
- Not a substitute for shipping-browser verification (T9, owner decision).
- Egress: requests that never reach the fixture (failed name resolution) are invisible to the ledger; `--no-proxy-server` and the resolver map make them fail.
- Extension-process series other than ext@post_+0s are mostly unmeasured because the process is torn down between samples.

## Suggested follow-ups (not done here)

1. Recommended next experiment: a control run of the same session without the extension loaded, to separate browser/gpu baseline growth from anything extension-related.
2. Per-kind growth criterion proposal for founder item 17.
3. The same session on the mvp-1.0 build.

## Files and integrity

The raw files are copied unmodified (not trimmed). Verify with `shasum -a 256`:

```
0d0a39856e0a8d58f1ee484c3e35f045b5d6c077eff9c5dee23f8cbc733b330f  v2-product-path-session.json
24c6889cfa19399ebfacac44a421c61226b5bd0e1e84b8969d2001ecabd6e348  v2-product-path-session.growth.json
```

- `v2-product-path-session.json`: samples[] (name, cycle, mb, okCount, procs[{pid, kind, status, mb}]), provenance, ledger, egress.
- `v2-product-path-session.growth.json`: proposed-parameter judgement.
- `recompute_session.py`: read-only recomputation of the figures above from the raw files. Run `python3 -I recompute_session.py` in this directory; it prints the hashes, net growth per series and the per-kind table.
