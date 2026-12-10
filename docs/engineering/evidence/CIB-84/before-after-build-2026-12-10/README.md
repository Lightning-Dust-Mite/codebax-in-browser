# CIB-84 before and after the website: real extension build comparison (2026-12-10)

Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Local macOS run (Darwin 24.6.0, Node v24.20.0, pnpm 12.25.1), not hosted CI. Jira CIB-84 and CIB-83 were read live (read only) and nothing was transitioned.

## Question

CIB-84 acceptance bullet 2: "Extension build output and dormant runtime bundle are unchanged (bundle-isolation check passes, relates CIB-40)." The RECON audit (`docs/engineering/evidence/RECON-2026-12-09/CIB-84.md`, row A2) left it open for want of an executed before and after comparison and an executed assertion.

## Revisions built

| Id | Revision | What it is |
|---|---|---|
| A | `d46b8e7a4de2fc11ffe477b6f224c34459840649` | `mvp-1.0` first parent of the website merge: the last commit with no `apps/website` (`git ls-tree` of `apps/` shows only `extension`) |
| B | `080b9ebd8b49cf3233226903ae4b3f48b16246f8` | merge of PR #236 (CIB-84 scaffold): A plus the website and its workspace and lockfile entries |
| C | `f7839e415038830369a159436a946f1dd9685545` | `origin/mvp-1.1` at the time of this run (website present, content-bearing) |
| D | `f7839e41` with `apps/website` deleted in a scratch worktree | C minus the website; lockfile re-resolved offline (`--no-frozen-lockfile`) so the importer is pruned; no change to any extension file |

A to B isolates exactly what PR #236 changed (`git diff d46b8e7a 080b9ebd -- apps/extension` is empty). C to D isolates the website at the current head, since A to C also contains 100+ unrelated extension source changes (see below). Each was a fresh detached worktree (sibling dirs `cbx-CIB-84-bab-{A,B,C,D}`, created by this task, removed at the end).

## Commands and exit codes (identical in A, B, C, D)

| Step | Command (repo root of each worktree) | Exit |
|---|---|---|
| Install | `pnpm install --frozen-lockfile --ignore-scripts --offline` (D: `--no-frozen-lockfile`) | 0, 0, 0, 0 |
| Build | `pnpm build` (root script: wxt Chromium MV3 build, copyPyEngine, thirdPartyNotices, `check-built.ts`; website filtered out) | 0, 0, 0, 0 |
| Manifest | `node build-manifest.mjs manifest <worktree>/apps/extension/.output/chrome-mv3 > manifest-<id>.json` | 0 |
| Compare | `node build-manifest.mjs compare manifest-X.json manifest-Y.json` | see below |

Size gates inside `pnpm build` passed in all four (content bootstrap 2130 B gzip, budget 5120 B; lazy chunk A and B 18530 B gzip, C and D 19119 B gzip). Note: A predates the isolation check, so only B, C and D print `bundle isolation: 10 files scanned, 0 problem(s)` in their build log.

## Results

| Comparison | Result | Status |
|---|---|---|
| A vs B (PR #236: add website) | all 10 files byte-identical: path, size, sha256 (including `manifest.json`, `content-scripts/content.js`, `lazy.js`, the offscreen and options chunks and `THIRD-PARTY-NOTICES.txt`); gzip sizes identical | PASS: build output unchanged by adding the website |
| C vs D (current head, website present vs removed) | all 10 files byte-identical | PASS: build output unchanged by the website at the current head |
| A vs C and B vs C (informational) | differs: `background.js` 81642 to 83735 B, `lazy.js` 53040 to 55152 B (gzip 18530 to 19119), `options` chunk 11735 to 14125 B, `offscreen` chunk 4021163 to 4021367 B (hash-named chunks renamed), `offscreen.html` and `options.html` (chunk names only); `manifest.json`, `content.js`, `pyWorker.js`, `THIRD-PARTY-NOTICES.txt` identical | explained below |

Why A vs C differs: `git diff --stat d46b8e7a f7839e41 -- apps/extension` shows 106 files, +9435/-258, including `entrypoints/background.ts`, `options/main.ts`, `src/lazy/*`, `src/options/view.ts`, `src/analyzer/*` (Worker host, CIB-152) and `src/store/*`. Those source changes account for the changed bundles; C vs D (same extension source, with and without the website) is identical, so none of the difference comes from the website. Both gzip budgets pass at C.

Independent text check (not the guard): `grep -rlE '@docusaurus|@mdx-js|from ?"react"|require\("react|react-dom'` over each of the four built directories returned 0 files.

Per-file data: `manifest-A.json`, `manifest-B.json`, `manifest-C.json`, `manifest-D.json` (path, bytes, sha256, gzipBytes; gzip by `build-manifest.mjs`, level 9, equal to the build's own figures for `lazy.js`); full compare output in `compare-output.txt`.

## Bundle isolation guard on the real build, and negative control

Guard: `builtIsolationProblems` from `apps/extension/scripts/bundleIsolation.ts` (including `WEBSITE_PNPM_STORE` and `websiteDependencyProblems`), run by `check-built.ts` at the end of `pnpm build` and also standalone by `run-isolation-guard.mjs`. Output in `negative-control-output.txt`.

| Run | Result | Status |
|---|---|---|
| Real build C (inside `pnpm build`, and standalone) | `bundle isolation: 10 files scanned, 0 problem(s)`, exit 0 | PASS |
| Negative control, scratch copy outside the repo (scratchpad) with `import "react";` and `import "@docusaurus/core";` appended to `background.js`, a `.pnpm/@docusaurus+core@3.10.2/` path comment in `lazy.js`, and `react` added to a copy of `package.json` | 5 problems reported (react import, @docusaurus import, store-path references in two files, package.json dependency), exit 1 | PASS (the guard fails when it should) |

No file of any worktree under test was edited for the control; it used copies.

## Acceptance status

CIB-84 (all PASS rows are local, at the revisions above):

| Criterion | Status |
|---|---|
| 1. pnpm workspace package only; no separate manager or repo | PASS (RECON A1, unchanged by this run) |
| 2. Extension build output and dormant runtime bundle unchanged; bundle-isolation check passes | PASS now: A vs B and C vs D byte-identical, guard 0 problems on the real build, negative control fails as required. This closes the gap RECON named for this bullet |
| 3. Minimal placeholder pages build; no content migration | PASS local 2026-12-08 at `6a7e3bad` (RECON A3); NOT_RUN at C by this task (the website was not built here); hosted build NOT_RUN (no website workflow; adopting `docs/engineering/proposals/website-ci.workflow.yml` is an owner action, `.github/workflows/**` is protected) |
| Scope: strict TS, builds locally in isolation | PASS local 2026-12-08 (RECON S2, S3) |

CIB-83:

| Criterion | Status |
|---|---|
| 1. Compatibility verified BEFORE selecting versions | FAIL as written; verification occurred after selection (ADR-0015 L28, 2026-12-08 build record). The founder accepted post-selection verification on 2026-12-10; the ADR addendum recording that acceptance while preserving the historical fact is NOT_RUN here (this PR does not edit the ADR). Open until that addendum exists |
| 2. Website deps never enter the extension bundle; state how enforced | PASS for the statement; its enforcement is now executed evidence (this README, ADR-0015 V3 and V4 content) |
| 3. Alternatives considered | PASS (RECON A3, not re-run) |
| 4. Licence implications noted | PASS (RECON A4, not re-run) |

Still open and not addressed here: ADR-0015 V1, V7, V8 (NOT_VERIFIED in the ADR), the CIB-83 addendum above, and a hosted website build. Closing either ticket remains the coordinator's decision.

## Files

`build-manifest.mjs.txt` and `run-isolation-guard.mjs.txt` (stdlib only; the latter also imports the repo guard module). They carry a `.txt` suffix because the repository lint-exclusion gate (`tools/quality-gates/exclusions.json`, protected) classifies every `.mjs` file under `docs/`; copy each to a name ending in `.mjs` (for example in a scratch directory) to run it, `manifest-{A,B,C,D}.json`, `compare-output.txt`, `negative-control-output.txt`.
