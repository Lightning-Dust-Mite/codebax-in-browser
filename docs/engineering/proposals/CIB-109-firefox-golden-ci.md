# CIB-109 proposal: wiring the Firefox golden lane into CI (owner step)

Status: proposal only. `.github/workflows/**` is protected and is not edited by CIB-109.

## What exists

- `tools/chrome-e2e/golden/browsers.mjs`: the browser-adapter seam. Which browsers run which scenario is declared by stable scenario id,
  outside `scenarios.mjs` (change-controlled, GOLDEN-JOURNEYS.md "Change control for golden tests"), so no golden literal changed.
  Chromium is derived from the registry (judged on G1), so Chromium behaviour is unchanged. Unit test: `pnpm test:e2e:golden:unit`.
- `tools/chrome-e2e/golden/firefoxLane.mjs`: the Firefox runner. `--plan` needs no browser (every scenario NOT_RUN with its reason). A live run
  reuses `productRun.mjs` (CIB-152: own temp profile, loopback fixture server on an ephemeral port, no founder ports, no github.com).
  Unit test: `pnpm test:e2e:golden:unit` (includes firefoxLane.test.mjs).

## Honest status model

Only GJ-TS-INDEX-002 has an observable half in Firefox today (the real job reaches phase complete). It is reported NOT_VERIFIED with
the unobserved half named, never PASS. Every other scenario is NOT_RUN with the reason (no in-page card driver on a fixture page).
The Firefox lane therefore cannot yet turn a golden scenario PASS; the follow-up is a WebDriver card driver (alt-click, buttons, Escape,
Open) on the fixture github.com page, which then lets entries in `FIREFOX` become `{ gap }`-free with real judges.

## Owner steps (not done here)

1. Add a non-required CI job running `node tools/chrome-e2e/golden/firefoxLane.mjs --plan` and `pnpm test:e2e:golden:unit` (no browser).
2. Optional, later: a job that installs Firefox and geckodriver and runs the live lane; keep it non-required until the card driver exists.
3. Add `"test:e2e:golden:firefox"` to the root `package.json` scripts if desired.

Live run in this PR: NOT_RUN (no geckodriver or built Firefox extension in the toolchain cache; the Playwright Firefox is a patched build
that geckodriver cannot drive).
