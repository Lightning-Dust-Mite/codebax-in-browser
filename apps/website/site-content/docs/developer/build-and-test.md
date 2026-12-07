---
title: Build and test
sidebar_position: 3
---

All commands run from the repository root. The scripts below exist in the root `package.json` and
`apps/extension/package.json` at `main` `063af8a`; the CI step list is in `.github/workflows/ci.yml`.

## Install

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @codebax/extension exec wxt prepare
```

`--ignore-scripts` matches CI. `wxt prepare` generates the WXT types that the typecheck needs.

## The four checks CI runs

```sh
pnpm lint        # biome check --error-on-warnings --diagnostic-level=warn .
pnpm typecheck   # tsc --noEmit for apps and tools, except the website
pnpm test        # vitest run for apps and tools, except the website
pnpm build       # wxt build, then the post-build gates (see below)
```

`pnpm lint` reports only warnings and errors; every rule keeps its severity and warnings still fail the run. `pnpm lint:all` also prints the info-level diagnostics (such as `useLiteralKeys`), which never fail the run.

The root `typecheck`, `test` and `build` scripts filter out `@codebax/website`, so a website problem never runs inside the extension job.

`pnpm build` in `apps/extension` runs `wxt build`, then `copyPyEngine.ts`, `thirdPartyNotices.ts` and
`check-built.ts`. The last one is the built-output gate: sizes, manifest and import checks on the real bundle. The
output is `apps/extension/.output/chrome-mv3/`.

## Run a smaller slice

```sh
pnpm --filter @codebax/extension test -- src/lazy
```

The `src/lazy` form is the one used in PR #243 to run the click-path unit tests. Unit tests use happy-dom with
recording fakes of `location`, `chrome` and `navigator`. They cannot check layout-dependent behaviour such as
`caretPositionFromPoint`; that is only seen in a real browser.

## Repository-level tests

```sh
node --test tools/quality-gates/*.test.mjs   # exclusion guard, tool boundaries, licences, built output
node --test tools/chrome-e2e/harness.test.mjs
node --test tools/panel-driver/*.test.mjs
node tools/quality-gates/builtOutput.mjs apps/extension/.output/chrome-mv3
```

The last command needs a finished build. CI runs it right after `pnpm build`.

## The website

```sh
pnpm --filter @codebax/website typecheck
pnpm --filter @codebax/website build
pnpm --filter @codebax/website check:output
```

No hosted job builds the website yet (ADR-0015 section 7 plans one). A website build in CI is NOT_RUN, so a green
extension CI says nothing about the site.

## Resource caution

`pnpm install`, `pnpm build` and the browser harness are not light on a shared laptop. The project's measurements of
which commands were admitted or refused are in the
[workload classification](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/WORKLOAD-CLASSIFICATION.md)
note. Hosted CI is the verification venue for heavy checks.

## What is not covered by these commands

- Accuracy of definitions and references (Gate B is NOT_RUN).
- Behaviour on live github.com, on a Mac, or on a real device.
- The 30 MiB memory budget.

See the [evidence index](../evidence/index.md) for the status of each claim.
