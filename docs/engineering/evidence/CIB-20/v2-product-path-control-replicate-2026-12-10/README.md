# CIB-20 V2: no-extension control and extension replicate, 100-navigation product-path sessions (2026-12-10)

Evidence record. Docs and data only; no source changed. It adds two uninterrupted 100-navigation
sessions to the first extension session already merged in #436
(`../v2-product-path-session-2026-12-09/`): a **no-extension control** (lane job 22:26-23:27) and a
**second extension session, "rep2"** (23:38-00:42). Raw data was produced outside git by lane jobs.

## Verdicts (PROPOSED, UNRATIFIED parameters; founder item 17 is pending)

All three `growth.json` files carry `parametersRatified: false`. Nothing here is a ratified V2
verdict. This is **not a leak finding and not a PASS** for the V2 growth criterion.

| Session | growth.json verdict | tree@pre net (last 10 - first 10) | ext@post_+0s | ext@pre / ext@post_+30s |
|---|---|---|---|---|
| Extension run 1 (#436) | **FAIL** | +18.7 MB (bound 10 MB) | PASS, -1.3 MB | NOT_VERIFIED / NOT_VERIFIED |
| Extension rep2 | **FAIL** | +15.6 MB (bound 10 MB) | PASS, -1.2 MB | NOT_VERIFIED (2/100 measured) / NOT_VERIFIED (1/100) |
| Control (no extension) | verdict printed as `PASS` (no reasons) | +2.5 MB | NOT_VERIFIED (no extension) | NOT_VERIFIED / NOT_VERIFIED |

The control's `PASS` is only whole-tree growth under the proposed parameters on a browser with no
extension loaded; it is not an extension result and not a V2 pass. Extension attribution at
process level is **NOT_VERIFIED** (see "Honest reading").

Other per-session facts: all three sessions `complete`, one browser launch each, no cleanup
failures, no offscreen overlaps, 0 offscreen documents alive at end, 0 unknown requests at the
fixture. Offscreen release within 30 s: run 1 100/100; rep2 **99/100** (navigation 42: offscreen
document lived 149.9 s and was destroyed late, flagged `notReleased` in rep2's growth file; cause
not investigated); control n/a (nothing indexed, 0 offscreen documents by design).

## Per-kind growth (reproduced by `recompute_three_way.py`)

Window definition: per-kind MB summed over the `pre` sample of each navigation (status `ok`
processes only); mean over **navigations 2-11** versus mean over the **last 10 navigations**
(navigation 1 excluded as startup transient). The growth.json `tree@pre` net uses first 10 versus
last 10 including navigation 1, so the two windows differ by design.

| Kind | Ext run 1 | Ext rep2 | Control |
|---|---|---|---|
| browser | +12.2 | +10.9 | +2.2 |
| gpu-process | +8.1 | +6.2 | -0.6 |
| renderer | +4.4 | +3.8 | +3.1 |
| utility | -0.1 | +0.0 | -0.1 |
| renderer+ext | +0.0 (present at nav 1 only) | +0.0 (present at navs 1 and 43 only) | +0.0 (nav 1 only; no extension) |
| **total** | **+24.6** | **+20.9** | **+4.6** |

Reproduced independently from the raw files with a Python recomputation, and cross-checked with
the merged `tools/chrome-e2e/productPathCompare.mjs` (#437): extension minus control for rep2 is
browser +8.7, gpu-process +6.8, renderer +0.7, total +16.3; for run 1 it is browser +10.0,
gpu-process +8.7, renderer +1.3, total +20.0. Process count is 8 at every pre sample from
navigation 2 in run 1 and the control; rep2 has 9 at navigation 43 only.

## Honest reading

Both extension sessions grow by roughly 16-25 MB of summed per-kind footprint over 100
navigations while the single control grows by about 5 MB, and the difference is concentrated in
the **browser** and **GPU** processes, not the page renderer. That is consistent with the
extension's presence (or its indexing activity) coupling to browser-process memory, but it does
not show it: n=2 extension and n=1 control, no run-to-run noise estimate for the control, and the
confounds below. Extension-process attribution is **NOT_VERIFIED**: `ext@pre` is mostly
unmeasured (the extension process is torn down before the next baseline) and the extension
renderer does not appear as a separate kind after navigation 1. This is not called a leak, and
the numbers are not a PASS.

Not separable here: the control had **no index messaging at all** (ledger: 0 api, 0 tarball,
100 page requests; no `index` request sent), so "extension loaded" and "indexing activity
(fetching, shard writes)" differ together between arms.

## Setup and provenance

- Build: harness/commit `fb09aa5ea3a3cc1263e4d658eabf678855eee7c6` for control and rep2; run 1
  used `9a13e9b2ecad650b1feeed7eca05e62d774f7fc1`. `git diff 9a13e9b2 fb09aa5e -- apps/extension`
  is empty, and the extension tree sha256 is identical in run 1 and rep2:
  `0914187a01e0a0ce49ef240a2bd087608d33950c8ce61ff70e322c01c8a9cae0` (10 files, version 0.0.0).
  The harness (`productPathRun.mjs`, `productPathLib.mjs`) did change between the two commits (the
  control mode was added), so the harness is not byte-identical across runs.
- Google Chrome for Testing 143.0.7499.4, macOS 15.7.9, x64 (i7-8850H, 12 cores, 16 GB), Node v24.20.0.
- Local TLS fixture mapped as github.com, api.github.com, codeload.github.com, `--no-proxy-server`;
  browser pids 38296 (control), 31018 (rep2). Control: `provenance.control: true`, `extension: null`.
- Service worker was deliberately stopped periodically to stay under the product's API cap (see
  `perturbations` in the raw files).

## Confounds and limitations (disclosed)

- **Concurrent host load, unquantified.** A worker ran a local full test pass (`pnpm test`) on
  the same machine at an unknown time during the rep2 window (23:38-00:42), and other light
  processes ran. Its effect was not measured and cannot be excluded. Lane admission policy was
  ADMIT/hysteresis at session start; load during the sessions was not logged. The control window
  is not known to have had the same load. The rep2 navigation-42 offscreen release outlier is
  noted but not attributed to this.
- n=2 extension, n=1 control; no estimate of run-to-run variation for the control.
- Sessions were run sequentially, not interleaved (order/thermal/host-state effects are possible).
- macOS and Chrome for Testing 143 only; branded Chrome and other OS are not covered.
- Local fixture standing in for github.com; the live site is not exercised.
- 10 MB detection floor over 100 navigations: drift below about 0.1 MB per navigation is invisible.
- Extension-process series other than `ext@post_+0s` are mostly unmeasured (see above).
- Growth parameters are proposed and unratified (founder item 17); the control is not a pass criterion.
- Harness commit differs between run 1 and the other two sessions (extension source identical).
- Egress ledger cannot see requests that fail name resolution.

## Recommended next experiments (not done here)

1. **Third arm: extension loaded, no indexing** (same session, same build, no index messaging) to
   separate "extension present" from "indexing activity".
2. **Per-navigation storage estimate sampling** (`navigator.storage.estimate()` usage breakdown,
   IndexedDB and cache) to test the hypothesis that browser-process growth is shard-store
   IndexedDB rather than a retained object.
3. More replicates of the control and extension arms, interleaved, with host load logged, to get a
   noise estimate; then per-kind growth criterion proposal for founder item 17.

## Files and integrity

Raw files are copied unmodified from `cbx-v2-product/tools/bench/dist/`. Verify with `shasum -a 256`:

```
9d18ce5979bc3609c09673e8193471e6ca7dd6122f65a3f46d9c21ac82a5337c  v2-product-path-session-control.json
e1d2de22e88fb73ad1652febe8916979314df4231fb263b075a24660daa07ce0  v2-product-path-session-control.growth.json
c18126a1c1c2d4f568c385e9f906f46cb0e57352bd8ff96f291b34920ca07bdc  v2-product-path-session-rep2.json
85443971e6ad6929a96144dd98860e6f928280eb2c711ef28fa8fc95c2e80c0c  v2-product-path-session-rep2.growth.json
```

Run 1 hashes (in `../v2-product-path-session-2026-12-09/`): `0d0a3985...b330f` (session),
`24c6889c...e348` (growth).

`recompute_three_way.py` reads all three sessions read-only and prints hashes, growth.json
verdicts, tree@pre net, release counts, per-kind tables and the three-way summary. Run
`python3 -I recompute_three_way.py` in this directory.
