# CIB-41 real-world compatibility corpus: selection rule and pinned list (acceptance 1)

Status: acceptance 1 only ("a pinned list of >= 10 real repos beyond the MVP1 corpus, selected by a written rule before measurement").
Acceptance 2 (accuracy re-measurement), 4 (performance) and the browser part of 6 are **NOT_RUN** here; see section 6.
Machine-readable list: `docs/engineering/cib41-compat-corpus.json`. Guard test: `apps/extension/tests/cib41CompatCorpus.test.ts`.

## 1. Why a new corpus

The MVP1 Gate B corpus (`corpus/`, `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md`) is a popularity-ranked sample with a dev/heldout
split. Its heldout side must never be used to tune or choose anything. The compatibility corpus is a separate pool built from
repositories that appear in **none** of the Gate B pools, so nothing here can leak heldout information.

## 2. Selection rule (written before any measurement; no accuracy was measured on any pool member)

Input pool: the 41 repositories of the read-only popularity sample in `founder-test/research/partial-config/` (`REPORT.md`,
`data/corpus_classified.json`), at the commit SHAs recorded in that data on 2026-12-07. Only fields already present in that frozen data are
used to select. No repository was cloned, fetched, executed or opened to choose; no popularity ranking is consulted again.

Steps, applied mechanically:

1. **Exclude** every repository named in any of these committed files (dev, dev_exposed, heldout and queue members alike, compared
   case-insensitively): `corpus/split-TypeScript.json`, `corpus/split-TypeScript.v2.json` (repos and `reclassified_out`),
   `corpus/partial/split-v1.json`, `corpus/v2/partial-split.v2.json`, `corpus/v2/expansion-queue-TypeScript.v2.json`.
   Heldout labels, draws and accuracy data are not read; only repository names are.
2. **Require** at least one tsconfig in the frozen data (`tsconfigTotal >= 1`; TS-heavy proxy), public repository, permissive licence
   (MIT, Apache-2.0, BSD, ISC; see the licence caveat in section 4).
3. **Assign one stratum** per remaining repository, first match wins:

   | Stratum | Condition (fields of the frozen data) | Shape it covers |
   |---|---|---|
   | S1-array-extends | some config has an array `extends` | extends chains |
   | S2-package-extends | some config extends an npm package | extends package |
   | S3-root-only | `tsconfigTotal <= 3` | root tsconfig only / tiny |
   | S4-yarn-root-lock | root `yarn.lock` | yarn workspaces (proxy) |
   | S5-npm-root-lock | root `package-lock.json` | npm workspaces (proxy) |
   | S6-pnpm-baseUrl | `baseUrl` in some config | baseUrl/paths |
   | S7-pnpm-large | `tsconfigTotal > 100` | large monorepo |
   | S8-pnpm-paths | `paths` in some config | paths aliases |
   | S9-pnpm-plain | none of the above | pnpm monorepo, plain relative extends |

   The stratum fields (`rootLock`, `tsconfigTotal`, `baseUrl`, `paths`, `allowJs`) are stored per repository in the JSON.
4. **Pick** from each non-empty stratum the repository with the smallest `sha256("cib41-compat-corpus/v1|" + lowercase(owner/repo))`
   (hex, ascending). Then fill up to 12 with the smallest hashes among the remaining eligible repositories. The salt was fixed before the
   hashes were computed. Re-running the rule on the JSON yields the same list; the guard test does exactly this.
5. **Pin** each pick at the SHA recorded in the frozen data (40 hex). No SHA was fetched, so no anonymous GitHub API call was used (0 of 15).

Result: 41 sampled; 16 excluded by step 1 (13 in the MVP1/partial Gate B pools, 3 more only in the v2 expansion queue: hono, mobx, swr); 1 dropped by step 2 (chalk, no tsconfig in the data); 24 eligible; 12 selected from 9 strata (all 9 non-empty strata covered).

## 3. Pinned list (12)

| Repo | SHA | Stratum | Pick | Root lock | tsconfigs | Expected licence (NOT_VERIFIED) |
|---|---|---|---|---|---|---|
| prisma/prisma | a62d38a1ead06d13f221b9ea5238d3b94fd925f2 | S1-array-extends | stratum | pnpm | 227 | Apache-2.0 |
| withastro/astro | f11a768bf790aff1ea099b579b4321631e7827dd | S2-package-extends | stratum | pnpm | 227 | MIT |
| immerjs/immer | b80ac34777bbab332d0aa3ded8dc81dc246c1eb9 | S3-root-only | stratum | yarn | 2 | MIT |
| unjs/ofetch | 1dbc37fd1ceab832fc7c90cad81b1091c95ba563 | S3-root-only | fill | pnpm | 1 | MIT |
| oclif/core | 09ce96c608da7c31884101c87b1530d1495b4f31 | S4-yarn-root-lock | stratum | yarn | 15 | MIT |
| puppeteer/puppeteer | 030db590f237319caa8e263844952cece720be63 | S5-npm-root-lock | stratum | npm | 16 | Apache-2.0 |
| umijs/umi | 4ba341e036be25eee79c60f2cf5308596cfa6532 | S6-pnpm-baseUrl | stratum | pnpm | 89 | MIT |
| TanStack/query | d03679b8f634106d013b7ebafcfaaa44116a8667 | S7-pnpm-large | stratum | pnpm | 277 | MIT |
| TanStack/router | b8fbe03407df72f2c951a40b66255a47ff70635a | S7-pnpm-large | fill | pnpm | 521 | MIT |
| sveltejs/svelte | 653d2d0216a2c45b61b762421caaf0bd8b8104a4 | S8-pnpm-paths | stratum | pnpm | 7 | MIT |
| sveltejs/kit | 8e7c87c2b234cb4d560f5c11f0ae3083b53e2671 | S8-pnpm-paths | fill | pnpm | 85 | MIT |
| supabase/supabase-js | 4804bc062079f6e39e867beb63820ad8a6257bcf | S9-pnpm-plain | stratum | pnpm | 29 | MIT |

## 4. Coverage and caveats (stated, not hidden)

- **Covered by the frozen data**: root-only (2), package extends (1, astro), array extends (1, prisma), yarn (2 by lock proxy), npm lock
  (1), pnpm monorepos (8), baseUrl/paths (umi, svelte, kit and the larger pnpm repos), allowJs mix (recorded per repo in the JSON),
  size spread from 1 to 521 tsconfigs.
- **NOT covered or NOT_VERIFIED**: the frozen data does not record `references` (solution-style), `composite`, or the root `workspaces`
  field, so these strata were not selection criteria. Coverage of solution-style references and composite is NOT_VERIFIED; the lock file is
  only a proxy for yarn/npm workspaces. dependency/stub coverage (`@types`, `.pyi`, typeshed) is likewise not a selection criterion
  and is NOT_VERIFIED. Closing this needs reading each repository's root `tsconfig.json`/`package.json` at the pinned SHA
  (`https://raw.githubusercontent.com/<repo>/<sha>/tsconfig.json`), which this change did not do (a bulk fetch was not authorised);
  when done, report the result as descriptive annotation, and if a stratum is empty, extend the pool by the same hash rule, never by hand.
- **Licence**: the "Expected licence" column comes from upstream knowledge, not from a check against the pinned trees; it is NOT_VERIFIED.
  Query to verify at the pinned SHA: `GET /repos/<repo>/license?ref=<sha>` or the `LICENSE` file at that SHA. A non-permissive result removes
  the repository and the next hash in its stratum replaces it.
- **Popularity bias**: the pool is popularity-biased: the 41 repositories are a popularity sample (see `REPORT.md`, "popularity bias", lower bounds
  on tsconfigs per repo), and the ranking they relate to is star-ordered. The rule does not remove that bias; it only avoids re-ranking by
  popularity or by results. Findings on this corpus must not be read as representative of all TypeScript repositories.
- **Two fills share strata** (S3, S7, S8) because the number of strata (9) is below the target of 12.
- Gate B pool membership is by repository name only; no heldout label, draw or score was read to build this list.

## 4a. Gate B exposure (integrity)

Selecting repositories for compat work follows the existing corpus rule, not a new one: `GATE-B-CORPUS-V2-PLAN.md` section 2.3 says a
repository whose snapshot or classification informed a decision is **development-exposed**: always `dev`, never in an independent
heldout set, in either bucket, in any corpus version (TanStack/query and ofetch are already named development-exposed, Tier A, in that
plan). Under that rule, all 12 repositories of this list become development-exposed once they are used for compat work. Consequences:

- None of the 12 may be drawn as heldout or partial-heldout in any corpus version, including a continuation of
  `corpus/candidates/ranking-TypeScript.json` "in batches of 20 ranks" (plan, continuation batches).
- Five picks sit in that 1000-repository ranking and so are future draw candidates: puppeteer/puppeteer (rank 33), withastro/astro (65),
  TanStack/query (94), umijs/umi (513), TanStack/router (537). They are recorded per repository in the JSON as `rankingExposure`.
  All 12 are already listed as `excluded` (not members) in `corpus/partial/frame-v1.json` and `corpus/v2/partial-frame.v2.json`.
- **Recommendation to the Gate B corpus owners (not an edit made here; no corpus or gate file was changed):** add these 12 to the
  dev_exposed record before the next draw or continuation batch, so that umi and TanStack/router in particular cannot be reached by the
  ranking walk as heldout candidates.
- The guard test reads `ranking-TypeScript.json`, `corpus/v2/freeze2/*`, `corpus/v2/continuation/*`, the partial frame files and the frame
  input, and fails if any pick is a heldout, draw, split, queue or frame member, or if a ranking pick lacks a correct `rankingExposure`.
  It checks names only; no label, draw content or accuracy figure is read.

## 5. Verification (acceptance 1 only)

- Guard test (`apps/extension/tests/cib41CompatCorpus.test.ts`): at least 10 selected; every `sha` is 40-hex or `NOT_PINNED`; no
  duplicate repository; none in the excluded lists (read from the committed files above), none a member of any frame/split/draw file in freeze2 or continuation, ranking picks declared; every hash and stratum re-derived; the selection
  re-derived from the pool equals the committed selection; all eligible strata covered. Mutation-checked: a bad SHA, a selected repository added to an excluded list, a removed excluded flag and a duplicate each fail the test (recorded in the PR).

## 6. Not done

| Item | Status |
|---|---|
| Accuracy gates (def/ref precision >= 99%, ref recall >= 95%) on this corpus | NOT_RUN (needs the engine run and labels) |
| Performance gates on this corpus | NOT_RUN |
| Labelling of any site in these repositories | NOT_RUN |
| references/composite/workspaces/stub coverage annotation | NOT_VERIFIED (section 4) |
| Licence check at pinned SHAs | NOT_VERIFIED |
| Real-browser verification | NOT_RUN |

Nothing from an analysed repository was cloned, fetched or executed to produce this list.
