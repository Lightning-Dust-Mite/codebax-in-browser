# CIB-20 V2: extension-idle arm, 100-navigation product-path session (2026-12-10)

Evidence record. Docs and data only; no source changed. It adds a fourth uninterrupted
100-navigation session, the **extension-idle arm** (extension loaded, no index request ever sent),
to the three already merged: extension run 1 (`../v2-product-path-session-2026-12-09/`), extension
rep2 and the no-extension control (`../v2-product-path-control-replicate-2026-12-10/`). Raw data
was produced outside git by a lane job; the idle files are copied here unmodified.

## Status of the parameters (initial operational, not final-ratified)

Founder decision 2026-12-10 (relayed in the CIB-20 evidence task; no separate durable record is
cited here) approves the **10 MB head/tail growth bound** and the **ten-consecutive-increasing-
samples rule** as **initial operational acceptance parameters, subject to independent
methodological verification**. They are approved initial parameters, not final-ratified; the
`parametersRatified: false` flag in every raw growth file is historical and is kept as produced.
The decision also requires, before any final product verdict, **lifecycle-matched no-extension and
extension-idle controls and independently reviewed replicates**. Current n: extension 2, control 1,
idle 1. Replicates of the control and idle arms are running in the lane and are **not part of this
record**. No PASS is claimed anywhere below while attribution or measurement validity is
unresolved.

## Results per arm

Verdicts are the unmodified `growth.json` verdicts under the initial parameters. Historical FAILs
are preserved verbatim.

| Arm | growth.json verdict | tree@pre net (last 10 - first 10, nav 1 included) | longest increasing run | Offscreen documents |
|---|---|---|---|---|
| Extension run 1 (#436) | **FAIL**: `tree@pre: net growth 18.7 MB exceeds 10 MB` | +18.7 MB | 6 | 100 seen, 100/100 released within 30 s, 0 alive at end |
| Extension rep2 | **FAIL**: `tree@pre: net growth 15.6 MB exceeds 10 MB` | +15.6 MB | 5 | 100 seen, 99/100 released within 30 s, 1 `notReleased` (nav 42, lived 149.9 s), 0 alive at end |
| Control (no extension) | printed `PASS`, no reasons | +2.5 MB | 4 | none by design (0 seen) |
| Extension idle | printed `PASS`, no reasons | +3.7 MB | 4 | none by design (0 seen; no index request sent) |

The control and idle `PASS` lines are only whole-browser-tree growth under the initial parameters
on arms that never indexed. They are **not extension results and not a V2 pass**. Extension-process
series (`ext@pre`, `ext@post_+0s`, `ext@post_+30s`) are NOT_VERIFIED in the idle arm (1, 1 and 0
of 100 measured). Navigations with **no ok extension process** (`extensionProcessAbsent` in each
growth.json, reproduced by the script):

| Arm | At baseline (`pre`) | At +30 s | Detail from the raw samples |
|---|---|---|---|
| Ext run 1 | 99/100 absent | 100/100 absent | ok `renderer+ext` at `pre` in nav 1 only; at +30 s no ok entry, 22 navigations list an `exited` entry |
| Ext rep2 | 98/100 absent | 99/100 absent | ok at `pre` in navs 1 and 43; at +30 s one ok entry (nav 42, the late-released offscreen document) and 28 `exited` entries |
| Control | 99/100 absent | 100/100 absent | ok at `pre` in nav 1 only; no entry at +30 s |
| Idle | 99/100 absent | 100/100 absent | ok at `pre` in nav 1 only; no entry at +30 s |

"Absent" here means no `ok` `renderer+ext` process; an `exited` entry is not counted as present.

## Per-kind growth (reproduced by `recompute_four_way.py`)

Per-kind MB summed over the `pre` sample of each navigation (status `ok` processes only); mean
over navigations 2-11 versus mean over the last 10 (navigation 1 excluded as startup transient).
The growth.json `tree@pre` net uses first 10 versus last 10 including navigation 1, so the two
windows differ by design.

| Kind | Ext run 1 | Ext rep2 | Control | Idle |
|---|---|---|---|---|
| browser | +12.2 | +10.9 | +2.2 | +2.5 |
| gpu-process | +8.1 | +6.2 | -0.6 | +1.6 |
| renderer | +4.4 | +3.8 | +3.1 | +4.7 |
| utility | -0.1 | +0.0 | -0.1 | -0.1 |
| renderer+ext | +0.0 (nav 1 only) | +0.0 (navs 1, 43 only) | +0.0 (nav 1 only) | +0.0 (nav 1 only) |
| **total** | **+24.6** | **+20.9** | **+4.6** | **+8.7** |

Idle minus control: browser +0.3, gpu-process +2.2, renderer +1.6, total +4.1.
Extension run 1 minus idle: browser +9.7, gpu-process +6.5, renderer -0.3, total +15.9.
Extension rep2 minus idle: browser +8.4, gpu-process +4.6, renderer -0.9, total +12.2.

### Cross-check

The coordinator's figures (ext run 1 total +24.6; idle total +8.7 with browser +2.5, gpu +1.6,
renderer +4.7; control total +4.6) were recomputed independently from the raw files with
`recompute_four_way.py` (stdlib only) and also by running
`tools/chrome-e2e/productPathCompare.mjs` (read the source: same `pre` samples, status `ok` only,
navigation 1 excluded, window = min(10, floor((100 - 1) / 2)) = 10). **All figures agree to one
decimal; no disagreement.** Note: `productPathCompare.mjs` prints `WARNING ... provenance.control
is not true` when the idle file is passed as its second argument, because the idle arm has an
extension loaded (`control: false`, `extensionIdle: true`); the tool only knows extension versus
no-extension, so the idle comparison is a manual use of it and the warning is expected.

## Honest reading (descriptive; attribution NOT_VERIFIED)

Extension-idle whole-tree growth (+8.7 MB per-kind total, +3.7 MB growth.json net) is close to the
no-extension control (+4.6, +2.5) and far below both active-extension sessions (+24.6, +20.9;
+18.7, +15.6). The browser and GPU processes carry most of the active-extension excess, while the
renderer series is similar in all four arms (+3.1 to +4.7). This **suggests** that the growth
tracks indexing activity (shard fetching and writes, offscreen create/destroy) rather than the
mere presence of the extension. It does not establish it:

- n = 1 for each control arm; there is no run-to-run noise estimate for either. Idle is about
  4 MB above control, which is of the same order as arm-to-arm difference that could be noise; the
  data cannot say.
- Extension and idle arms differ in indexing activity, service-worker traffic (400 API calls,
  100 tarballs vs 0) and offscreen churn together; the arms do not isolate which of these matters.
- Extension-process memory is mostly unmeasured, so the extension's own footprint is invisible.
- In every arm the service worker was already stopped before navigations 2-100 (`workerBefore`:
  99 `stopped`, 1 `unknown`), so the idle arm covers an extension that is loaded but dormant.
- The initial parameters are under independent methodological verification.

Attribution at process level, and the idle-versus-control question, are **NOT_VERIFIED**. This
is not called a leak and not a PASS.

## Provenance and perturbations

| Arm | Harness commit | Session window (local, from file times and span) | Browser pid | Deliberate perturbations | Processes at pre, navs 2-100 |
|---|---|---|---|---|---|
| Ext run 1 | `9a13e9b2ecad650b1feeed7eca05e62d774f7fc1` | 20:56-21:57, 61.2 min | 25375 | 11 service-worker stops | 8 constant |
| Ext rep2 | `fb09aa5ea3a3cc1263e4d658eabf678855eee7c6` | 23:38-00:42, 64.0 min | 31018 | 11 service-worker stops | 8, 9 at nav 43 only |
| Control | `fb09aa5ea3a3cc1263e4d658eabf678855eee7c6` | 22:26-23:27, 60.8 min | 38296 | none | 8 constant |
| Idle | `59d67eaf5a6fe637c576b15e210655bdc32ba378` | about 01:45-02:44, 58.7 min | 83659 | none | 8 constant |

- The idle window is derived (file time 02:44:17 minus the 58.7 min sample-clock span); the other
  windows are from the earlier READMEs.
- Extension tree sha256 is identical in run 1, rep2 and idle:
  `0914187a01e0a0ce49ef240a2bd087608d33950c8ce61ff70e322c01c8a9cae0` (10 files, version 0.0.0);
  `git diff 9a13e9b2 59d67eaf -- apps/extension` is empty. The harness differs: `59d67eaf` adds the
  `--extension-idle` arm and an opt-in per-navigation storage sampler (`sampleStorage: false` in this run, so
  no storage readings exist). The harness is therefore not byte-identical across the four arms.
- The idle ledger shows 0 api, 0 tarball, 100 page, 0 unknown requests; every navigation's
  `indexReply` is `skipped`. Chrome for Testing 143.0.7499.4, macOS 15.7.9 x64 (i7-8850H,
  12 cores, 16 GB), Node v24.20.0, local TLS fixture as github.com with `--no-proxy-server`.
- Extension arms had the service worker stopped before navigations 10, 19, 28, ... to stay under
  the product's API cap (see `perturbations` in the raw files). The control and idle arms needed
  no stops.

### Which arms were unperturbed (what can be verified)

- **Host load is not logged in any arm's raw files.** The raw provenance carries no load data, so
  "unperturbed" cannot be verified for any arm from the files.
- Known concurrent load: a worker ran a local full test pass (`pnpm test`) at an unknown time
  during the rep2 window (23:38-00:42), per the control-replicate record. Its effect is not
  quantified; rep2 is therefore **known perturbed**.
- Run 1, control and idle: no concurrent-load record exists; this is "none known", not "none".
  The idle arm ran after rep2 and the control; whether other workers were active during 01:45-02:44
  is not recorded here.
- Sessions ran sequentially, not interleaved, so order and thermal/host-state effects are possible.

## Requirement status (unchanged requirements; cite existing records)

The 30 MiB idle budget per tab, the 30 s offscreen reclamation and the 100-navigation
no-monotonic-growth requirements are **unchanged** (`docs/engineering/V2-REMAINING-PLAN.md`, "Not
changed by this plan").

| Requirement | Status | Source |
|---|---|---|
| 100 navigations, no monotonic growth, product path | Extension arms **FAIL** under the initial 10 MB bound (run 1 +18.7, rep2 +15.6; historical, preserved); control and idle printed PASS but are non-indexing arms; product-level verdict **NOT_VERIFIED** (attribution open, n=2/1/1, parameters under verification) | `../v2-product-path-session-2026-12-09/README.md`, `../v2-product-path-control-replicate-2026-12-10/README.md`, this record |
| Offscreen release within 30 s, product path | Run 1 100/100; rep2 99/100 with nav 42 `notReleased` (lived 149.9 s, cause not investigated); not exercised in control and idle (no offscreen document). No product-level verdict: **NOT_VERIFIED** | raw `growth.json` `release` blocks, control-replicate README |
| Release within 30 s, probe, matched control, 10 cycles | PASS (probe only); keep-alive literal 10 MB reading **FAIL 0/10** (history, retained verbatim) | `../v2-mvp10-head-2026-12-09/README.md`, `../v2-reclaim-2026-12-09/README.md` |
| 30 MiB idle budget per tab on the product | **NOT_VERIFIED** (whole-browser footprint, not a per-tab product measure); this record does not change it | `../v2-mvp10-head-2026-12-09/README.md` line "30 MiB idle budget per tab on the product", `../v2-reclaim-2026-12-09/README.md` |
| Product-level V2 | **NOT_VERIFIED** | same |
| Replicates of control and idle (lifecycle-matched controls, independent review) | **NOT_RUN** in this record; running in the lane | founder decision 2026-12-10 |

## Limitations

- n = 2 extension, 1 control, 1 idle; no noise estimate for the control arms.
- Sequential, not interleaved; host load not logged; rep2 known perturbed.
- Harness commit differs across arms (extension source identical).
- macOS, Chrome for Testing 143, local fixture only; branded Chrome and the live site not covered.
- 10 MB detection floor over 100 navigations; drift below about 0.1 MB per navigation is invisible.
- Per-kind window (navs 2-11 vs last 10) differs from the growth.json window (first 10 vs last 10).
- Egress ledger cannot see requests that fail name resolution.

## Files and integrity

Raw files are copied unmodified from `cbx-v2-product/tools/bench/dist/`. Verify with
`shasum -a 256`:

```
399e578160d017c4a899e00bb0319ad6da0334bfac7094d3a06eb09f677c3509  v2-product-path-session-idle.json
31c300230e1713ca07eb6bc4a730a8f05b7ab93b38dcc6a23e76a2abc47ec381  v2-product-path-session-idle.growth.json
```

`recompute_four_way.py` reads all four arms read-only (run 1, rep2 and control from their sibling
evidence directories), prints hashes, growth.json verdicts, tree@pre net, release counts,
offscreen lifetimes, process counts, per-kind tables and the differences. Run
`python3 -I recompute_four_way.py` in this directory; no network access.
