# Website isolation: extension output before/after comparison (CIB-84)

Acceptance bullet 2 of CIB-84 says the extension build output is unchanged by the website scaffold. Two mechanisms back it.

1. Assertion (runs in every `pnpm build` via `apps/extension/scripts/check-built.ts`): `bundleIsolationProblems` in `apps/extension/scripts/bundleIsolation.ts` fails the build when an emitted file imports `react`, `react-dom`, `@docusaurus/*`, `@mdx-js/*` or `mdx`, names such a package under `node_modules/`, or names `@docusaurus/`, `@mdx-js/`, `@codebax/website` or `apps/website`. The unit tests in `apps/extension/tests/bundleIsolation.test.ts` also assert that the extension `package.json` declares none of these packages and that no file under `apps/extension/src` or `scripts` imports one (the source import graph). Like the rest of the scan it is a text heuristic over emitted bytes (see the header of `bundleIsolation.ts`).
2. Comparison (this document): a file list plus sha256 manifest of the build output of a base revision against the PR revision, via `apps/extension/scripts/outputManifest.ts`.

## Which guard runs where

| Guard | `pnpm build` (via `check-built.ts`) | vitest (`pnpm test`) |
|---|---|---|
| Emitted files: website-only imports, `node_modules/` and `.pnpm/` store paths, `@docusaurus/`, `@mdx-js/`, `@codebax/website`, `apps/website` | yes (`builtIsolationProblems`) | only against a prior build, otherwise the real-build case is skipped (NOT_RUN) |
| Extension `package.json` declares no website-only package | yes (same call; reported as `package.json: ...`) | yes |
| `apps/extension/src` and `scripts` import graph names no website-only package | no | yes |
| Rule behaviour with seeded negative controls and look-alike words | no | yes |
| Before/after output manifest comparison | no (manual or CI procedure below) | script logic only, on fixture dirs |

## Procedure

Run when the heavy lane is free (a full extension build is heavy: check `scripts/memory-admission.py check --weight heavy` first). Use two clean worktrees, one at the base commit and one at the PR head, each after `pnpm install --frozen-lockfile`.

```
# in the base worktree
pnpm --filter @codebax/extension build
node apps/extension/scripts/outputManifest.ts write apps/extension/.output/chrome-mv3 /path/base.json
# in the PR worktree
pnpm --filter @codebax/extension build
node apps/extension/scripts/outputManifest.ts write apps/extension/.output/chrome-mv3 /path/pr.json
# compare (exit 0: identical file list and bytes; exit 1: prints added, removed and changed files)
node apps/extension/scripts/outputManifest.ts compare /path/base.json /path/pr.json
```

Interpretation: the build must be reproducible for byte equality to be meaningful. Build the base twice first and compare those two manifests; if they differ, that noise (for example embedded timestamps) is the floor, and the base-versus-PR comparison may only differ in the same files. A difference in any other file, or an added or removed file, is a finding. Record the commits, manifests and compare output as evidence.

## Status

The script and its unit tests (fixture directories, negative controls for added, removed and changed files) are done. The real before/after run on the extension build is NOT_RUN: a memory benchmark held the heavy lane when this was written.
