# Proposal: licence-gate entries for the dev-only axe-core test dependency (CIB-31)

Status: PROPOSED, not applied. `tools/quality-gates/**` is a protected path, and the allowlist states that MPL-2.0 is approved only
through exact name@version exceptions; this needs the owner (and the founder's licence decision) before CI can pass on PR #369.

## Why the `checks` job fails today
`tools/quality-gates/licences.test.mjs` ("real tree: lockfile, snapshot and allowlist are consistent") reports
`axe-core@4.14.1: no entry in licence-snapshot.json`. The lockfile gained `axe-core@4.14.1` (MPL-2.0, zero dependencies,
devDependency of `@codebax/extension`, imported only by `apps/extension/src/lazy/a11yAxe.test.ts`).

## Proposed change (two files, exact values)
1. `tools/quality-gates/licence-snapshot.json`, add in sorted position:
```json
"axe-core@4.14.1": {
  "licence": "MPL-2.0",
  "integrity": "sha512-FHfa+lmNjQZfJz1q8wKqIDwC6DExcHt/pkjNQb09a3NPjCKg2rhu5qb2S4r76ASyFNNtuFooJpZe37OgudVGtQ=="
}
```
(or regenerate with `node tools/quality-gates/licence-refresh.mjs` and review the diff.)
2. `tools/quality-gates/licence-allowlist.json`, add a package exception:
```json
{
  "name": "axe-core",
  "version": "4.14.1",
  "licence": "MPL-2.0",
  "scope": "build-time-only",
  "rationale": "MPL-2.0 (file-level copyleft), dev-only accessibility test tool: devDependency of @codebax/extension, used unmodified by vitest, never imported by extension source, not in the production dependency closure and not in any built output (bundleIsolation/check-built scan). Founder allowed free test tools; exact name and version only."
}
```
Also update the allowlist `comment` sentence that lists the MPL-2.0 exceptions.

## Alternative
Drop the dependency and keep the hand-written ARIA assertions in `a11yKeyboard.test.ts` (no licence change).
