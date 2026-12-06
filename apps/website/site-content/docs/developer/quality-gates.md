---
title: Quality gates
sidebar_position: 5
---

A gate is an automated check that fails the build or the pull request. This page lists what each one enforces and
where it lives. The canonical description, with all limits, is
[QUALITY-GATES.md](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/QUALITY-GATES.md).

## Gates that run on every pull request

| Gate | Enforces | Source |
|---|---|---|
| Whitespace and secrets scan | `git diff --check`; no home paths or credential-like strings in tracked files | `ci.yml` |
| Lint and types | Biome with warnings as errors; strict `tsc` | `pnpm lint`, `pnpm typecheck` |
| Unit tests | vitest for the extension and tools; Python unit tests for the scorer | `pnpm test`, `ci.yml` |
| Size gate | Bootstrap at most 5 KiB gzip; `lazy.js` at most 17920 B gzip; bootstrap plus chunk at most 51200 B; offscreen scripts at most 1600000 B gzip and 4800000 B raw | `src/gates/size-gate.ts`, `built-gate.ts` |
| Manifest lint | Permissions are exactly `offscreen`; host permission is `codeload.github.com` only; the extension-pages CSP equals one exact string; the only web-accessible file is `lazy.js` | `src/gates/manifest-lint.ts` |
| Chunk lint | `lazy.js` may hold at most one `chrome.runtime.sendMessage(identifier)`, one `location.assign(identifier)` and one `location.reload()`. Any variation fails | `lintChunk` in `manifest-lint.ts` |
| Import boundaries | Shipped code may not import Node built-ins, tooling, tests or bare packages other than `wxt` | `src/gates/boundaries.ts` |
| Tool boundaries | Tools may not import app code, other tools or benchmarks outside a reviewed allow-list | `tools/quality-gates/tool-boundaries.mjs` |
| Lint exclusions | Every JS or TS file that Biome skips must be named in `exclusions.json` | `tools/quality-gates/coverage.mjs` |
| Built-output scan | No build-time-only package name and no unaccepted licence marker in the built files | `tools/quality-gates/builtOutput.mjs` |

## Gates whose tests run but whose command does not

| Gate | State |
|---|---|
| Licence gate (`licences.mjs`) | Its unit tests run in CI. The command itself is not a CI step yet. |
| Vulnerability gate (`vulnerabilities.mjs`) | Its unit tests run in CI. It evaluates a report file and is not wired; no real `pnpm audit` result has been evaluated (NOT_VERIFIED). |

## Why a gate is not proof

A gate is a text or structure check. The chunk lint reads raw text and cannot see identifier escapes or names built from
strings. The real controls are the runtime guards: the navigation guard, user-activation checks and the service
worker's sender check. The engineering blog post "When our own security gate had holes" describes two real flaws that review found in the
chunk lint.

## Protected paths

`apps/extension/src/gates/**`, `tools/quality-gates/**` and `.github/workflows/**` define what the gates and CI accept.
Changes to them are made only with explicit owner authorization, and each such pull request states its authority and
its independent review. See [Contributing](./contributing.md).
