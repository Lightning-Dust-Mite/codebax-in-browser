# Exact workspace-version extends: 9-repository re-classification (CIB-143)

Question: after `workspace:<exact version>` is accepted (ADR-0016 section 6.5), which of the 9 complete-bucket repositories of the PR #311 evidence change their partial/complete classification?

## Result
- **PASS** for "only tech-interview-handbook changes": 8 of 9 repositories have identical partial configs and reasons before and after; tech-interview-handbook goes from 1 partial config to 0 (build complete on this check). No other partial reason remained for it: `packages/tsconfig/nextjs.json` extends `./base.json` (relative, both in the snapshot), and `apps/portal/tsconfig.json` has no other `extends` or references.
- This is the config-completeness check only (bucket eligibility). The Gate B accuracy score is NOT_RUN. Bucket assignment stays an owner decision (ADR-0005); no corpus file, split or label was changed.

| Repo (pinned sha) | Partial configs before to after | Build before to after | Reasons |
|---|---|---|---|
| Crosstalk-Solutions/project-nomad (8dcb8ea) | 2 to 2 | partial to partial | unchanged (`@adonisjs/tsconfig/*` external) |
| Egonex-AI/Understand-Anything (b232f35) | 1 to 1 | partial to partial | unchanged (`astro/tsconfigs/strict` external) |
| lerna/lerna (5a11360) | 1 to 1 | partial to partial | unchanged (`@docusaurus/tsconfig` external) |
| lyswhut/lx-music-desktop (84b4638) | 6 to 6 | partial to partial | unchanged |
| socketio/socket.io (6bc7358) | 3 to 3 | partial to partial | unchanged |
| styled-components/styled-components (2adbccb) | 2 to 2 | partial to partial | unchanged |
| vadimdemedes/ink (011b1d1) | 2 to 2 | partial to partial | unchanged |
| xyflow/xyflow (9635a06) | 3 to 3 | partial to partial | unchanged (`workspace:*` already resolved) |
| yangshun/tech-interview-handbook (e1d28e8) | 1 to 0 | partial to **complete** | `@tih/tsconfig/nextjs.json` (`workspace:0.0.0`, version `0.0.0`, root `workspaces` covers `packages/*`) now resolved; no reason remains |

## Method
Same harness as PR #311 (`harness.test.ts.txt`, `createSnapshotVfs` + `planProjects`), same inputs: for each repository the cached `tree/` overlaid with `config-data/` copied into a scratch directory (corpus cache read-only, symlinks skipped, nothing executed, no network). Before: `planProjects` from `origin/mvp-1.0` `ba653d35`; after: this branch. Raw output: `results-before.json`, `results-after.json` (`ms` timings differ run to run).
Repro: copy the harness to `apps/extension/src/indexer/ts/zzCorpusCheck.test.ts` (and `git show ba653d35:apps/extension/src/indexer/ts/projects.ts` to a sibling file with the import changed for the "before" run), write `[{"repo","sha","tree"}]` to a JSON file, run `cd apps/extension && CBX_IN=<in.json> CBX_OUT=<out.json> npx vitest run src/indexer/ts/zzCorpusCheck.test.ts`, then delete the temporary files.
