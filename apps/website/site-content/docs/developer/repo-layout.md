---
title: Repository layout
sidebar_position: 2
---

The repository is a pnpm monorepo (`pnpm-workspace.yaml` globs `apps/*`). Node 22.18 or newer is required
(`engines` in the root `package.json`); CI uses Node 24 and pnpm 12.25.1.

## Applications

| Path | What it is |
|---|---|
| `apps/extension` | The Chromium Manifest V3 extension, built with WXT. |
| `apps/website` | This Docusaurus site. It is isolated from the extension and is not part of the root build, test or typecheck scripts. |

## Inside the extension

| Path | Role |
|---|---|
| `entrypoints/content.ts` | The dormant bootstrap content script for `https://github.com/*`. |
| `entrypoints/lazy.ts` | Entry of the single lazy chunk, built as `lazy.js`. |
| `entrypoints/background.ts` | The service worker. It routes messages and holds no long-lived state. |
| `entrypoints/offscreen/` | The offscreen document that hosts the analyzers. |
| `entrypoints/pyWorker.ts` | The Python analysis worker, built only when a Python engine is supplied. |
| `entrypoints/options/` | The options page for index management. |
| `src/lazy/` | Everything bundled into `lazy.js`: click handling, lookup, navigation guards, the usages panel. |
| `src/sw/` | Service-worker logic: shard queries, usages queries, index jobs, call budgets. |
| `src/indexer/`, `src/analyzer/` | The TypeScript and Python indexers and the messaging around them. |
| `src/store/`, `src/snapshot/` | The IndexedDB shard store and the snapshot download and extraction. |
| `src/gates/` | Build-time gates (manifest lint, size, import boundaries). Protected path. |
| `scripts/` | Build steps run after the bundler, including `check-built.ts`. |

## Tools and tests

| Path | Role |
|---|---|
| `tools/chrome-e2e` | The hosted real-Chrome harness and its fixtures. |
| `tools/quality-gates` | Repository-level gates: lint exclusions, tool boundaries, licences, built output, vulnerabilities. Protected path. |
| `tools/bench`, `tools/scorer` | Measurement and scoring helpers for accuracy and latency work. |
| `tools/pyright-browser` | The scripted Pyright browser build used for the Python engine. |
| `tools/panel-driver`, `tools/fixture-preview`, `tools/campaign` | Supporting tools with their own tests, run in CI where noted in the quality gates page. |
| `.github/workflows` | `ci.yml`, `chrome-e2e.yml`, `pyright-overlay-build.yml` and `native-panel.yml`. Protected path. |

## Documents

| Path | Role |
|---|---|
| `docs/discovery/adr` | Architecture decision records. See the [ADR index](../adr/index.md). |
| `docs/engineering` | Engineering notes: dev build, hosted e2e, quality gates, snapshot caps, licence inventory. |
| `docs/discovery` | Discovery results and the founder decision records. |

Source of this page: the directory tree of `main` at `063af8a` and `.github/workflows`. The layout changes; check
the tree if a path is missing.
