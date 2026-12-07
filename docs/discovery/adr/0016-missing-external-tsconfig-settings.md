# ADR-0016: Resolving missing external tsconfig settings: experiment and decision (status: ACCEPTED-WITH-CONDITIONS; experiment reported 2026-12-07; nothing here is implemented)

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
On one repository (ky, 98 files, 54,921 occurrences; today's partial index V0 plus 30 variants, 31 in all): 39,222 occurrences have a definition in some variant; 39,176 (99.88%) are identical in all 31; 46 are answered only in some variants (all member accesses; V0 already abstains); 10 sites change target in 8 variants (member-access sites such as `.value` of a union). 933 external-versus-abstain label changes are lib dependent. Verified identifiers: all declaration targets and usage-site sets were identical in all 31 variants. Policy check against the 15 real bases as truth, serving only where V0 and every variant agree: 39,176 served, 0 wrong target, 0 missing (coverage 99.88%). 39,176 / 99.88% is the count where V0 and every variant agree and includes 2,896 member accesses that Tier B abstains; Tier A coverage is lower and not yet measured.
Other snapshots: TanStack query-core 35,119 occurrences, 75% identical, 0 different targets (extensionless relative imports are unresolved under node16/nodenext: 264 specifiers, 8,409 answers become abstentions); zustand 99.7% and ofetch 99.9% identical, 0 different targets. A synthetic project confirms that extensionless and directory specifiers abstain under node16, `moduleSuffixes` retargets, and `allowJs`, `baseUrl`, `paths` and `rootDirs` add resolutions, while `./b.js` and `./i.ts` resolve everywhere.

### 5.4 Mechanisms
- M1: low precision risk only if the version is proven and the whole chain is pinned. Recall is low to medium: by the lockfile-version rule 2 of the 8 external-base repositories are determinable, 4 abstain (no lockfile or only a version range), 2 unchecked (shadcn-ui moved out of the external group; it had been among the unchecked). Size 1.1 KB gz distilled or 5.8 KB gz full for the 94 files; no new permission. Medium effort.
- M2: rejected. It needs a new host permission (a founder decision), lockfile integrity covers the whole tarball, a repository can name any package, viewed packages would leak, and it adds little over M1.
- M3: no data source and no permission needed; 0 wrong of 39,176 against 15 real bases on ky; recall 99.9% (ky), 99.7% (zustand), 75% (query-core). About 2.2 s per ky run in node; browser timing is unmeasured. Medium effort.
- M4: already the current behaviour; today's partial answers are a subset of the real answers on every sample.

### 5.5 Proven
From the TypeScript documentation: `./x.js` maps to `x.ts` in all modes; `baseUrl` never affects relative specifiers; node16/nodenext need explicit extensions and no directory index; `moduleSuffixes` and `rootDirs` affect relative resolution; a package `extends` resolves through the package's `tsconfig` field or root `tsconfig.json`; `${configDir}` re-anchors paths.

### 5.6 Measured on a sample only, and unverified
All agreement numbers come from 1 repository by 31 variants, 3 repositories by 14, and 1 synthetic project. Gate B was NOT measured on a labelled corpus: zero errors in these samples is not a precision claim. Unverified: more repositories; why node20 versus node16 retargets the `.value` hit; lockfile determinability for several repositories and hoisted monorepos; `package.json` `imports`; browser time for k analyses.

## 6. Decision

Status: ACCEPTED-WITH-CONDITIONS (the founder rules of 2026-12-07 apply: only reliably established results are served; abstain when configuration uncertainty affects correctness). M2 is not adopted.

### 6.1 Serving policy (replaces the default of ADR-0007 A8 once the conditions below are met)
Every partial index keeps its partial marker; nothing is served as complete while any configuration is partial.
- **Tier A, may be served, labelled partial:** a hit identical across the variant ensemble (V0 plus bundler, node10 and node16 resolution, or the consistency-filtered subset) whose chain consists only of declarations, same-file bindings and relative imports with an explicit `.js`, `.ts`, `.mjs` or `.cjs` extension to a file present in the snapshot. With the base missing, `rootDirs`, `moduleSuffixes` and `allowJs` cannot be seen, so for a partial configuration they must be assumed to apply always. The ensemble above has no such variants, and the experiment's synthetic test showed that `moduleSuffixes` retargets `./b.js` to `b.ios.ts`, `rootDirs` re-roots, and `allowJs` prefers `b.js` over `b.ts`. Therefore a relative-import hop is Tier A only if (i) the ensemble also includes `moduleSuffixes`, `rootDirs` and `allowJs` variants and all agree, OR (ii) the target is the unique candidate file, with no sibling candidate in the snapshot (no `b.d.ts`, `b.js`, `b.<suffix>.ts`, `b.mjs` or `b.cjs` variant, and no other file reachable through a `rootDirs`-style re-rooting). Declarations and same-file bindings remain Tier A.
- **Tier B, abstain:** member accesses on typed values; extensionless and directory relative specifiers; in-repo bare specifiers, aliases, `baseUrl`, `paths`, `#imports` and self-name; anything where `rootDirs`, `moduleSuffixes` or `allowJs` could apply; anything that differs across the ensemble; every `external` label.
- A miss means "not found in the partial index", never "no definition" (reply `incomplete`).
- Usages stay `unknown` with no rows until a separate amendment proves rows; ADR-0012 sections 5a and 5.4 would need amending first.

### 6.2 Conditions before any release claim
1. The Gate B partial bucket (ADR-0005 item 6) is measured on a labelled corpus of repositories with package `extends`, with definition precision >= 99%, reference precision >= 99% and reference recall >= 95% on SERVED results; the labelled corpus must include the relative-import cases of the Tier A rule (`moduleSuffixes`, `rootDirs`, `allowJs`, sibling candidates).
2. The downgrade guard of ADR-0007 A9 is tested against the old logic before any build writes a partial record.
3. Browser timing of k analyses is measured within the index-time budgets.
4. No new permission is added.
Until all four hold, the ADR-0007 A8 default (serve no hits) stays in force.

### 6.3 Next add-ons, in order
1. Data-only workspace-package resolution (5 of the 13 package-extends repositories extend a workspace package inside the snapshot: resolvable exactly, no network).
2. Optional M1 allowlist (pinned name@exact-version through a lockfile-verified version; whole chain pinned; re-anchored paths) to upgrade a partial index to complete.

## 7. Evidence-integrity label

Experimental (sample measurements, not Gate B). NOT_VERIFIED: every implementation behaviour; conditions 6.2 not yet met.
