# CIB-109 proposal: wiring the Chromium-family golden lane into CI (owner step)

Status: proposal only. `.github/workflows/**` is protected and is not edited by this change.

## What exists

`tools/chrome-e2e/golden/chromiumLane.mjs` runs the shared golden registry (`cli.mjs --layer g1`, unchanged) against a selectable
Chromium-family binary: `--browser cft|chrome|edge|brave|arc`, `--binary PATH`, or the per-browser env var (`CHROME_BIN`,
`CHROME_INSTALLED_BIN`, `EDGE_BIN`, `BRAVE_BIN`, `ARC_BIN`). It never downloads a browser. It writes `chromium-lane-report.json` with
browser name, version and a sha256 of the binary path (the path itself is not recorded).

Status model: absent binary gives every scenario NOT_RUN (exit 3); a binary whose `--version` fails, or a run with no runner report, gives
BLOCKED (exit 2); PASS only comes from a fresh judged run of the shared runner and is never upgraded by the lane. Scenario ids and negative
controls (`--negative-control NAME`) are those of the shared registry. `--port N` refuses 9333, 9339, 9340, 3333 and 9350.

## Owner steps (not done here)

1. Add a non-required job running, with no browser: `pnpm test:e2e:golden:unit` (includes `chromiumLane.test.mjs`) and
   `node tools/chrome-e2e/golden/chromiumLane.mjs --browser edge --plan` (expected exit 3, all NOT_RUN on a runner without Edge).
2. Add a matrix job `browser: [cft, chrome, edge, brave]` that installs the browser on the runner, sets its env var and runs
   `pnpm test:e2e:golden:chromium-lane -- --browser $browser --out out/$browser`; upload `out/$browser/chromium-lane-report.json`.
   Keep non-required until a branded build is shown to load the unpacked extension: recent branded Chrome and Edge ignore
   `--load-extension`, so those lanes are expected BLOCKED or FAIL, and only Chrome for Testing is the reference lane today.
3. Gate on the lane's exit code per browser; do not treat NOT_RUN (3) as success.
