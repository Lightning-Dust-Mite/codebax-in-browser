# CIB-20 V2: control and extension-idle replicates, product-path sessions (2026-12-10)

Evidence record. Docs and data only; no source changed. It adds the second run of the no-extension
control (`control rep2`) and of the extension-idle arm (`idle rep2`), so each of the three arm
types now has n = 2 uninterrupted 100-navigation product-path sessions: extension active (run 1,
rep2), no-extension control (control, control rep2), extension idle (idle, idle rep2). Earlier
arms are in `../v2-product-path-session-2026-12-09/`, `../v2-product-path-control-replicate-2026-12-10/`
and `../v2-product-path-idle-arm-2026-12-10/`. The two new raw sessions were produced outside git
by lane jobs and are copied here unmodified (with their `.growth.json`).

## Status of the parameters (initial operational, not final-ratified)

Founder decision 2026-12-10 (relayed in the CIB-20 evidence task; no separate durable record is
cited here) approves the **10 MB head/tail growth bound** and the **ten-consecutive-increasing-
samples rule** as **initial operational acceptance parameters, subject to independent
methodological verification**. They are not final-ratified; `parametersRatified: false` in every
raw growth file is historical and kept as produced. Before any final product verdict the decision
requires lifecycle-matched no-extension and extension-idle controls and **independently reviewed
replicates**. The replicates exist now; the independent review (statistician review, founder item
C6) has **not** happened. No PASS is claimed below, and attribution and measurement validity are
unresolved.

## Results per arm (n = 2 / 2 / 2)

Verdicts are the unmodified `growth.json` verdicts. Historical FAILs are preserved verbatim.

| Arm | growth.json verdict | tree@pre net (nav 1 included) | longest increasing run | Offscreen documents |
|---|---|---|---|---|
| Ext run 1 | **FAIL**: net growth 18.7 MB exceeds 10 MB | +18.7 | 6 | 100 seen, 100/100 released within 30 s |
| Ext rep2 | **FAIL**: net growth 15.6 MB exceeds 10 MB | +15.6 | 5 | 100 seen, 99/100 within 30 s, 1 `notReleased` (nav 42, 149.9 s) |
| Control | printed `PASS` | +2.5 | 4 | none by design |
| Control rep2 | printed `PASS` | +8.1 | 5 | none by design (0 seen) |
| Idle | printed `PASS` | +3.7 | 4 | none by design |
| Idle rep2 | printed `PASS` | +5.3 | 4 | none by design (0 seen; no index request) |

Printed `PASS` on the four non-indexing arms is only whole-browser-tree growth under the initial
parameters on arms that never indexed. It is **not an extension result and not a V2 pass**.
Extension-process series (`ext@pre` etc.) are NOT_VERIFIED in the new arms (1 of 100 measured).
All six sessions: outcome `complete`, 0 cleanup failures, 0 overlaps, 0 offscreen alive at end,
0 unknown requests at the fixture. Ledgers: extension arms 400 api / 100 tarball / 100 page;
control and idle arms 0 api / 0 tarball / 100 page.

### Per-arm process absence (navigations with no ok extension process; reproduced by script)

| Arm | At baseline (`pre`) | At +30 s | Detail |
|---|---|---|---|
| Ext run 1 | 99/100 absent | 100/100 absent | ok `renderer+ext` at `pre` in nav 1 only; at +30 s 22 `exited` entries |
| Ext rep2 | 98/100 absent | 99/100 absent | ok at `pre` in navs 1 and 43; at +30 s one ok (nav 42) and 28 `exited` |
| Control | 99/100 absent | 100/100 absent | ok at `pre` in nav 1 only (at post_+0s too); no entry at +30 s |
| Control rep2 | 99/100 absent | 100/100 absent | same as control |
| Idle | 99/100 absent | 100/100 absent | same as control |
| Idle rep2 | 99/100 absent | 100/100 absent | same as control |

"Absent" means no `ok` `renderer+ext` process; an `exited` entry is not present. The control
arms have no extension, yet one `renderer+ext`-kind entry appears in nav 1; what that process is
was not investigated, and the table is reported as produced.

Process count at `pre`, navs 2-100: 8 in every nav of every arm, except ext rep2 (8 in 98 navs,
9 at nav 43 only). Offscreen lifetimes (extension arms only): run 1 n=100, median 0.48 s, max
1.0 s; rep2 n=100, median 0.48 s, max 149.9 s (nav 42); the four non-indexing arms created none.

## Per-kind growth (reproduced by `recompute_replicates.py`)

Per-kind MB summed over the `pre` sample of each navigation (status `ok` only); mean over
navigations 2-11 versus mean over the last 10 (nav 1 excluded). The growth.json `tree@pre` net
uses first 10 versus last 10 including nav 1, so the windows differ by design.

| Kind | Ext run 1 | Ext rep2 | Control | Control rep2 | Idle | Idle rep2 |
|---|---|---|---|---|---|---|
| browser | +12.2 | +10.9 | +2.2 | +3.1 | +2.5 | +2.6 |
| gpu-process | +8.1 | +6.2 | -0.6 | +2.4 | +1.6 | +2.9 |
| renderer | +4.4 | +3.8 | +3.1 | +4.6 | +4.7 | +4.9 |
| utility | -0.1 | +0.0 | -0.1 | +0.0 | -0.1 | -0.1 |
| renderer+ext | +0.0 | +0.0 | +0.0 | +0.0 | +0.0 | +0.0 |
| **total** | **+24.6** | **+20.9** | **+4.6** | **+10.1** | **+8.7** | **+10.3** |

Ranges (n = 2 per group; no inferential statistic is supported by two points):

| Group | browser | gpu-process | renderer | total |
|---|---|---|---|---|
| Extension active | +10.9 to +12.2 | +6.2 to +8.1 | +3.8 to +4.4 | +20.9 to +24.6 |
| Control | +2.2 to +3.1 | -0.6 to +2.4 | +3.1 to +4.6 | +4.6 to +10.1 |
| Extension idle | +2.5 to +2.6 | +1.6 to +2.9 | +4.7 to +4.9 | +8.7 to +10.3 |

### Cross-check

The coordinator's pre-computed totals (control +4.6, control rep2 +10.1 with browser +3.1, gpu
+2.4, renderer +4.6; idle +8.7, idle rep2 +10.3 with browser +2.6, gpu +2.9, renderer +4.9; ext
run 1 +24.6, ext rep2 +20.9) were recomputed independently from the raw files by
`recompute_replicates.py` (stdlib only) and by running `tools/chrome-e2e/productPathCompare.mjs`
(ext run 1 against control rep2 and against idle rep2; ext rep2 against idle rep2). **All figures
agree to one decimal; no disagreement.** `productPathCompare.mjs` prints a `provenance.control is
not true` warning when an idle file is passed as the control; that is expected (idle has an
extension loaded) and the use is manual.

## Honest reading (descriptive; attribution NOT_VERIFIED)

- The control arm's own run-to-run spread (+4.6 to +10.1 total) is as large as the gap between
  idle and control (idle +8.7 and +10.3). Idle is **indistinguishable from control within the
  observed noise**; the replicate removes the earlier reading of "idle about 4 MB above control",
  which turned out to be of the size of the control's own spread.
- The extension-active arms (+20.9, +24.6) are roughly 2-5 times the control and idle totals,
  mostly in the browser and GPU process kinds (+10.9 to +12.2 and +6.2 to +8.1, against +2.2 to
  +3.1 and -0.6 to +2.9 elsewhere). The renderer series is similar in every arm (+3.1 to +4.9).
  The historical tree@pre FAILs (+18.7, +15.6) stand.
- This is consistent with growth tracking indexing activity and not the mere presence of the
  extension. It does **not establish** attribution to the product's indexing path versus the
  harness: the arms differ together in indexing, service-worker traffic (400 API calls, 100
  tarballs vs 0), offscreen create/destroy and, for the extension arms, 11 deliberate service
  worker stops. The harness commit also differs across arms (below).
- Extension-process memory is largely unmeasured (the extension process is absent at nearly
  every baseline and at +30 s), so the extension's own footprint is not seen.
- Service worker was already stopped before navs 2-100 in the earlier arms; the same dormant-
  extension caveat applies to idle.
- n = 2 per arm supports ranges only; no mean, interval or significance statement is made.
- Missing methodological verification: the independent statistician review of the head/tail
  windowing, bound and run rule (founder item C6) is not done, and the parameters remain initial.

Attribution, the idle-versus-control question and any product-level verdict are **NOT_VERIFIED**.
This is not called a leak and not a PASS.

## Provenance and perturbations

| Arm | Harness commit | Session window (local, from file time and sample span) | Browser pid | Deliberate perturbations |
|---|---|---|---|---|
| Ext run 1 | `9a13e9b2ecad650b1feeed7eca05e62d774f7fc1` | 20:56-21:57, 61.2 min | 25375 | 11 service-worker stops |
| Ext rep2 | `fb09aa5ea3a3cc1263e4d658eabf678855eee7c6` | 23:38-00:42, 64.0 min | 31018 | 11 service-worker stops |
| Control | `fb09aa5ea3a3cc1263e4d658eabf678855eee7c6` | 22:26-23:27, 60.8 min | 38296 | none |
| Control rep2 | `59d67eaf5a6fe637c576b15e210655bdc32ba378` | about 06:44-07:43, 59.0 min | 51925 | none |
| Idle | `59d67eaf5a6fe637c576b15e210655bdc32ba378` | about 01:45-02:44, 58.7 min | 83659 | none |
| Idle rep2 | `59d67eaf5a6fe637c576b15e210655bdc32ba378` | about 07:43-08:42, 58.8 min | 15415 | none |

- The two new arms were run from the lane job definitions in `~/.cache/codebax-lane/jobs.json`
  (cwd `/Users/bryantliu/lightning-dust-mite/cbx-v2-product`, harness checkout at `59d67eaf`,
  weight heavy, window 85 min, both exit 0, status done). Exact argv, each with the `--out` path
  under `tools/bench/dist/` of that checkout:
  - `node tools/chrome-e2e/productPathRun.mjs --no-extension --navigations 100 --max-minutes 85 --out .../v2-product-path-session-control-rep2.json`
  - `node tools/chrome-e2e/productPathRun.mjs --extension-idle --navigations 100 --max-minutes 85 --out .../v2-product-path-session-idle-rep2.json`
- Window times are derived (file mtime 07:43 and 08:42 minus the sample-clock span); the job
  record's end times agree (07:43:26 and 08:42:30). idle rep2 followed control rep2 back to back.
- The extension tree sha256 is identical in run 1, rep2, idle and idle rep2:
  `0914187a01e0a0ce49ef240a2bd087608d33950c8ce61ff70e322c01c8a9cae0` (10 files, 0.0.0). The harness
  is not byte-identical across the six arms (three harness commits: `9a13e9b2`, `fb09aa5e`,
  `59d67eaf`); control and control rep2 differ in harness commit, so even the control pair is not
  harness-matched.
- Every arm: Chrome for Testing 143.0.7499.4, macOS 15.7.9 x64 (i7-8850H, 12 cores, 16 GB), Node
  v24.20.0, local TLS fixture as github.com, `sampleStorage: false` in the new arms.

### Which arms were unperturbed (what can be verified)

- **Host load is not logged in any arm's raw files**, so "unperturbed" is **NOT_VERIFIED** for
  every arm. The task brief states workers ran only light or focused work while the two new arms
  ran; that is a relayed statement, not evidence in the files, and a heavy build job may have
  overlapped at an unknown time. Treat control rep2 and idle rep2 as "none known", not "none".
- Ext rep2 is known perturbed (a local full test pass ran during its window, per the earlier
  control-replicate record); its effect is not quantified.
- Sessions ran sequentially, not interleaved, so order and thermal or host-state effects are
  possible; the two new arms ran consecutively in the early morning, the others in the evening.

## Requirement status (unchanged requirements)

The 30 MiB idle budget per tab, the 30 s offscreen reclamation and the uninterrupted
100-navigation no-monotonic-growth requirements are **unchanged**
(`docs/engineering/V2-REMAINING-PLAN.md`, "Not changed by this plan").

| Requirement | Status | Source |
|---|---|---|
| 100 navigations, no monotonic growth, product path | Extension arms **FAIL** under the initial 10 MB bound (+18.7, +15.6; historical, preserved); control and idle arms printed PASS but are non-indexing; product-level verdict **NOT_VERIFIED** (attribution open, n = 2/2/2, parameters under independent verification) | this record and earlier records |
| Offscreen release within 30 s, product path | Run 1 100/100; rep2 99/100 with nav 42 `notReleased`; not exercised in control and idle arms. No product-level verdict: **NOT_VERIFIED** | raw `growth.json` `release` blocks |
| Release within 30 s, probe, matched control, 10 cycles | PASS (probe only); keep-alive literal 10 MB reading **FAIL 0/10** (history, retained verbatim) | `../v2-mvp10-head-2026-12-09/README.md`, `../v2-reclaim-2026-12-09/README.md` |
| 30 MiB idle budget per tab on the product | **NOT_VERIFIED** (whole-browser footprint is not a per-tab measure) | same |
| Product-level V2 | **NOT_VERIFIED** | same |
| Independent review of replicates and parameters (C6) | **NOT_RUN** | founder decision 2026-12-10 |

## Next experiments (listed, NOT_RUN here)

1. Extension-active replicate on the current `mvp-1.1` build with harness `59d67eaf` or later, so
   the active arm is harness-matched to the new control and idle arms (the existing active runs
   used older harness commits).
2. A third replicate per arm (n = 3), run interleaved or in randomised order rather than
   sequentially, with host load (`load average`, other-process CPU) logged per navigation.
3. An indexing-only arm that disables offscreen release (or keeps the offscreen document), to
   separate indexing work from offscreen create/destroy churn; and an arm with the same API and
   tarball traffic but no offscreen document, if the product allows it.
4. Direct measurement of extension-process memory (service worker, offscreen document) to see
   the extension's own footprint rather than inferring it from browser and GPU kinds.
5. Independent statistician review of windowing, bound and run rule (C6) before any ratification
   or product verdict; fix the analysis plan before the new runs.
6. Investigate the nav 42 `notReleased` offscreen document of ext rep2 (149.9 s lifetime).

## Limitations

- n = 2 per arm; no noise estimate beyond the observed range.
- Sequential, not interleaved; host load not logged; ext rep2 known perturbed.
- Three harness commits across the six arms; extension source identical where loaded.
- macOS, Chrome for Testing 143, local fixture only; branded Chrome and the live site not covered.
- 10 MB detection floor over 100 navigations; drift below about 0.1 MB per navigation is invisible.
- Per-kind window (navs 2-11 vs last 10) differs from the growth.json window (first 10 vs last 10).
- Egress ledger cannot see requests that fail name resolution.

## Files and integrity

Raw files are copied unmodified from `cbx-v2-product/tools/bench/dist/`. Verify with
`shasum -a 256`:

```
43099e7fdee8d31542548ed6342a0978e7fd2a3c33f65611fdfb9e4d96802371  v2-product-path-session-control-rep2.json
1682e21b520a3a0e1aef87fc23d92577cc7d8733a44ec2a8c32f1baad42aa9fc  v2-product-path-session-control-rep2.growth.json
0d5938b90fe1a2b507ef59a510e7434801014b303dd6d5bfd904246df6fbb387  v2-product-path-session-idle-rep2.json
9a02bfe4d7e38846713fa6428d48064b294c0d45c7761f65b81f4cbb4528d433  v2-product-path-session-idle-rep2.growth.json
```

`recompute_replicates.py` reads all six arms read-only (earlier arms from their sibling evidence
directories), prints hashes, verdicts, provenance, release counts, offscreen lifetimes, process
counts and absence, per-kind tables, group ranges and differences. Run
`python3 -I recompute_replicates.py` in this directory; no network access.
