# ADR-0016: Resolving missing external tsconfig settings: experiment and decision (status: ACCEPTED-WITH-CONDITIONS; experiment reported 2026-12-07; Tier A eligibility, the serving tag, the build switch and the `partial` reply are implemented; a tagged Tier A shard is served as `partial` only in developer-preview builds with the switch on, release builds serve nothing: section 6.4)

Status: ACCEPTED-WITH-CONDITIONS
Date: 2026-12-07
Scope: what the TypeScript indexer may do when a `tsconfig`/`jsconfig` `extends` points at a package (for example a shared base such as `@tsconfig/node20`) whose file is not in the snapshot. Today such a config is marked partial (ADR-0006, `indexer/ts/projects.ts`, "an `extends` pointing at a package marks the config partial") and the build is stored flagged partial (ADR-0007 addendum 2026-12-07).

> **Numbering.** The request that created this stub named it ADR-0014. `0014-human-authorization-workflow.md` already exists in this directory (and `0015-docusaurus-website.md`), and ADR ids are stable (`docs/discovery/DOC-CONVENTIONS.md`, "Links and ids"), so this stub takes the next free id, 0016. Where the ADR-0007 addendum says "the serving-policy ADR" it means this one.

## 1. Context

The founder approved, on 2026-12-07, Option B: support explicitly marked partial indexes. The binding rules from that decision: a partial index never masquerades as complete; navigation results are served only when their correctness can be reliably established; missing compiler configuration must not silently produce guessed definitions; the indexer abstains when configuration uncertainty affects semantic correctness. The storage and wire contract is in the ADR-0007 addendum. Whether any hit from a partial entry may be served is NOT decided there; it is decided here, after the experiment.

A missing external base can change `compilerOptions` that decide which declaration an identifier binds to (`paths`, `baseUrl`, `moduleResolution`, `module`, `target`/`lib`, `allowJs`, `jsx`, `types`, `strict`-family flags that change narrowing). A wrong value yields a confidently wrong definition, which the precision requirement of Gate B (ADR-0005) forbids.

## 2. Experiment question

For which missing external `extends` bases can the settings that matter for binding be established without guessing, without executing repository code and without a new permission, and what precision do hits served under that resolution reach?

## 3. Mechanisms under evaluation

| Id | Mechanism | Constraint |
|---|---|---|
| M1 | A shipped allowlist of pinned shared bases (their data-only `tsconfig` JSON), keyed by the exact package version proven by the repository's lockfile integrity | No network, no execution. A base is used only when the lockfile entry (name, exact version, integrity hash) matches the shipped pin; anything else is not resolved. |
| M2 | A single pinned fetch of one base file | A NEW permission (host access) and therefore a founder decision. Not adopted by default; this ADR only records the option. |
| M3 | Differential resolution: resolve the file under each plausible setting of the missing options and keep a hit only when every plausible setting yields the identical target | Abstain on any disagreement. Pure computation over the snapshot; the cost multiplies by the number of settings tried and must fit the existing quotas. |
| M4 | Abstain-only: serve no hit from any build whose configuration is incomplete | The default until this ADR is accepted. |

## 4. Acceptance criteria (all must hold for a mechanism to be accepted)

- Definition precision and reference precision of SERVED hits at least 99% each, and reference recall at least 95% (the thresholds of ADR-0005), measured as Gate B measures it (ADR-0005, held-out split, agent-adjudicated static corpus label, interval reported, never a bare "99%"). Partial outcomes are scored in their own bucket (ADR-0005 amendment of 2026-12-07) and are not pooled with complete outcomes.
- Never guess: a hit whose correctness is not established is abstained, not served.
- No new permission without a recorded founder decision (so M2 is out unless the founder approves it).
- No repository code is executed (no `require` of a config, no plugin, no script).
- No unrestricted dependency fetching: no `npm install`, no registry traversal, no resolution of arbitrary packages.
- Resource quotas, cancellation, lifecycle and privacy requirements (ADR-0006, ADR-0007, `docs/engineering/DATA-RETENTION.md`) are unchanged.

## 5. Results

Recorded in the campaign research report (kept outside this repository; data-only, nothing from the analysed repositories was executed; extension `indexSnapshot` unmodified, TypeScript 5.9.3). Summary, so this ADR is self-contained. Every number is a sample measurement, see 5.6.

### 5.1 Corpus
41 popular TypeScript repositories, 338 tsconfigs (lower bound: at most 12 per repository, shallowest first; popularity bias). At least one package `extends`: 13/41 (32%). Of those 13, 5 extend a workspace package inside the snapshot (resolvable exactly from the snapshot, no network) and 8/41 (20%) need an external base. A root lockfile exists in 35/41 repositories but in only 4 of the 8 external-base repositories (cheerio, jest, redux-toolkit, typeorm). Correction recorded in review: the first count (4 workspace, 9 external) classed shadcn-ui's `@workspace/typescript-config` as external; the workspace check of the experiment data shows it is a workspace package in the snapshot (`templates/next-monorepo/packages/typescript-config/package.json`), so it is counted as workspace here.

### 5.2 Bases
11 packages, 55 versions, 94 JSON files; all 55 tarballs passed their registry integrity check. `module`/`moduleResolution` changes between versions of one package (for example one package moves from commonjs/node to node16 to node20, and one node20 value is invalid in TS 5.9.3 and would make the config partial). 8 of 94 base files extend another file (the whole chain is needed), and relative paths in a base re-anchor to the base's directory. Only 37 distinct distilled option sets exist.

### 5.3 Differential resolution (M3 data)
On one repository (ky, 98 files, 54,921 occurrences; today's partial index V0 plus 30 variants, 31 in all): 39,222 occurrences have a definition in some variant; 39,176 (99.88%) are identical in all 31; 46 are answered only in some variants (all member accesses; V0 already abstains); 10 sites change target in 8 variants (member-access sites such as `.value` of a union). 933 external-versus-abstain label changes are lib dependent. Verified identifiers: all declaration targets and usage-site sets were identical in all 31 variants. Policy check against the 15 real bases as truth, serving only where V0 and every variant agree: 39,176 served, 0 wrong target, 0 missing (coverage 99.88%). 39,176 / 99.88% is the count where V0 and every variant agree and includes 2,896 member accesses that Tier B abstains; Tier A coverage is lower: measured in section 6.4.
Other snapshots: TanStack query-core 35,119 occurrences, 75% identical, 0 different targets (extensionless relative imports are unresolved under node16/nodenext: 264 specifiers, 8,409 answers become abstentions); zustand 99.7% and ofetch 99.9% identical, 0 different targets. A synthetic project confirms that extensionless and directory specifiers abstain under node16, `moduleSuffixes` retargets, and `allowJs`, `baseUrl`, `paths` and `rootDirs` add resolutions, while `./b.js` and `./i.ts` resolve everywhere.

### 5.4 Mechanisms
- M1: low precision risk only if the version is proven and the whole chain is pinned. Recall is low to medium: by the lockfile-version rule 2 of the 8 external-base repositories are determinable, 4 abstain (no lockfile or only a version range), 2 unchecked (shadcn-ui moved out of the external group; it had been among the unchecked). Size 1.1 KB gz distilled or 5.8 KB gz full for the 94 files; no new permission. Medium effort.
- M2: rejected. It needs a new host permission (a founder decision), lockfile integrity covers the whole tarball, a repository can name any package, viewed packages would leak, and it adds little over M1.
- M3: no data source and no permission needed; 0 wrong of 39,176 against 15 real bases on ky; recall 99.9% (ky), 99.7% (zustand), 75% (query-core). About 2.2 s per ky run in node; browser timing is unmeasured. Medium effort.
- M4: already the current behaviour; today's partial answers are a subset of the real answers on every sample.

### 5.5 Proven
From the TypeScript documentation: `./x.js` maps to `x.ts` in all modes; `baseUrl` never affects relative specifiers; node16/nodenext need explicit extensions and no directory index; `moduleSuffixes` and `rootDirs` affect relative resolution; a package `extends` resolves through the package's `tsconfig` field or root `tsconfig.json`; `${configDir}` re-anchors paths.

### 5.6 Measured on a sample only, and unverified
All agreement numbers come from 1 repository by 31 variants, 3 repositories by 14, and 1 synthetic project. Gate B was NOT measured on a labelled corpus: zero errors in these samples is not a precision claim. Unverified: more repositories; why node20 versus node16 retargets the `.value` hit; lockfile determinability for several repositories and hoisted monorepos; `package.json` `imports`; browser time of the per-hop eligibility pass (section 6.4 gives the node figure only).

## 6. Decision

Status: ACCEPTED-WITH-CONDITIONS (the founder rules of 2026-12-07 apply: only reliably established results are served; abstain when configuration uncertainty affects correctness). M2 is not adopted.

### 6.1 Serving policy (replaces the default of ADR-0007 A8 once the conditions below are met)
Every partial index keeps its partial marker; nothing is served as complete while any configuration is partial.
- **Tier A, may be served, labelled partial:** a hit identical across the variant ensemble (V0 plus bundler, node10 and node16 resolution, or the consistency-filtered subset; as implemented, section 6.4: a per-hop re-resolution, not k full analyses) whose chain consists only of declarations, same-file bindings and relative imports with an explicit `.js`, `.ts`, `.mjs` or `.cjs` extension to a file present in the snapshot. With the base missing, `rootDirs`, `moduleSuffixes` and `allowJs` cannot be seen, so for a partial configuration they must be assumed to apply always. The ensemble above has no such variants, and the experiment's synthetic test showed that `moduleSuffixes` retargets `./b.js` to `b.ios.ts`, `rootDirs` re-roots, and `allowJs` prefers `b.js` over `b.ts`. Therefore a relative-import hop is Tier A only if (i) the ensemble also includes `moduleSuffixes`, `rootDirs` and `allowJs` variants and all agree (implemented as the per-hop settings of section 6.4), AND (ii) the target is the unique candidate file, with no sibling candidate in the snapshot (no `b.d.ts`, `b.js`, `b.<suffix>.ts`, `b.mjs` or `b.cjs` variant, and no other file reachable through a `rootDirs`-style re-rooting). Declarations and same-file bindings remain Tier A.
- **Tier B, abstain:** member accesses on typed values; extensionless and directory relative specifiers; in-repo bare specifiers, aliases, `baseUrl`, `paths`, `#imports` and self-name; anything where `rootDirs`, `moduleSuffixes` or `allowJs` could apply; anything that differs across the ensemble; every `external` label.
- A miss means "not found in the partial index", never "no definition" (reply `incomplete`).
- Usages stay `unknown` with no rows until a separate amendment proves rows; ADR-0012 sections 5a and 5.4 would need amending first.

### 6.2 Conditions before any release claim
1. The Gate B partial bucket (ADR-0005 item 6) is measured on a labelled corpus of repositories with package `extends`, with definition precision >= 99%, reference precision >= 99% and reference recall >= 95% on SERVED results; the labelled corpus must include the relative-import cases of the Tier A rule (`moduleSuffixes`, `rootDirs`, `allowJs`, sibling candidates).
2. The downgrade guard of ADR-0007 A9 is tested against the old logic before any build writes a partial record.
3. Browser timing of the per-hop eligibility pass (section 6.4; not k analyses) is measured within the index-time budgets.
4. No new permission is added.
Until all four hold, the ADR-0007 A8 default (serve no hits) stays in force.

### 6.3 Next add-ons, in order
1. Data-only workspace-package resolution (5 of the 13 package-extends repositories extend a workspace package inside the snapshot: resolvable exactly, no network).
2. Optional M1 allowlist (pinned name@exact-version through a lockfile-verified version; whole chain pinned; re-anchored paths) to upgrade a partial index to complete.

### 6.4 Implementation record (CIB-94 eligibility pass, CIB-96 serving tag; amended 2026-12-07)
This replaces the "k analyses" wording above. The ensemble is NOT k full analyses: the definition walk runs once (V0), and a per-hop eligibility pass runs inside `indexFile` (`indexer/ts/indexSnapshot.ts`, `indexer/ts/tierA.ts`).
- **Per-hop mechanism.** Each relative import hop is re-resolved with `ts.resolveModuleName` under up to 11 settings: V0 plus `moduleResolution` {classic, node10, node16, nodenext, bundler} x `allowJs` {false, true}, varying only the options the leaf config's own `compilerOptions` does not set. A hop is Tier A only if the resolved file is the same under every setting and passes the unique-candidate rule (ii): no other snapshot path starts with `<dir>/<stem>.`, and no path collides case-insensitively. Chains are walked alias by alias, at most `MAX_ALIAS_HOPS` = 16; member accesses, extensionless and directory specifiers, `export *` hops, JavaScript files, files of refused configs and every `external` label abstain (written as `FLAG_ABSTAIN`, target 0).
- **Eligibility is fail-closed and per build.** A build is eligible (`IndexOutcome.partial.tierA`) only if the input is complete, nothing was skipped, no limit was hit and at least one file was checked; a build that fails the gate rewrites its served files as all-abstain.
- **Serving tag.** An eligible build travels as `serving: 1` on the wire verdict (`analyzer/protocol.ts`, strict parser: only the number 1, only with reasons exactly `["index-partial"]` and nothing skipped), and is stored as the manifest policy tag `serving: 1`, valid only with state `partial` (`store/shardStore.ts` `isManifest`). No `DB_VERSION`, `TS_OPTIONS_TAG` or `TS_ANALYZER` bump. Replacement rank: complete 2 > partial with the current tag 1 > partial untagged or tagged by an older policy 0; a put replaces an intact entry only when it outranks it, re-checked inside transaction 1. Entries written by the first partial-index build (S1, PR #282) carry no tag, rank 0, are never served and are replaced only by a re-index; releasing that build without the tag-writing build is not recommended. An S1-era reader does not serve a tagged entry by default: its default read and list exclude every partial entry, and it returns one only to a caller that passes `acceptPartial`, which no caller does (test `store/shardStore.serving.test.ts`).
- **Serving switch.** A build-time switch `SERVE_PARTIAL_TIER_A` exists in the code (`analyzer/swWiring.ts`, read by `sw/shardQuery.ts`; default off in release builds). Developer-preview builds may define it on (Python dev-flag precedent); accuracy is NOT_VERIFIED and no IDE-grade claim is made. The `partial` wire status and the lazy UI were not part of that slice; they now exist (`sw/shardQuery.ts`, `lazy/transport.ts`) and are exercised by the Tier A switch-on golden scenario `GJ-TS-RESULT-001`.
- **Measured (S2b1 oracle run, node, TypeScript 5.9.3; sample measurements, not Gate B).** Tier A served 3,362 of the 39,176 occurrences on which V0 and all 31 variants agree on ky = 8.6% overall, because 67 files outside the tsconfig `include` fall to the inferred project (guessed options, Tier B); inside the 31 eligible files 90.4% are served. Same measure: query-core 73.1%, zustand 81.1%, ofetch 85.9%. The 99.88% of section 5.3 is the upper bound of agreement, not Tier A coverage. Index-time overhead of the pass: +5 to +10% on ky against the planned under 5%: not clearly met. Browser timing remains unmeasured.
- **Status of 6.2.** Conditions 1 and 3 are not met. The reference criteria of 6.2 item 1 (reference precision and recall) are NOT_RUN: no partial usages are served. Condition 2 (downgrade guard) is tested against the old logic (`shardStore.partial.test.ts`) and the S1 logic (`shardStore.serving.test.ts`).

### 6.5 Exact workspace-version references (founder decision 2026-12-08, CIB-143)
The founder approved supporting an exact `workspace:<version>` reference (for example `workspace:0.0.0`, as `apps/portal` declares `@tih/tsconfig` in tech-interview-handbook) in workspace-package `extends` resolution (`indexer/ts/projects.ts`). Until then only `workspace:*` was proven linked. The rule, all conditions mandatory and any failure leaves the config partial with today's reason (`extends-not-relative:<spec>`), nothing guessed:
- Every declaration of the package in the nearest `package.json` (`dependencies`, `devDependencies`, `optionalDependencies`) is `workspace:*` or `workspace:<x.y.z>`, where `<x.y.z>` is a plain version (no prerelease or build metadata, no leading zeros) and is string-equal to the `version` of the matching local package. A missing, non-string or different `version` refuses.
- Not accepted, behaviour unchanged: `workspace:^`, `workspace:~`, bare forms (`workspace:^`, `workspace:~`), comparators, prereleases and a non-`workspace:` range under a pnpm repository.
- Workspace membership is verified from the root `package.json` `workspaces` globs (every glob understood, the package directory covered, no `node_modules` segment). `pnpm-workspace.yaml` is not parsed and never stands in for the root field, so a pnpm-only repository without a root `workspaces` field stays partial.
- The package must be the only `package.json` of that `name` in the same pinned snapshot, with no `exports` or `typesVersions`; the snapshot must be fully readable (no dropped path, no size or count cap hit). The base file is chosen as before (subpath, `tsconfig` field, root `tsconfig.json`) and must be a plain relative path inside the package directory that exists in the snapshot. Symlinks cannot occur: extraction drops them (`tar.ts`, `snapshot/extract.ts`) and a snapshot is a path-to-bytes map.
- The rewritten `extends` goes through the unchanged chain walk (cycle, depth, node, byte and pattern limits); a refused chain restores the original entries. A config becomes complete only if no other partial reason remains.
- No new registry, host permission or network access; nothing is read from `node_modules`. Tests: `indexer/ts/projects.test.ts` (positive tech-interview-handbook layout and negative controls) and `projects.workspaceOracle.test.ts` (TypeScript 5.9.3 `getParsedCommandLineOfConfigFile` over a temp tree with a `node_modules` symlink). Corpus re-run: `docs/engineering/evidence/CIB-143/workspace-exact-version/`. ADR-0005 is not changed by this rule (bucket assignment stays an owner decision).

## 7. Evidence-integrity label

Experimental (sample measurements, not Gate B). Implementation behaviour is covered by unit and oracle tests (section 6.4); serving accuracy is NOT_VERIFIED; conditions 6.2 not yet met.

## Addendum 2026-12-08 (CIB-153, founder decision): partial-bucket frame after the complete-bucket reclassification
This appends to the record; nothing above is rewritten.
- The 9 repositories of the v1 complete corpus are 0 of 9 complete (PR #311, preserved). Under the unchanged S2 frame rule of section 6.2 and S2-PLAN (partial only because of a package `extends` no workspace package resolves, the indexer's reasons being exactly `extends-not-relative:<spec>`), 5 enter the partial frame: project-nomad, Understand-Anything, lerna, styled-components, xyflow. lx-music-desktop, ink and socket.io are excluded (extra reasons `extends-refused`, `reference-missing`); tech-interview-handbook is held until the indexer revision links `workspace:<exact version>` (CIB-143, evidence there); its classification is re-run at that revision.
- The 5 entrants are development-exposed and forced to `dev`; the partial frame is now 14 members and the unchanged split rule `gateb-partial-split/v1` is SUFFICIENT (8 heldout, 6 dev), with `labelling_allowed = false` until every member is confirmed against the indexer. Section 6.2 condition 1 (Gate B partial bucket measured) stays unmet; precision/recall requirements are unchanged; reference precision and recall stay NOT_RUN.
- External-package resolution stays out of MVP1.0 (no registry host permission, no unrestricted fetching): partial repositories keep explicit partial indexes and honest abstention; the safe pinned data-only external config resolution is a future research task and not a prerequisite for this frame.
- Plan, data and hashes: `docs/engineering/GATE-B-CORPUS-V2-PLAN.md`, `corpus/v2/`.

## Addendum 2026-12-08 (CIB-153 follow-up): pnpm-workspace.yaml and the workspace membership check
This appends to the record; nothing above is rewritten.
- Section 6.5 judges workspace membership from the root `package.json` `workspaces` field, also when a `pnpm-workspace.yaml` exists. pnpm itself ignores `workspaces` in `package.json` and reads only `pnpm-workspace.yaml`, so the two can disagree.
- Accepted risk: a repository whose root `workspaces` field and `pnpm-workspace.yaml` differ would make `pnpm install` fail for a package pinned by `workspace:<exact version>` that is not a pnpm workspace member. The extended package must be in the snapshot (section 6.5), so a link is only accepted for a package that is present and covered by the root `workspaces` globs; the residual mismatch is not treated as a blocker for this decision.
- Possible future follow-up (not scheduled, no behaviour change now): parse `pnpm-workspace.yaml` strictly and require agreement with, or use it instead of, the root `workspaces` field for pnpm repositories.

## Addendum 2026-12-08 (CIB-58, founder decision): partial-bucket sampling and statistics under corpus v3
This appends to the record; nothing above is rewritten.
- **Decision.** The founder approved a dated accuracy-blind continuation of the partial frame (classify the 19 pinned queue repositories at ranks 240 to 299, then predefined batches of 20; PROTOCOL A14), outcome-blind served-site feasibility before labelling, separate reporting of precision, recall, coverage, abstention and exclusion, and no lowering of the served-site requirements (300 served labelled sites, 100 distinct served targets, 8 heldout repositories with served sites) to obtain a PASS.
- **Finding (arithmetic, no heldout read).** The v1 draw takes at most 60 sites per repository and kind group (at most 1,440 sites over 8 repositories) whether served or not. With the Tier A coverage of 8.6% to 85.9% measured in 6.4, the 300-site floor needs an average served share of at least 20.8%; and the floors are necessary, not sufficient: the single test at alpha 0.05 needs an effective n of 299 for a zero-error PASS and 1,182 for 80% power at one third of the permitted error rate, multiplied by the Kish factor over served-target clusters (1.6 at 3 sites per target, 2.2 at 5).
- **Protocol.** `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md` section 6 (PROTOCOL A15): label only served sites at the pinned scored engine revision, a served-site budget read from the ladder 2,750 / 5,500 / 11,000 by the 80%-power size (census when fewer are served), repository floor census, and a feasibility check on served flags and served targets only (no correctness; a reuse-log row precedes the run). The partial test stays a single test at alpha 0.05 reported separately from the complete-bucket family. Status: DRAFT_PENDING_VALIDATION; labelling stays disabled; Gate B stays NOT_VERIFIED.
- **Review status.** Labels are agent-adjudicated and HUMAN-UNVERIFIED; the statistical review is AI-assisted and is to be independently reviewed by other AI model families where available and authorised (NOT_RUN; a freeze condition); no human statistician has reviewed or approved it.
- **Structural finding of the merged continuation (PR #327, PROTOCOL A14; served flags only, no correctness).** With the current draw the expected served labelled sites are 158.4 against the floor of 300 and the expected number of heldout repositories with a served site is 5.85 against 8; even labelling every site only 7 repositories have a served site (`shadcn-ui/ui` has none), so no draw rule can meet the 8-repository floor on the current frame. The floors are not lowered; a founder / statistician decision on that floor is required and is not taken here (`docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md` section 6).
