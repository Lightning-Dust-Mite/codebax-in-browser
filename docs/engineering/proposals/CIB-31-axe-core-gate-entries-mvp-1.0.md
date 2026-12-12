# CIB-31: protected licence-gate entries needed to add axe-core on MVP 1.0

Status: PROPOSAL (needs a human with authority over `tools/quality-gates/**`).

## Context

The founder approved (2026-12-12, DECISION-REGISTRY) adding `axe-core@4.14.1` as a test-only devDependency of
`@codebax/extension` on MVP 1.0, so the CIB-31 real-browser harness (`tools/chrome-e2e/a11yReal.mjs`, #617) can run.
MVP 1.1 already carries it (same pin, `apps/extension/package.json` devDependencies).

## Finding

Adding the dependency (`pnpm add -D axe-core@4.14.1 --filter @codebax/extension`; lockfile diff is the axe-core importer
entry, package entry and snapshot entry only) makes the licence gate fail on 1.0:

    node tools/quality-gates/licences.mjs
    FAIL axe-core@4.14.1: no entry in licence-snapshot.json (run licence-refresh.mjs and review the diff)

Fixing it requires edits under the protected `tools/quality-gates/**`, which this task may not make.

## Proposed edits (identical to what MVP 1.1 already has; copy from origin/mvp-1.1)

1. `tools/quality-gates/licence-allowlist.json`: add the exact-version package exception
   `{name: axe-core, version: 4.14.1, licence: MPL-2.0, scope: build-time-only, rationale: ...}` and the matching
   `comment` text change.
2. `tools/quality-gates/licence-snapshot.json`: add the `axe-core@4.14.1` entry (MPL-2.0, integrity from the lockfile).
   (1.1 also drops a stale `randombytes@2.1.0` entry and changes other lines; those are unrelated and should not be
   copied blindly; regenerate with `licence-refresh.mjs` and review.)
3. `tools/quality-gates/builtOutput.test.mjs`: build-time needle count 12 -> 13 and the axe-core assertions.

The exception is exact name@version and build-time-only, enforced against the production dependency closure, so MPL-2.0
stays unapproved for every other package and for any runtime dependency.

## Verification once applied

`pnpm install --frozen-lockfile`; `node tools/quality-gates/licences.mjs`; quality-gate unit tests; build apps/extension and
confirm `axe-core` / `axe.min` is absent from the output (builtOutput scan); full CI.
