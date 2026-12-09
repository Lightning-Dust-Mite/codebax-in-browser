# Licence-gate exception for the dev-only axe-core test dependency (CIB-31)

Status: FOUNDER DECISION MADE 2026-12-10; exception applied on PR #369 (it was PROPOSED before this date).

## Decision and scope
On 2026-12-10 the founder approved an exact package-and-version MPL-2.0 exception for `axe-core@4.14.1`, exclusively as an
UNMODIFIED development-time accessibility testing dependency. MPL-2.0 is not approved globally, for any other package or version,
or for any runtime or production dependency. This is not owner-merge approval.

## Why `checks` failed before
`tools/quality-gates/licences.test.mjs` reported `axe-core@4.14.1: no entry in licence-snapshot.json`; the lockfile gained
`axe-core@4.14.1` (MPL-2.0, zero dependencies, devDependency of `@codebax/extension`, imported only by
`apps/extension/src/lazy/a11yAxe.test.ts`).

## Applied change
- `tools/quality-gates/licence-snapshot.json`: `axe-core@4.14.1`, licence `MPL-2.0`, integrity
  `sha512-FHfa+lmNjQZfJz1q8wKqIDwC6DExcHt/pkjNQb09a3NPjCKg2rhu5qb2S4r76ASyFNNtuFooJpZe37OgudVGtQ==`.
- `tools/quality-gates/licence-allowlist.json`: package exception `axe-core` / `4.14.1` / `MPL-2.0` / `scope: "build-time-only"`
  (the gate's existing scope token, enforced against the lockfile's production dependency closure) with a rationale naming the
  2026-12-10 decision; the file comment lists it beside the lightningcss exceptions. No gate logic changed.
- `tools/quality-gates/licences.test.mjs`: the real-tree test now pins exactly 13 exceptions (12 lightningcss, 1 axe-core) and
  asserts `axe-core@4.14.1` is outside the production closure; a new negative test proves a different version, a different MPL
  package, and a production-reachable axe-core each still FAIL.

## Evidence
- Package integrity: `npm view axe-core@4.14.1 dist.integrity` equals the lockfile `resolution.integrity` and the snapshot integrity
  (`sha512-FHfa+lmN...OgudVGtQ==`). Registry licence: `MPL-2.0`. PASS.
- MPL-2.0 obligations: file-level copyleft attaches to distribution of the covered files (licence notice, source of those files to
  recipients, and source of any modifications). axe-core is used unmodified, only by vitest in development, and none of its files is
  distributed, so no source-disclosure or notice duty is triggered. If any axe-core file were ever shipped or modified, this exception
  no longer applies and a new decision is needed.
- Production exclusion: `axe-core` is listed only under `devDependencies` of `apps/extension/package.json`; only
  `a11yAxe.test.ts` imports it (the `a11yKeyboard.test.ts` hit is a comment). The built-output gate rejects any emitted file that
  names a `build-time-only` exception package, so `axe-core` is now scanned by name automatically. A grep of the existing local
  `apps/extension/.output/chrome-mv3` (built 2026-12-09) for `axe-core`, `axe.min`, `dequelabs` found no hit, and `builtOutput.mjs`
  reported 9 files, 0 problems. A fresh build was NOT_RUN locally (memory admission REFUSE); the hosted `checks` job runs
  `pnpm build` and `builtOutput.mjs`.
