# Complete-bucket partial check (CIB-23, Gate B)

Question: if the real project indexer is run over the cached complete-corpus TypeScript trees that contain a package `extends` (found by the offline scan in PR #294 / CIB-153), does it mark any of them partial? If so, ADR-0005 (amendment of 2026-12-07) and ADR-0016 say those repositories cannot stay in the complete bucket.

## Status
- **FAIL** for "all 9 stay complete" on the cached snapshots: the indexer reports a partial build for 9 of 9 repositories (23 partial configs).
- **NOT_VERIFIED** for the same question on the full snapshot the product indexes: the cache holds no `package.json` and only `tsconfig*.json` plus source files, so a specifier that a workspace package would resolve cannot be told apart from an external one (all are treated as external). Only `yangshun/tech-interview-handbook` (`@tih/tsconfig/nextjs.json`, one config) is plausibly workspace-resolved; the other 8 name packages (`@adonisjs/tsconfig`, `astro/...`, `@docusaurus/tsconfig`, `@tsconfig/recommended`, `@react-native/...`, `expo/...`, `@sindresorhus/tsconfig`, `$app/tsconfig`) that no cached file suggests are in-repo. `xyflow` stays partial even if `@xyflow/tsconfig` is a workspace package (`astro/tsconfigs/strict`, `$app/tsconfig`). Whether the base files (`nextjs.json`, `base.json`) would be in the snapshot is also unknown (not matched by the cache filter), and an unreadable base is itself partial.

## Consequence (owner decision)
Bucket reassignment of any of these repositories is an owner decision under ADR-0005. This PR changes no corpus file, split or label. Until it is decided, treat the complete-bucket outcomes of the 9 repositories as unreconciled (CIB-23) and keep their sites out of any partial-bucket frame (CIB-153 already excludes them as `in-complete-corpus`). Resolving the NOT_VERIFIED part needs the pinned `package.json` files and referenced base configs of these 9 repositories (data only, small), which the offline cache lacks.

## Results (indexer `planProjects`, tested commit `cb56025f7a7061f5fa77302c769448e798816588`)
Tested commit is the head of PR #285 (`mvp1/CIB-93/feat/workspace_extends`, base `origin/mvp-1.0` `5ff3d2b`), which includes workspace-package extends resolution. The same harness at plain `origin/mvp-1.0` (`5ff3d2b`) gave identical partial configs and reasons for all 9 (expected: no `package.json` is present for the new resolution to use). Raw output: `results.json` (cache tree paths omitted; `packageJsons` is 0 for every repository).

| Repo (pinned sha) | Configs analysed | Partial configs | partialReasons | Package `extends` base | Build |
|---|---|---|---|---|---|
| Crosstalk-Solutions/project-nomad (8dcb8ea) | 2 | 2 | `extends-not-relative:@adonisjs/tsconfig/tsconfig.app.json`, `.../tsconfig.client.json` | external (no package.json) | partial |
| Egonex-AI/Understand-Anything (b232f35) | 6 | 1 | `extends-not-relative:astro/tsconfigs/strict` | external | partial |
| lerna/lerna (5a11360) | 100 | 1 | `extends-not-relative:@docusaurus/tsconfig` | external | partial |
| lyswhut/lx-music-desktop (84b4638) | 6 | 6 | root `extends-not-relative:@tsconfig/recommended/tsconfig.json`; 5 child configs `extends-refused` (they extend the partial root) | external | partial |
| socketio/socket.io (6bc7358) | 27 | 3 | `extends-not-relative:@react-native/typescript-config/tsconfig.json`; `extends-refused` (nuxt server); `reference-missing:` 4 generated `.nuxt/tsconfig.*.json` (not a package extends) | external | partial |
| styled-components/styled-components (2adbccb) | 5 | 2 | `extends-not-relative:@react-native/typescript-config`, `extends-not-relative:expo/tsconfig.base` | external | partial |
| vadimdemedes/ink (011b1d1) | 2 | 2 | root `extends-not-relative:@sindresorhus/tsconfig`; `test/tsconfig.json` `extends-refused` | external | partial |
| xyflow/xyflow (9635a06) | 10 | 5 | `extends-not-relative:astro/tsconfigs/strict`, `$app/tsconfig` (x2), `@xyflow/tsconfig/react.json`, `@xyflow/tsconfig/base.json` | astro and `$app`: external; `@xyflow/*`: unknown (no package.json) | partial |
| yangshun/tech-interview-handbook (e1d28e8) | 1 | 1 | `extends-not-relative:@tih/tsconfig/nextjs.json` | unknown (no package.json); treated as external | partial |

`configsDropped` is 0 for all. "Build partial" means at least one config of the repository is partial (`ConfigProject.partial`).

Not caused by a package `extends` alone: `extends-refused` is a knock-on of a partial parent in lx-music-desktop and ink, and socket.io has `reference-missing` for generated, uncommitted `.nuxt` configs, which would keep it partial even if its package extends were resolved.

## Method
Data only; no repository code was executed and no network was used. For each repository the cached tree (`~/.cache/codebax-corpus/<owner>__<repo>/<sha>/TypeScript/tree`, symlinks not followed) was read into a snapshot map and passed to `createSnapshotVfs` + `planProjects` from `apps/extension/src/indexer/ts/projects.ts` through a vitest harness (`harness.test.ts.txt`). The repository list and shas are the 9 `with_package_extends` records of `corpus/partial/cache-scan-complete-corpus-v1.json` on `mvp1/CIB-153/feat/gateb_partial_bucket` (17c8901, PR #294). A throwaway detached worktree was used for the run and removed afterwards.

## Repro
1. `git worktree add --detach ../rv-corpus cb56025f7a7061f5fa77302c769448e798816588` (or `origin/mvp-1.0`), link/install `node_modules` for the repo and `apps/extension`, ensure `apps/extension/.wxt` exists (`wxt prepare`).
2. Write `[{"repo","sha","tree"}]` for the 9 repositories (cache path above) to a JSON file; copy `harness.test.ts.txt` to `apps/extension/src/indexer/ts/zzCorpusCheck.test.ts`.
3. `cd apps/extension && CBX_IN=<in.json> CBX_OUT=<out.json> npx vitest run src/indexer/ts/zzCorpusCheck.test.ts`; compare `<out.json>` with `results.json`.
