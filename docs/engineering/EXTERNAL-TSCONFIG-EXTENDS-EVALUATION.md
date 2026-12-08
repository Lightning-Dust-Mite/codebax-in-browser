# External tsconfig `extends` (npm packages): evaluation (CIB-157)

Date 2026-12-09. Status: RESEARCH RECORD. A recommendation only: no product change, no implementation, no new permission is made or approved here. The only durable constraint cited here is ADR-0016 section 6.2 condition 4 ("No new permission is added") before any release claim; partial indexes stay marked and abstain (ADR-0016 section 6.1). No other founder statement on registry permission or npm fetching is cited, because no durable record was located for this evaluation.

Sources (all existing; nothing was re-run for this document, nothing from an analysed repository was executed):
- Partial-config experiment, 2026-12-07 (research record outside the repo, `founder-test/research/partial-config/REPORT.md`; raw data beside it). Cited below as REPORT sections.
- S2 plan, 2026-12-07 (`founder-test/research/S2-PLAN.md`), as realised in ADR-0016 section 6.4.
- `docs/engineering/TS-PROJECT-SHAPE-SUPPORT.md` section 4.3 and 4.4 (current behaviour).
- `docs/engineering/evidence/CIB-23/complete-bucket-config-data/README.md` (PR #311, the 9-repository check).
- `docs/discovery/adr/0016-missing-external-tsconfig-settings.md`, `docs/discovery/adr/0005-ground-truth-corpus-method.md`.

Status vocabulary: MEASURED (a number from the cited data), PROVEN (TypeScript documentation or a tested fact), NOT_VERIFIED (no data).

## 1. Problem and current behaviour
A tsconfig whose `extends` names an npm package (for example `@docusaurus/tsconfig`, `astro/tsconfigs/strict`, `@react-native/typescript-config`, `@sindresorhus/tsconfig`) cannot be resolved from a repository snapshot, which holds no `node_modules`. Today such a config is PARTIAL with reason `extends-not-relative:<spec>`; the base's options and its `include`/`exclude`/`files` are dropped, so even the root-file set can differ from `tsc` (TS-PROJECT-SHAPE-SUPPORT 4.3). The one case resolved today is a package that is a workspace package inside the same snapshot with proven link evidence (4.4).

## 2. How much it matters
- PR #311: 0 of 9 candidate complete-bucket repositories are complete; 8 of 9 are partial for a reason no repository data can remove (external bases; socket.io additionally has generated uncommitted configs that would stay partial even if the extends were resolved). MEASURED.
- 41 popular TypeScript repositories, 338 tsconfigs (lower bound, shallowest 12 per repository, popularity bias): package `extends` in 13/41 (32%); 5 of those are workspace packages inside the snapshot (already handled); 8/41 (20%) need an external base. MEASURED, sample only (REPORT section 1).
- Of those 8, a lockfile is at the repository root for 4 (cheerio, jest, redux-toolkit, typeorm). By the lockfile-version rule 2 are determinable (jest, typeorm), 2 unchecked, 4 abstain (no lockfile: fastify-cli, got, ky, type-fest). MEASURED (REPORT section 1; note: Yarn berry checksums are not npm integrity). Whether the 2 unchecked would pass is NOT_VERIFIED.

## 3. Options evaluated

| Id | Mechanism | New permission | Network at runtime |
|---|---|---|---|
| A | Status quo: partial + abstain (ADR-0016 M4, plus Tier A serving behind a dev-preview switch) | none | none |
| B | Shipped allowlist of `name@exact-version -> content hash` (ADR-0016 M1) | none | none |
| C | Pinned fetch of config files from a registry (ADR-0016 M2) | yes: registry host | yes |
| D | Differential resolution over plausible settings (ADR-0016 M3, implemented as the per-hop eligibility pass) | none | none |

### 3.1 Configuration-only fetching (C)
A package `extends` resolves to `package.json` `tsconfig`, else root `tsconfig.json` (PROVEN, TS docs). Only those JSON files would be needed, but registry distribution is by tarball: the integrity hash in a lockfile covers the whole tarball, not a single file, so verifying a single fetched file requires fetching the tarball (55/55 tarballs passed sha512 and shasum in the experiment, so the integrity check itself works; MEASURED). Fetching a standalone file from a CDN would carry no integrity guarantee. Any fetch of a tarball or a file is a network request to a host the extension does not currently have: today's only host permission is `https://codeload.github.com/*` (`apps/extension/wxt.config.ts:23`).

### 3.2 Lockfile provenance and repositories with no lockfile
Version determination needs the exact version from a lockfile in the snapshot. Without one (4 of 8 external-base repositories, MEASURED), only a semver range from `package.json` is known, and a range does not identify a base: `module`/`moduleResolution` changed between versions of one package (for example `@sindresorhus/tsconfig` 0.9.0 commonjs/node, 3.0.1 to 7.0.0 node16, 8.0.0 node20 which is invalid in TypeScript 5.9.3, 9.0.0 uses `${configDir}`; MEASURED across 11 packages / 55 versions / 94 files). Resolving by "latest satisfying range" would guess and so violates the abstain-on-uncertainty rule. Recommendation: no lockfile means abstain, under every mechanism (B and C alike).

### 3.3 Transitive configuration dependencies
8 of 94 base files themselves extend another file (MEASURED), so a base is a chain, and relative paths inside a base re-anchor to the base's directory (PROVEN). Any mechanism must pin and verify the whole chain, and a base that extends a further package needs its own pin. The workspace implementation already refuses a base that extends an external package (TS-PROJECT-SHAPE-SUPPORT 4.4). `${configDir}` handling must match TypeScript.

### 3.4 Privacy
A pinned fetch (C) reveals to the registry host and its network path which packages (and versions) a viewed repository's config names, at the time the user views it. A repository can name any package, so the fetch set is attacker-influenced as well as privacy-revealing. This is a new data flow compared with today, where the fetch is to `codeload.github.com` for the repository being viewed. The data-retention and disclosure text would need review (DATA-RETENTION.md; NOT_VERIFIED what wording is required). Mechanisms A, B and D have no such flow.

### 3.5 Host permission and CORS (C)
New host access to a registry host is a founder decision (ADR-0016 section 6.2 condition 4: no new permission; REPORT M2). Whether the registry or a CDN serves CORS headers usable from the extension origin was never measured: NOT_VERIFIED. Adding a host permission also changes the store review and the permission warning shown to users: NOT_VERIFIED (no store-policy check was made here).

### 3.6 Latency, caching and resource cost
- B: no runtime cost beyond a lookup. Shipped data measured at 1.1 KB gz (distilled options) or 5.8 KB gz (all 94 files); 100 entries about 1.2 KB / 6 KB gz; it lives outside the lazy chunk (REPORT section 4). Maintenance cost is real: the list must be refreshed as new base versions appear, and a miss abstains.
- C: network round trips per distinct base per build, a cache keyed by name@version@integrity, and failure modes (offline, registry down, rate limits): all NOT_VERIFIED (no browser measurement exists).
- D: about 2.2 s per `ky` run in node (browser time NOT_VERIFIED); the shipped design (per-hop eligibility pass) is expected to cost under 5% of a ky build. This is a design estimate from the S2 plan (a research record outside this repository), not measured in a browser; ADR-0016 condition 3 is still open.

### 3.7 Safety
Data-only is achievable in all options: a base is parsed as JSON by the TypeScript config reader and never executed. Tarballs must be read with the safe-archive rules already used for `codeload` (regular members only, no links, `..` refused, size caps). Package lifecycle scripts are never run in any option. No option needs `node_modules` or package installation.

## 4. What the data says about accuracy without the base
(REPORT section 3; MEASURED on a small sample.) On `ky@3541888`, 39,222 occurrences have a definition in some of 31 variants (V0 plus 30 synthetic base variants); 99.88% are identical across all 31; against 15 real bases as truth, the "all variants agree" policy served 39,176 with 0 wrong targets. Other samples: zustand 99.7%, ofetch 99.9%, TanStack query-core 75% (extensionless imports abstain under node16). So the missing base mostly matters for relative-import chains, in-repo bare specifiers and type-dependent member hits. Tier A abstains on member accesses, extensionless and directory specifiers, in-repo bare specifiers and anything that differs across the variants; it serves only explicit-extension relative imports (`.js`, `.ts`, `.mjs`, `.cjs`) to a file in the snapshot, same-file bindings and declarations (ADR-0016 section 6.1). This is not a precision claim: Gate B has not been measured on a labelled corpus (NOT_VERIFIED).

Implication: for definition lookup the base is not the main loss; the larger effect of an external `extends` today is the partial marker (and the repository's bucket assignment under ADR-0005), plus root-file set differences when the base supplies `include`/`files`.

## 5. Recommendation
Recommend only; product decisions stay with the founder.
1. Do not build C (pinned fetch) for MVP 1.0 or as a default. It requires a new host permission, leaks viewed package names, has unmeasured CORS and latency, and only 4 of 8 sampled external-base repositories have a usable lockfile, so it would abstain on half of them anyway.
2. If the founder wants external-base completeness later, build B (shipped allowlist) as an optional upgrade from partial to complete, with all of: exact version from a lockfile with integrity in the snapshot; match to a shipped name@version content hash; whole chain pinned; unknown package, unknown version or no lockfile means stay partial. No new permission. Expected recall is low to medium (version provable for 2 of 8 sampled external-base repositories, MEASURED; 2 more unchecked). Effort: medium (REPORT).
3. Keep A and D as the default. Defer B until a measured need exists: the Gate B partial bucket (ADR-0016 condition 1, ADR-0005 item 6) should first show what partial serving costs in precision and coverage; if coverage lost to external bases is small, B is not worth its maintenance.
4. Cheap, in-scope precursor candidates (each its own ticket, not done here): extend the corpus lockfile probe to the 2 unchecked repositories (cheerio, redux-toolkit) and to a larger frame to turn the recall estimate from sample to measurement; accept `workspace:<exact version>` ranges (the tech-interview-handbook case in PR #311, an indexer change needing an ADR-0016 review, already named there).

## 6. Exact permission and security delta
| Option | Manifest delta | Other delta |
|---|---|---|
| A, D | none | none (D adds per-hop resolution compute inside the existing indexer) |
| B | none | a shipped data file (about 1 to 6 KB gz for 100 entries) and an update process for it; a pin mismatch must abstain; the chain-pinning rule must be tested |
| C | `host_permissions` gains the registry host (and any CDN host) in addition to `https://codeload.github.com/*` | store permission-warning change (NOT_VERIFIED); privacy disclosure change; network failure, caching and rate-limit handling; tarball safe-read code; CSP `connect-src` change if the fetch is made from an extension page (NOT_VERIFIED how the current CSP is set; `EXTENSION_PAGES_CSP` in `apps/extension/wxt.config.ts`) |

## 7. Relationship to ADRs and process
- ADR-0016: this evaluation extends its M1 (allowlist) and M2 (pinned fetch) sections; it changes no decision. M2 stays not adopted (section 6). Condition 4 (no new permission) stays in force. The ordering of next add-ons in section 6.3 (workspace-package resolution first, then optional M1) is consistent with the recommendation.
- ADR-0005: each external-base repository stays outside the complete bucket for as long as its config is partial; any bucket reassignment is a corpus-version change under ADR-0005 and needs the owner (PR #311 listed the 9 repositories and the options). Resolving external bases through B could change which repositories are eligible for the complete bucket, which would be a corpus-version decision, not made here.
- Any resulting implementation needs its own ADR and, for any new host permission (option C), explicit founder approval. This record is neither.

## 8. Open items
- NOT_VERIFIED: browser timing of D; registry CORS; store-review effect of a new host permission; lockfile determinability for cheerio, redux-toolkit, shadcn-ui and hoisted monorepos; recall on a larger frame; package.json `imports` and `exports` subpath handling of a package `extends`.
- The experiment sample is 41 repositories (popularity-biased, lower-bound config counts); percentages are descriptive, not population estimates.
