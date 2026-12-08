# Complete-bucket partial check with the pinned package data (CIB-23, Gate B)

Follow-up to `../complete-bucket-partial-check/` (PR #295), which could not tell workspace-package `extends` from external ones because the offline cache held no `package.json`. This record adds that data (data only) for the same 9 repositories at the same pinned shas and re-runs the same indexer check.

## Result
- **FAIL** for "all 9 stay in the complete bucket": 9 of 9 repositories are still partial with the pinned `package.json`, `pnpm-workspace.yaml` and in-repo base configs present. 0 of 9 complete.
- The data resolved only 2 configs: `@xyflow/tsconfig/react.json` and `@xyflow/tsconfig/base.json` (workspace packages of xyflow; partial configs 5 to 3). Every other partial config is unchanged.
- The previous **NOT_VERIFIED** (workspace versus external could not be told apart) is now answered for 8 of 9 repositories: the named bases are external packages (not in the repository, so not in any snapshot of it) and the repository stays partial no matter what. For `yangshun/tech-interview-handbook` the base is a workspace package that the indexer does not prove linked (see the table), so that one is a conservative-indexer case, not a data gap.
- Bucket reassignment is not done here. Under ADR-0005 (amendment of 2026-12-07) it is an owner decision; this PR changes no corpus file, split or label.

## Why the cached snapshots are partial
`planProjects` (`apps/extension/src/indexer/ts/projects.ts`) marks a config partial when an `extends` names an npm package it cannot read. It rewrites a package `extends` to a relative path only when the package is a workspace package proven from package.json data (unique name, no `exports`/`typesVersions`, linked: a `workspace:*` range, or an npm/yarn-classic workspaces glob with a satisfied range, and not pnpm-workspace). Nothing is read from `node_modules`.

| Repo (pinned sha) | package.json in snapshot | Partial configs before to after | Still-partial reason | Complete? |
|---|---|---|---|---|
| Crosstalk-Solutions/project-nomad (8dcb8ea) | 2 | 2 to 2 | `@adonisjs/tsconfig/*`: external npm package, not in the repo | still partial |
| Egonex-AI/Understand-Anything (b232f35) | 9 | 1 to 1 | `astro/tsconfigs/strict`: external (astro package) | still partial |
| lerna/lerna (5a11360) | 403 | 1 to 1 | `@docusaurus/tsconfig`: external | still partial |
| lyswhut/lx-music-desktop (84b4638) | 1 | 6 to 6 | root `@tsconfig/recommended/tsconfig.json` external; 5 child configs `extends-refused` (knock-on of the partial root) | still partial |
| socketio/socket.io (6bc7358) | 77 | 3 to 3 | `@react-native/typescript-config/tsconfig.json` external; `extends-refused` (nuxt server, knock-on); `reference-missing` for 4 generated, uncommitted `.nuxt/tsconfig.*.json` (would stay partial even if the extends were resolved) | still partial |
| styled-components/styled-components (2adbccb) | 11 | 2 to 2 | `@react-native/typescript-config` and `expo/tsconfig.base`: external | still partial |
| vadimdemedes/ink (011b1d1) | 1 | 2 to 2 | root `@sindresorhus/tsconfig` external; `test/tsconfig.json` `extends-refused` (knock-on) | still partial |
| xyflow/xyflow (9635a06) | 13 | 5 to 3 | `astro/tsconfigs/strict` and `$app/tsconfig` (x2): external (SvelteKit generated). `@xyflow/tsconfig/*` (2 configs) now resolved from the workspace | still partial |
| yangshun/tech-interview-handbook (e1d28e8) | 5 | 1 to 1 | `@tih/tsconfig/nextjs.json`: `packages/tsconfig` IS a workspace package (name `@tih/tsconfig`, version 0.0.0, no `exports`) and `packages/tsconfig/nextjs.json` is in the snapshot, but `apps/portal/package.json` declares it as `workspace:0.0.0`. The indexer accepts only `workspace:*` for pnpm repositories (pnpm-workspace.yaml present rules out the range path), so the link is not proven and the config stays partial | still partial (indexer limit) |

8 of 9 are partial for a reason no repository data can remove (external bases, plus generated files for socket.io). Only a pinned fetch of the external packages from the registry could change that (a new host permission and a lockfile-integrity question; ADR-0016 research recommends against it) or the owner moving the repository out of the complete bucket.

## Owner decisions needed (ADR-0005 / ADR-0016)
1. Bucket assignment of the 9 repositories. Options: keep them excluded from the complete bucket (they are all excluded from the partial frame as `in-complete-corpus`, so their sites currently feed neither bucket), reassign them to the partial bucket (CIB-153), or replace them in the complete bucket with repositories whose configs are complete. Each is a corpus-version change under ADR-0005; none is made here.
2. Optional indexer follow-up (not data, not in this PR): accept an exact `workspace:<version>` range equal to the workspace package version as linked. This would make `tech-interview-handbook` complete on this check only (1 of 9). It changes the indexer and so belongs to CIB-143/CIB-93 and an ADR-0016 review.

## Data collected (not committed except hashes)
`manifest.json` lists, per repository, the file count, byte count, tarball size and `data_hash` of the collected files. The files live in the corpus cache at `~/.cache/codebax-corpus/<owner>__<repo>/<sha>/TypeScript/config-data/` beside the existing `tree/` (the existing `tree` and its `tree_hash` are untouched). Kept: `package.json`, `pnpm-workspace.yaml` and non-lockfile `*.json` up to 1 MB outside `node_modules` (so in-repo base configs such as `packages/tsconfig/nextjs.json` are present). Three oversize data files were skipped (`socket.io` `test/fixtures/big.json`, `styled-components` `wpt-corpus/corpus.json`, `tech-interview-handbook` `prisma/data/cities.json`); none is a config.

Safety: token-less public read of `https://codeload.github.com/<repo>/tar.gz/<sha>` (curl, 400 MB cap, 600 s timeout); safe tar reading (regular members only, no links or special files, `..` and empty segments refused, case-fold collision refused, 1 MB per file and 60 MB total caps); nothing was executed, installed or built. All 9 downloads succeeded with no rate-limit response. `fetch_config_data.py.txt` is the script used (kept as `.txt` so it is not linted or collected; run with `python3 -I`).

## Method and repro
Same harness as `../complete-bucket-partial-check/harness.test.ts.txt` (`createSnapshotVfs` + `planProjects`), run at `origin/mvp-1.0` `ba653d3` (includes workspace-package extends resolution, #285). The input for each repository was `tree/` overlaid with `config-data/` in a scratch copy. Raw output: `results.json` (`packageJsons` is now 2, 9, 403, 1, 77, 11, 1, 13, 5). Reproduce: fetch the data with the script (adapted to the repository list in `results.json`), merge, then run the vitest harness as in the earlier README.

Not run: the Gate B accuracy score (NOT_RUN; this check is bucket eligibility only, no labels or scorer involved).
