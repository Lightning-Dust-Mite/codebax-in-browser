# CIB-63: Chrome 158 desktop run and device-validation plan (2026-12-12)

Status of this document: plan only. No browser was launched and nothing was installed or downloaded while writing it. Every result below is therefore NOT_RUN until a run is recorded under this directory.

Nothing here is product support. A desktop result is never mobile evidence.

## Environment audit (read-only, 2026-12-12)

| Item | Finding |
|---|---|
| Google Chrome (stable, installed) | 158.0.8127.108, `/Applications/Google Chrome.app`. The Chrome-for-Testing pin (`tools/chrome-e2e/chrome-for-testing.json`) is 158.0.8127.107: same major, patch differs by one. State both versions in any report. |
| Firefox | 161.0.1 (already covered by PR #451, `DESKTOP_REAL`) |
| Safari / safaridriver | Safari 26.6.1 present; `safaridriver` present; remote automation is probably not enabled (needs an administrator). |
| Android SDK | `emulator` binary and platform-tools present. No system image, no AVD, no cmdline-tools. |
| Xcode / iOS Simulator | Absent. |
| Playwright | Library in `~/.cache/codebax-toolchain/bench`; most browsers absent from its cache (run.mjs never downloads). |

## Per-criterion feasibility (CIB-63 acceptance)

| Criterion | Possible without owner action? | Plan | Status now |
|---|---|---|---|
| Machine-readable report, desktop Chromium, each entry labelled run-environment | Yes | Run the probe in system Chrome 158 (below). Existing Chromium 143 (Playwright build) evidence stays; 158 adds the pinned major. | Chromium 143: PASS (PR #357). Chrome 158: NOT_RUN |
| Desktop Firefox | Done | Stock Firefox 161.0.1, geckodriver (PR #451) | PASS as report, `DESKTOP_REAL` |
| WebKit via Playwright | Done | Playwright WebKit 26.0 (PRs #357, #451), `DESKTOP_EMULATION`, not Safari | PASS as report |
| Real Safari (macOS) | No, owner step | See "Owner-only items" | NOT_RUN |
| Simulator / emulator where possible | No, owner approval (host software install) | See "Owner-only items" | NOT_RUN |
| Real device | Only if the owner has one | Not available here | NOT_RUN |
| Documented mapping to design decisions | Done | `docs/discovery/mobile/runtime-capabilities.md` | PASS (docs) |
| No OS-background-restriction bypass, no keepalive hacks | Yes | The probe does not attempt either; the Chrome run changes nothing here | PASS (by construction of the probe) |

## What the Chrome 158 desktop run adds

It adds the pinned Chrome major as a branded stable binary (DESKTOP_REAL, Chromium 158, macOS, headless) next to the Playwright Chromium 143 build.

Two result files, both `environment: "desktop-proxy"` in the schema (the schema has no desktop-real value; the file carries `executable` and, when emulated, `emulation` fields, and its `note` states the truth):

1. Plain run. Label: DESKTOP_REAL Chromium 158. No emulation.
2. CDP-emulated run (`--cdp-emulation`). Label: DESKTOP_REAL Chromium 158 with CDP emulation. CPU throttling 4x, network latency 150 ms and about 1.6 Mbit/s down, device metrics 390x844 at DPR 3 with `mobile: true`, touch enabled. This is emulation of CPU speed, network and viewport only. It is not a phone, not a mobile engine, not mobile memory limits.

### What no emulation can provide (NOT_VERIFIED or DEFERRED, never PASS)

- Storage eviction (ITP 7-day cap, low-disk eviction) and real storage quota on a device.
- Process suspension and jetsam or low-memory-killer behaviour; memory pressure; `freeze`/`discard` events under real pressure.
- Mobile engine differences (iOS WebKit, Firefox for Android) and real touch hardware.
- Extension-context behaviour (the probe runs as a web page).
- Real mobile thermal and CPU characteristics (CDP 4x throttling only scales main-thread execution).

These rows stay NOT_VERIFIED (not run on a device) or DEFERRED (needs owner-provided environment). They are never reported as PASS from a desktop or emulated run.

## Exact Phase 2 command (not run yet)

Prerequisites: the heavy lane is free (`python3 ~/lightning-dust-mite/cbx-v2-product/tools/campaign/lane.py status` shows no held heavy window; `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` returns ADMIT) and the harness flags from the companion PR (branch `mvp1.1/CIB-63/feat/probe_chrome_flags`) are on the checkout used.

Run from the repo root. The server binds `127.0.0.1` only on an explicit port in 9500-9599 (never 9333, 9339, 9340, 3333 or 9350; the harness rejects anything outside 9500-9599). Playwright starts Chrome with a fresh temporary profile that it deletes on close; the command never touches `founder-test/chrome-profile*` and passes no user-data-dir. The binary is used in place; copying it is unnecessary.

```
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
OUT=docs/engineering/evidence/CIB-63/chrome-158-2026-12-12

node benchmarks/mobile-probe/run.mjs --engines chromium --executable-path "$CHROME" --port 9501 --out-dir "$OUT"
node benchmarks/mobile-probe/run.mjs --engines chromium --executable-path "$CHROME" --cdp-emulation --port 9502 --out-dir "$OUT"
```

Each run writes `chromium-<version>[-cdp-emulated]-<date>.json` (four CSP variants, schema-validated; exit status 1 if invalid). The runs are sequential (one browser at a time). Afterwards record `provenance.json` (Chrome version string, macOS version, harness commit, commands, exit statuses), add a README stating the labels above, and update the Chromium rows of `runtime-capabilities.md`.

## Owner-only items (exact steps)

1. Real Safari 26.6.1 (macOS, DESKTOP_REAL; still not iOS). Needs an administrator: in Safari, Settings > Advanced > enable "Show features for web developers"; then Develop menu > "Allow Remote Automation"; and run `sudo safaridriver --enable` once. After that an agent can drive Safari with a WebDriver run (a `run-webdriver.mjs` variant for safaridriver does not exist yet and would be its own change; the probe page is served from `127.0.0.1`). Safari WebDriver sessions use the visible Safari and a clean automation window; it is not headless.
2. Android emulator (labelled `emulator`). Needs a host software install, about 1 to 2 GB download, so owner approval first: install the Android command-line tools (`cmdline-tools` package) into the SDK; `sdkmanager "system-images;android-35;google_apis;arm64-v8a"` (arm64 for Apple Silicon); `avdmanager create avd -n cib63 -k "system-images;android-35;google_apis;arm64-v8a"`; start with `emulator -avd cib63`. Chrome on the emulator is then reachable by `adb forward` for CDP; Firefox for Android would need its own APK sideload. The API level and image choice are the owner's; confirm before download.
3. iOS Simulator. Needs full Xcode from the App Store (many GB, Apple ID), then `xcode-select -s` and a simulator runtime download. Owner only.
4. Real phone or tablet. Owner supplies the device and opens the probe page over the local network or a tunnel; results are copied back as the JSON the page produces.

Until an owner step is done, those criteria stay NOT_RUN, and the corresponding capability cells in `runtime-capabilities.md` stay docs-derived or UNKNOWN.
