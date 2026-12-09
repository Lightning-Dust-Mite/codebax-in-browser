# TypeScript project-shape support envelope (CIB-41, acceptance 3)

Status: derived from the code and tests at `origin/mvp-1.1` `6f76484b`. Nothing here was measured by a new run; every claim cites a
file and line, and everything the code or tests do not establish is listed as NOT_VERIFIED (section 6). This document does not
close CIB-41: acceptance 1, 2, 4 and 6 are separate.

Scope: which `tsconfig` / `jsconfig` / monorepo shapes `planProjects` (`apps/extension/src/indexer/ts/projects.ts`, "projects.ts"
below) handles completely, which it handles only partially (and the exact `partialReasons` string it emits), and which it refuses,
so that an unsupported shape is reported rather than silently guessed.

Paths are relative to `apps/extension/src/indexer/ts/` unless they start with `docs/`. "T" = `projects.test.ts`, "RO" =
`projects.relativeOracle.test.ts`, "WO" = `projects.workspaceOracle.test.ts`, "IR" = `importResolution.oracle.test.ts`.

## 1. Labels

| Label | Meaning here |
|---|---|
| SUPPORTED_COMPLETE | The config gets `partial: false` (`partialReasons` is `[]`) and its root files are tested equal to TypeScript's own for that shape: by `projects.relativeOracle.test.ts` for relative shapes (root files only, RO:138-141), and by `projects.workspaceOracle.test.ts` for workspace `extends` (root files and options, WO:176-186). Options of relative shapes are only unit-asserted (T:70-82). |
| PARTIAL(reason) | The config is returned with `partial: true` and the quoted reason (`projects.ts:740-741`). The options of the missing part are not applied. |
| REFUSED | A subset of PARTIAL: the indexer declines to read or compile the shape. The config keeps its reason, **owns no files** (`rootNames: []`) and its files fall to the inferred project (`projects.ts:690-697, 731-733`). |

Test status is reported separately from the label: a shape can be labelled from the code alone (marked "code only").

## 2. What a partial config does to the whole build

- Any partial config makes the build status `partial` (`indexSnapshot.ts:855-859`), and `configsDropped`, `programsDropped`,
  `programsFailed`, abort and timeout do the same. The reply is never `complete` while any of them holds.
- With a partial config the build folds (`indexSnapshot.ts:705`): only a config whose reasons are all `extends-not-relative:*` can
  contribute Tier A answers (`indexSnapshot.ts:715-717`); every other file, including files of complete configs and of the inferred
  project, abstains (test: `tierA.test.ts:280-299`, "a complete config in a partial build abstains too").
- Tier A answers are served only in developer-preview builds with the `SERVE_PARTIAL_TIER_A` switch on; release builds serve nothing
  from a partial index (`docs/discovery/adr/0016-missing-external-tsconfig-settings.md` heading and section 6.4). Accuracy of Tier A is
  NOT_VERIFIED there (section 7 of the ADR; ADR condition 6.2 item 1 unmet).
- A miss in a partial index means "not found in the partial index", never "no definition" (ADR-0016 section 6.1).

## 3. Exact `partialReasons` and where they come from

All strings are produced in `projects.ts`; the list is sorted and de-duplicated (`projects.ts:741`).

| Reason string | Emitted at | Class | Test |
|---|---|---|---|
| `extends-not-relative:<spec>` (one per package `extends`, also non-string or bare `.` / `..`) | `projects.ts:683`, from `stripPackageExtends` (`:355-373`) | PARTIAL (config still owns its files, the base is not applied) | T:84-90, T:280-286, T:557-594, WO:189-217 |
| `extends-refused` | `projects.ts:503-521` (`chainRefused`) | REFUSED | T:237-247, T:249-265, T:266-270, T:288-303, T:337-349 |
| `pattern-limit` | `projects.ts:689` (`boundSpecs` / base `rawSpecsOk`, `:398-414, :476-486`) and `:730-733` (matcher budget) | REFUSED | T:143-147, T:172-195, T:308-328; `indexSnapshot.test.ts:556-561` |
| `files-limit` | `projects.ts:684-686, :516` | REFUSED | T:402-407; `indexSnapshot.test.ts:577-582` |
| `config-bytes-limit` | `projects.ts:515, :671` | REFUSED | T:437-458 |
| `config-unreadable` | `projects.ts:670-672` (file text undefined: not valid UTF-8, over the host's per-file byte cap, or absent) | REFUSED | none direct (only a comment at `indexSnapshot.test.ts:565`): NOT_VERIFIED |
| `config-syntax` | `projects.ts:677-679` (TypeScript JSON parse error or non-object root) | REFUSED | T:124-128 (asserts partial and inferred files, not the string) |
| `diagnostic:TS<code>` (TS 18002 and 18003 are skipped, `:715`) | `projects.ts:714-717` | PARTIAL | none direct: NOT_VERIFIED. ADR-0016 report section 2 records one real case: `@sindresorhus/tsconfig` 8.0.0 `node20` is invalid in TS 5.9.3 and becomes partial |
| `reference-missing:<path>` (path as TypeScript spells it, e.g. `/gone`) | `projects.ts:723` | PARTIAL | T:98-114 (`reference-missing:/gone`), T:739-751 |

`configsDropped` (not a reason string) counts configs beyond `MAX_CONFIGS = 200` (`projects.ts:41, 778-781`); they are never parsed,
the build becomes partial (`indexSnapshot.ts:857`) and `tierA` is gated off (`indexSnapshot.ts:682`). Tests: T:149-156,
`tierA.test.ts:384-390` ("a config beyond the config limit": all abstain).

## 4. Shape table

### 4.1 Config discovery and ownership

| Shape | Label | Evidence |
|---|---|---|
| `tsconfig.json` in any directory | SUPPORTED_COMPLETE | discovery `projects.ts:757-762`; T:53-68 |
| `jsconfig.json` (allowJs defaults); `tsconfig.json` wins in the same directory | SUPPORTED_COMPLETE | `projects.ts:761`; T:116-122; RO:73 |
| Config with another name (`tsconfig.app.json`, `tsconfig.base.json`) | SUPPORTED_COMPLETE only when a `references` entry points at it (that makes it a config project). A base reached only by a relative `extends` is read as a base, not discovered as a config project. Otherwise it is not discovered (code only, no test of the unreferenced case, section 6) | `projects.ts:760-761, 747-751`; T:98-114; RO:91 |
| Nested configs: a file belongs to the deepest config that lists it, ties by path | SUPPORTED_COMPLETE (design choice, not a tsc equivalence claim) | `projects.ts:788-797`; T:53-68; RO:87 ("nested config takes its own files") |
| Files no config lists (loose scripts, files outside `include`) | Not flagged: they go to the inferred project with guessed options and the build is not marked partial for them (see gap G1) | `projects.ts:798`, `:60-73`; counted in `coverage.files.inferred` (`indexSnapshot.ts:813`); `indexSnapshot.test.ts:124` |
| More than 200 configs | PARTIAL(`configsDropped`, no reason string) | section 3 |

### 4.2 File selection inside one config (own `files`/`include`/`exclude`)

All of these are checked by RO against `ts.getParsedCommandLineOfConfigFile` on a real temp directory: for every config of the plan,
`partialReasons` must be `[]` and the sorted root files must equal tsc's (RO:132-143). 24 fixtures, all SUPPORTED_COMPLETE:

empty config (RO:44), `allowJs` (45), `outDir` / nested `outDir` with `allowJs` / `declarationDir` leaving the default include
(46-50), include a directory, `.`, globs with globbed excludes (51-55), `files` beside `include` and `files` only (56-57), `?` and
extension wildcards (61), `**` (62), dot files and dot directories (63-67), vendored `node_modules` outside the default include
(68-71), uppercase extension (72), jsconfig (73), base `outDir` and `exclude` relative to the base (74-81), `extends` array where the
last `include` wins (82-86), nested config (87-90), solution style with referenced configs (91-95), reference to a directory (96-101),
comments, trailing commas and a byte-order mark (102-105).

Also tested outside the oracle: `.d.ts` shadowed by `.ts` and `.js` by `.ts` (T:377-394, code `projects.ts:538-552`), a wildcard-ending
`exclude` covering subdirectories (T:396-400), the child value winning over any base (T:367-375), 20 adjacent `**` collapsing
without a partial flag (T:161-170, code `:383-396`).

Deliberate differences from tsc: an explicit `include` of `node_modules/...` yields no root files, and those files fall to the
inferred project (RO:145-153, code `projects.ts:536`, DEFAULT_EXCLUDE). `.json` files are never roots (comment `projects.ts:527`;
`SOURCE_EXTENSION` `host.ts:22`); RO:58-60 proves only the case where no explicit `.json` entry exists (gap G4).

### 4.3 `extends`

| Shape | Label | Evidence |
|---|---|---|
| Relative `extends`, single or array, options and lists merged, last array entry wins, paths re-anchored to the defining file | SUPPORTED_COMPLETE (root files compared with tsc at RO:74-86; merged options only unit-asserted, T:70-82) | `projects.ts:590-611`; T:70-82, T:355-375; RO:74-86 |
| Leading `${configDir}` in `include`/`exclude`/`files`, anchored at the extending config | SUPPORTED_COMPLETE | `projects.ts:563-582`; T:462-500; RO fixtures "configDir in ..." (own include/exclude/files, base include/exclude, two-level chain, base and own `outDir`, other-case spelling; compared with tsc on a real directory, CIB-41); WO:82-104 (compared with tsc) |
| Chain within caps: depth 8, list 8, 64 files, each base parsed once per plan, shared bases between configs | SUPPORTED_COMPLETE | `projects.ts:381, 417-418`; T:271-278, T:408-435 |
| Package `extends` into the same snapshot via a workspace link (section 4.4) | SUPPORTED_COMPLETE under the conditions there | `projects.ts:290-352` |
| Package `extends` from an external package (e.g. `@tsconfig/node20`, `astro/tsconfigs/strict`, `@docusaurus/tsconfig`) | PARTIAL(`extends-not-relative:<spec>`): the stripped base's options AND its `include`/`exclude`/`files` are dropped (`projects.ts:355-373`), so the root-file set can differ from tsc's, not only the options | T:84-90; WO:214-217; ADR-0016 section 6 addenda (frame of 5 repositories) |
| Bare `.` or `..` as `extends` | PARTIAL(`extends-not-relative:.`) | `projects.ts:80-81`; T:280-286 |
| Relative `extends` that does not exist, climbs above the snapshot root, or is not valid JSON | REFUSED(`extends-refused`) | `projects.ts:506-516`; T:237-247 |
| Cycle (including through the config itself), or a base reachable by two paths (diamond) | REFUSED(`extends-refused`) | `projects.ts:510-511`; T:249-270 |
| `extends` list over 8, chain over depth 8, or over 64 files | REFUSED(`extends-refused`) | `projects.ts:503, 507, 512`; T:288-303 |
| A relative base whose own `extends` is a package, a bare dot or a non-string | REFUSED(`extends-refused`) | `projects.ts:506`; T:337-349 |
| Include/exclude over the pattern bounds (len 1024, 64 segments, 256 patterns, over 3 `**`, over 16 wildcards, over 2 in one segment, segment over 128 chars), in the config or in a base | REFUSED(`pattern-limit`) | `projects.ts:376-396, 398-414, 476-486`; `host.ts:86-88`; T:143-147, T:172-195, T:308-328 |
| `files` list over 50,000 (own or base) | REFUSED(`files-limit`) | `projects.ts:525`; T:402-407 |
| Config text over the 2 MiB per-plan parse budget (root configs and bases) | REFUSED(`config-bytes-limit`) | `projects.ts:424`; T:437-458 |

### 4.4 Monorepos and workspace-package `extends`

A package `extends` (`"@scope/cfg"` or `"@scope/cfg/sub.json"`) is rewritten to a relative path only when all of the following
hold (`projects.ts:290-318, 257-282`); any failure leaves today's PARTIAL(`extends-not-relative:<spec>`) and nothing is guessed:

- the name is lower-case and well formed, and any subpath ends in `.json` (`:132-147`; T:557-594 `caseTypo`, `subpathWithoutJson`);
- exactly one `package.json` in the snapshot carries that name, it has no `exports` and no `typesVersions`, and every `package.json`
  was readable within caps (5000 files, 256 KiB each, 8 MiB total) and none was dropped as an invalid path (`:86-130, 296-299`;
  T:560-562 `exportsMap`, T:700-707, T:813-843);
- the base file is the subpath, else the `tsconfig` field (plain relative `.json` path inside the package), else the package's
  `tsconfig.json`, and exists in the snapshot (`:303-318`; T:523-542, T:753-768, WO:230-249);
- a link is proven by the nearest `package.json` of the extending config (`:264-282`).

| Link proof | Label | Evidence |
|---|---|---|
| Every declaration is `workspace:*` (pnpm, yarn berry, bun): no membership check | SUPPORTED_COMPLETE | `:270`; T:515-521; WO:82-104 |
| Every declaration is `workspace:*` or `workspace:<x.y.z>` equal to the package's own plain version, and the root `package.json` `workspaces` (array or `{packages:[...]}`) covers the directory with every glob understood and no `node_modules` segment (ADR-0016 section 6.5) | SUPPORTED_COMPLETE | `:273-274, :175-254`; T:646-678; WO:149-170 (tech-interview-handbook layout, compared with tsc); `docs/engineering/evidence/CIB-143/workspace-exact-version/README.md` |
| npm / yarn classic: root `workspaces` covers the package and each declared range (`*`, `x.y.z`, `^x.y.z`, `~x.y.z`) is satisfied by the package's own version; no `pnpm-workspace.yaml` | SUPPORTED_COMPLETE | `:277-281, :157-173`; T:544-555, T:845-857; WO:105-133 |
| Same, but a `pnpm-workspace.yaml` exists | PARTIAL(`extends-not-relative:<spec>`) | `:277`; T:845-857 |
| `pnpm-workspace.yaml` is the only membership evidence (no root `workspaces`) and the range is not `workspace:*` | PARTIAL(`extends-not-relative:<spec>`) | `:271-274`; T:575-578 `pnpmYamlOnly`; ADR-0016 section 6.5 |
| Range not understood: `workspace:^`, `workspace:~`, bare forms, comparators, prereleases, leading zeros, `latest`, `>=1.0.0 <2`, version mismatch, missing or non-string version | PARTIAL(`extends-not-relative:<spec>`) | `:149-173, 236-241`; T:545-555, T:680-738; WO:257-272 |
| Root `workspaces` with negation or absent: tested. Braces, bad segments, over 16 segments, over 256 entries: code only, no test | PARTIAL(`extends-not-relative:<spec>`) | `:176-214`; T:715-721 (absent, negation only) |
| Duplicate package name, missing link, typo in name, link declared for a different name | PARTIAL(`extends-not-relative:<spec>`) | T:557-594; WO:189-205 |
| Resolved package whose base itself extends an external package, or a cycle in the base chain | PARTIAL(`extends-not-relative:<spec>`): original entries are restored | `:348-351`; T:582; WO:214-217, 272 |

Layouts with a real tsc differential: pnpm-style `workspace:*` with subpath and `${configDir}` (WO:82), npm workspaces glob with a
`tsconfig` field and relative chain (WO:105), root `tsconfig.json` fallback with unscoped name and `extends` array (WO:121), package
file without `include` inheriting `files`/`exclude` relative to the package (WO:134), tech-interview-handbook layout (WO:149). The
oracle makes `node_modules/<name>` a symlink to the package, as a package manager would; the indexer never reads `node_modules`.

### 4.5 Project references

| Shape | Label | Evidence |
|---|---|---|
| Solution-style root (`"files": []` plus `references`), each referenced config owns its sources; reference by file or by directory | SUPPORTED_COMPLETE for root-file selection | `projects.ts:718-724, 747-751`; T:98-114; RO:91-101 |
| Reference to a path with no config in the snapshot | PARTIAL(`reference-missing:<path>`) | `projects.ts:723`; T:98-114 |
| Imports across a reference resolve to sources (no `.d.ts` output is needed) | by design (comment `projects.ts:747-751`); `ts.resolveModuleName` over the snapshot host equals tsc's on a real directory for a composite pair reached by relative path and by `paths` alias (IR fixture "project references", PASS, `importResolution.oracle.test.ts`; `ts.createProgram` with `projectReferences` was NOT_RUN); see gap G6 | T:98-114 asserts ownership only |

### 4.6 Size envelope (caps in code)

`MAX_CONFIGS` 200 (`projects.ts:41`); `MAX_PROGRAMS` 200 (`indexSnapshot.ts:44`, `programsDropped` makes the build partial, `:857`);
`MAX_EXTENDS_LIST` 8, `MAX_EXTENDS_DEPTH` 8, `MAX_CHAIN_NODES` 64 (`projects.ts:381, 417-418`); `MAX_CONFIG_BYTES` 2 MiB
(`:424`); `MAX_FILES_LIST` 50,000 (`:525`); pattern caps `host.ts:86-88` and `projects.ts:376-380`; package.json caps `projects.ts:86-88`.
Per-file and per-snapshot source caps are outside this document.

## 5. Offline evidence and its limits

- ADR-0016 (`docs/discovery/adr/0016-missing-external-tsconfig-settings.md`, sections 5 and 6, addenda of 2026-12-08) and
  `founder-test/research/partial-config/REPORT.md` (research output kept in the primary working directory beside the repository,
  not tracked in git; dated 2026-12-07, TypeScript 5.9.3).
- **Sample, lower bound, popularity-biased.** The report's corpus is 41 popular TypeScript repositories and 338 tsconfigs, with at most
  12 tsconfigs per repository (shallowest first); the figures are lower bounds and carry popularity bias (REPORT.md section 1).
  They are not a prevalence estimate for repositories in general.
- Within that sample: at least one package `extends` in 13/41 (32%); 5 of those 13 extend a workspace package inside the snapshot
  (prisma, shadcn-ui, date-fns, docusaurus, astro) and would be resolved exactly by the workspace rule; a different set of 8/41 (20%) repositories needs an external base
  (cheerio, fastify-cli, jest, redux-toolkit, got, ky, type-fest, typeorm) (REPORT.md section 1). The code path for the 5 is section 4.4;
  whether each of those 5 actually reaches `partial: false` was not re-run for this document (gap G7).
- CIB-143 re-classification of the 9-repository complete-bucket corpus: only tech-interview-handbook changed, partial to complete, after
  `workspace:<exact version>` (`docs/engineering/evidence/CIB-143/workspace-exact-version/README.md`). Config completeness only; the
  Gate B accuracy score is NOT_RUN there.
- ADR-0016 addendum (CIB-153): the 14-member partial frame, including exclusion of repositories with `extends-refused` or
  `reference-missing`, and the statement that Gate B on the partial bucket is NOT_VERIFIED.
- RO and WO are differential tests against TypeScript itself on small synthetic trees, and test config-selection equivalence, not
  navigation precision or recall.

## 6. NOT_VERIFIED and gaps

| # | Gap | Basis |
|---|---|---|
| G1 | Files outside every config (and repositories with no tsconfig at all) are analysed in the inferred project with guessed options, and the build is not marked partial for that. Only the count `coverage.files.inferred` is reported. ADR-0016 section 6.4 notes 67 of ky's files fall there and are Tier B. Whether the UI or publisher surfaces this is not established by projects.ts. | `projects.ts:60-73, 798`; `indexSnapshot.ts:813, 855-859` |
| G2 | `pnpm-workspace.yaml` is not parsed; a pnpm-only repository (no root `workspaces`) stays partial for every range other than `workspace:*`, and an npm/yarn glob route is refused when the yaml exists. A disagreement between the two membership sources is an accepted, unmeasured risk. | `projects.ts:271-277`; ADR-0016 addendum "pnpm-workspace.yaml and the workspace membership check" (no behaviour change scheduled) |
| G3 | Root `workspaces` globs with negation (`!x`), braces or unusual characters are not understood and refuse; how common they are is unmeasured. | `projects.ts:176-214`; T:718-722 |
| G4 | An explicit `.json` entry in `include` or `files` is not a root (JSON is not indexed). Only the no-explicit-entry case is compared with tsc. | `projects.ts:527, 639`; RO:58-60 |
| G5 | Configs with names other than `tsconfig.json`/`jsconfig.json` that nothing references or extends are not discovered. No test pins this. | `projects.ts:758-762` |
| G6 | PARTIAL. `importResolution.oracle.test.ts` ("IR") compares `ts.resolveModuleName` over the snapshot host (options from `planProjects`) with tsc on a real temp directory: 11 synthetic fixtures, 51 queries (relative extensionless/index/`.js`->`.ts`/json, node10, node16 ESM vs CJS, `baseUrl`+`paths` incl. fallback and extends-base resolution, `rootDirs`, `moduleSuffixes`, project references, package `imports`, self-name `exports`): all agree (PASS). Known differences, pinned as expected-gap tests that fail when the gap closes: dependency stubs under `node_modules`, `@types`, and workspace packages imported by name resolve in tsc and are unresolved here, because the snapshot has no `node_modules` (G6-dep-stub, G6-at-types, G6-workspace-link). NOT_RUN: `createProgram`-level file sets, `typeRoots`/`types`, `preserveSymlinks`, case-insensitive file systemsClassic mode, real repositories. Served-definition accuracy (Gate B) is NOT_VERIFIED. | IR; RO:132-143; WO:176-186 |
| G7 | Which real repositories of the 41-repo sample reach `partial: false` after the workspace rules: not re-run for this document. REPORT.md predates the workspace and exact-version rules (CIB-93, CIB-143). | REPORT.md section 1 |
| G8 | `config-unreadable` and `diagnostic:TS<code>` have no direct unit test of the reason string. `config-syntax` is tested for behaviour, not the string. | section 3 |
| G9 | Yarn PnP (`.pnp.cjs`), `extends` through `node_modules` that a repository vendors into the snapshot, package `imports`, TypeScript 5.x `extends` of a package `exports` subpath: not handled and not tested. A package with `exports` is refused, not resolved. | `projects.ts:299`; REPORT.md section 6 ("package.json `imports`" unverified) |
| G10 | Accuracy gates (definition/reference precision and recall) on the new strata, performance and real-browser verification: not covered by this document (CIB-41 acceptance 2, 4, 6). The ADR-0016 partial-bucket Gate B is NOT_VERIFIED. | ADR-0016 section 7 |
| G11 | Ownership when two configs both list a file (e.g. root `include: ["."]` plus a nested config) is "deepest wins". Whether this matches what a user's editor shows, and the effect on `references`, is untested beyond T:53-68 and RO:87. | `projects.ts:788-797` |
