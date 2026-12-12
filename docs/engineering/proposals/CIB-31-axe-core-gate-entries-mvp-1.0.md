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

## Proposed edits (four files; the 1.1 versions are the reference, verified against origin/mvp-1.1 with `git diff origin/mvp-1.0 origin/mvp-1.1 -- tools/quality-gates/`)

1. `tools/quality-gates/licence-allowlist.json`: add the exact-version package exception
   `{name: axe-core, version: 4.14.1, licence: MPL-2.0, scope: build-time-only, rationale: ...}` and the matching
   `comment` text change. Change the rationale text: the 1.1 text cites `apps/extension/src/lazy/a11yAxe.test.ts`, which does
   not exist on mvp-1.0. On 1.0 cite the consumer `tools/chrome-e2e/a11yReal.mjs` (real-browser axe harness, #617) instead.
   Dates: the founder approval for 1.0 is 2026-12-12 (DECISION-REGISTRY); the 1.1 allowlist records 2026-12-10 (CIB-31 1.1
   decision). The 1.0 entry and the date check in `licences.test.mjs` should use the date the owner chooses to record.
2. `tools/quality-gates/licence-snapshot.json`: add the `axe-core@4.14.1` entry (MPL-2.0, integrity from the lockfile).
   (1.1 also drops a stale `randombytes@2.1.0` entry and changes other lines; those are unrelated and should not be
   copied blindly; regenerate with `licence-refresh.mjs` and review.)
3. `tools/quality-gates/builtOutput.test.mjs`: build-time needle count 12 -> 13 and the axe-core assertions.
4. `tools/quality-gates/licences.test.mjs`: 1.1 changes it too (+28/-3): `allow.packages.length` 13, `mpl.length >= 13`, the
   date regex exception for axe-core, and a new test "axe-core exception is exact" (another version, another MPL package,
   or a production reach still FAIL). Without it the 1.0 gate unit tests go red after edits 1 to 3, because the package
   count and date assertions no longer match. Its date assertion must agree with the date chosen in edit 1.

The exception is exact name@version and build-time-only, enforced against the production dependency closure, so MPL-2.0
stays unapproved for every other package and for any runtime dependency.

## Verification once applied

`pnpm install --frozen-lockfile`; `node tools/quality-gates/licences.mjs`; quality-gate unit tests; build apps/extension and
confirm `axe-core` / `axe.min` is absent from the output (builtOutput scan); full CI.
