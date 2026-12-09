# CIB-38 proposal: wire the tools gates into CI, close the typecheck gaps, regression thresholds

Status: PROPOSAL. Every item below needs an edit to a protected path (`.github/workflows/**`, `tools/quality-gates/**`) or a new workspace package, so none is applied by the CIB-38 gates PR.

## 1. Run the new checks per PR (needs `.github/workflows/ci.yml`)
Add beside the existing `node --test tools/quality-gates/*.test.mjs` step:

```yaml
      - name: Tools gates (typecheck coverage, test wiring, bare imports, seeded errors)
        run: node --test tools/tooling-checks/*.test.mjs
```

It must run after `pnpm install --frozen-lockfile --ignore-scripts` (the seeded tests call the local `biome` and `tsc`; they skip, and say so, when those binaries are missing). Cost today: about 10 s (the seeded tests run biome and tsc). Until this step exists, nothing in hosted CI executes `tools/tooling-checks`, and the ticket's "CI fails on a seeded lint/type error in tools" is only shown locally.

## 2. Run the tests that no per-PR gate runs (needs `ci.yml`)
Today `tools/chrome-e2e/extras/`, `extras-late/`, `live-canary/` and `tools/ticket-id/` tests run in no workflow (`kind: none` in `tools/tooling-checks/exclusions.json`), and most `tools/chrome-e2e/*.test.mjs` run only in the path-filtered `pyright-overlay-build.yml`. Proposed: `node --test tools/chrome-e2e/*.test.mjs tools/chrome-e2e/extras/*.test.mjs tools/ticket-id/*.test.mjs` in the fast tier, then delete the matching exclusion entries (the test fails until you do, so the manifest cannot rot). `extras-late` and `live-canary` first need a check that they are offline.

## 3. Type-check the TypeScript that no tsc run sees
`tools/chrome-e2e/swHarness.ts` and `tools/fixture-preview/*.ts` have no package or tsconfig. Two options, both need review:
- A root `tsconfig.tools.json` including those files, run by a new root script `typecheck:tools-extra` (no new workspace package, no lockfile change). Recommended.
- A new workspace package each (adds a lockfile importer entry; `pnpm -r typecheck` then picks it up without a CI edit).
`checkJs` for the `.mjs` tools is a larger step (hundreds of implicit-any findings are likely; NOT_VERIFIED, never measured) and is not proposed for MVP 1.0.

## 4. Reproducible build in CI (needs a workflow)
`node tools/tooling-checks/repro-build.mjs` takes about 25 s locally (two extension builds). Proposed as a step in the `ci.yml` job after the build, or a separate scheduled job. It only proves same-runner determinism; cross-runner reproducibility is a separate question.

## 5. Performance regression thresholds (design only)
The only threshold today is the 5 KB gzip content-script budget. Nothing else has a baseline in the repository that a hosted runner can reproduce, and tier 2 numbers come from the measurement host only (see "Why tier 2 is not hosted CI" in QUALITY-GATES.md). Proposal: a committed `baseline.json` per metric that hosted CI can measure deterministically (built bytes per chunk, gzip size per chunk, file count), a tolerance per metric, and a check that fails on growth beyond tolerance and requires a reviewed baseline edit to raise it. Timing and memory stay tier 2 and non-gating. Needs a founder/owner decision on which sizes are budgets (initial JS is already budgeted; lazy and offscreen chunks are not). Not implemented.

## 6. Hosted seeded-error evidence
Open a throwaway PR (never merged) that adds `debugger;` to a `tools/bench` file and a number-to-string assignment to a `tools/scorer` file and record that `ci` fails at the Lint and Typecheck steps. NOT_RUN here because it needs a pushed throwaway branch and CI minutes the owner has not authorised.
