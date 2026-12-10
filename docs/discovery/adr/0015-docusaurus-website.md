# ADR-0015: Docusaurus website in the pnpm monorepo (CIB-83; status: ACCEPTED as a decision; nothing here is implemented; every behaviour below is NOT_VERIFIED unless a row says otherwise)

Status: ACCEPTED (decision only; no code, workflow or dependency change is made by this ADR)
Date: 2026-12-05
Scope: the adoption of Docusaurus for a public project website and documentation site, how the website is isolated from the extension, how repository documents reach it, and how it is built, validated and gated in CI.

> **This ADR changes no code.** It adds no `apps/website`, no dependency, no workflow and no lockfile entry. Those arrive in later PRs (section 9). Protected paths (`apps/extension/src/gates/**`, `tools/quality-gates/**`) are not touched by this ADR or by the planned PRs, except where section 8 lists a separately reviewed, founder-gated licence snapshot refresh.

## 1. Decision

Founder decision 2026-12-05: adopt Docusaurus for the website. The durable record of this decision is this ADR and the CIB-83 ticket; the founder message itself is not stored in the repository.

| # | Decision |
|---|---|
| D1 | Framework: Docusaurus, TypeScript configuration, React and MDX. |
| D2 | Location: `apps/website`, a new workspace package in the existing pnpm monorepo (`pnpm-workspace.yaml` already globs `apps/*`). |
| D3 | Output: static files only. No server runtime, no serverless functions, no database. |
| D4 | Quality: accessible (keyboard operable, semantic headings, sufficient contrast) with light and dark themes. |
| D5 | Isolation: website dependencies are isolated from the extension bundle and are dormant at runtime. The extension never imports from the website and the website never imports from the extension source. |
| D6 | Cost: free infrastructure only. No purchases (no domain, hosting plan, search service or analytics service). |
| D7 | Docs integration: a sync script with an explicit publish allowlist (section 4). Operational documents, raw evidence and local paths are never published, and neither are secrets. |
| D8 | Independent website build and validation commands (section 6). |
| D9 | Path-filtered website CI that does not weaken extension CI (section 7). |
| D10 | The website and the blog are never on the MVP critical path (section 5). |

## 2. Context

Source: `WEBSITE-AUDIT-2026-12-05.md`, a campaign-local working document that is not in the repository tree and is not published; a read-only audit of `origin/main` at `19b9de3` (2026-12-05). No install or build was run and no Jira text was read, so the facts quoted below are predictions pending verification (V1 and the other items in section 10), not measurements.

Facts relied on (from the audit, not re-measured here):

- The repository has one app, `apps/extension`. `docs/` holds 71 files (ADRs 0001 to 0014 with addenda, mobile discovery, Python engine notes, engineering notes). There are no user docs, CONTRIBUTING, CHANGELOG, roadmap or SECURITY file, no Markdown linter and no link checker. The README is thin.
- Markdown is canonical, existing documents carry no YAML front matter, and ADR ids and links are stable (`docs/discovery/DOC-CONVENTIONS.md`, "Links and ids"). No mass migration.
- 34 Markdown files contain patterns that MDX treats as syntax (an angle-bracket tag, a bare opening brace). Rendering them as MDX unchanged would fail or mis-render.
- Docusaurus 3.10.2 requires Node 20 or newer and React 18 or 19. The repository requires Node 22.18 or newer, CI uses Node 24 and pnpm 12.25.1. The extension has no React dependency.
- The licence gate (`tools/quality-gates/licences.mjs`) checks the whole lockfile against a snapshot and an allowlist (MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause; MPL-2.0 only for the exact build-time-only `lightningcss@1.33.0`). Docusaurus adds on the order of 1500 packages.
- `ci.yml` has no path filters, and root `pnpm -r` scripts would run website scripts inside the extension job. `chrome-e2e` triggers on `pnpm-lock.yaml` changes. The tracked-file scan for home paths and credential-like strings covers every tracked file.

## 3. Isolation of the website from the extension

- All website packages are `devDependencies` of `apps/website` only. Nothing is added to `apps/extension/package.json`, and the root `package.json` gains no website dependency.
- pnpm's strict `node_modules` layout keeps `react`, `@docusaurus/*` and `@mdx-js/*` out of the extension's resolution scope. This is expected, not yet verified (V3).
- A later PR adds an assertion over the built extension output that no `react`, `@docusaurus` or `@mdx-js` code is present (NOT_RUN until that check exists).
- The extension's pinned `typescript` 5.9.3 runtime dependency and its build are not changed.
- Root scripts that use `pnpm -r` must be replaced or scoped with `--filter` so a website script cannot run in the extension job (section 7).
- Dormant runtime: the website has no code path inside the shipped extension. No remote scripts, no telemetry, no analytics, and Docusaurus telemetry is disabled in configuration, consistent with `DOC-CONVENTIONS.md` ("No remote scripts, no telemetry").

## 4. Docs integration: sync script with allowlist

Decision: a script copies selected repository documents into the website content tree at build time. Selection is by an explicit publish allowlist manifest, **not** by directory. A file is published only if the manifest names it.

Rules:

1. Canonical documents stay where they are (`docs/**`). The website copy is generated and not committed (the generated directory is git-ignored), so there is one source of truth.
2. Default is deny: a new file under `docs/` is not published until a reviewed PR adds it to the manifest.
3. Never published, enforced by a denylist check that fails the sync even if a manifest entry names them: operational documents (founder decision records, handoff notes), raw evidence (measurement JSON, CI run ids and logs), Jira comment text files, anything containing a local absolute path, and anything matching the credential patterns of the existing tracked-file scan.
4. ADR-0014 is PROPOSED and operational. It is excluded until it is accepted and a reviewer puts it on the manifest. `threat-model-draft.md` is excluded until a security review approves publishing it.
5. Existing ADR ids, file names and links are unchanged. Published ADR URLs on the site are derived from the stable id and never renumbered.
6. MDX safety: synced files are treated as plain Markdown (Docusaurus `markdown.format` set to `detect`, with synced files named `.md`) or are escaped by the script. Because 34 files have MDX-hazard patterns, a synced file that fails to parse fails the build; it is fixed at the manifest step, not by editing canonical documents in bulk.
7. A redaction pass is a check, not a fixer: it fails on a match and prints the file and rule, never the matched secret value.

Status: design only. The script, manifest and checks do not exist (NOT_RUN).

## 5. Critical-path rule

The website and blog are not on the MVP critical path. No extension feature, gate, release criterion or ticket may depend on the website. A website failure, delay or open question never blocks an extension PR, a release readiness decision or a gate result. Website PRs do not preempt critical-path work.

## 6. Independent website commands

The website has its own commands in `apps/website/package.json`, run with `pnpm --filter <website-package> <script>` and not through root `pnpm -r`:

| Script | Purpose |
|---|---|
| `sync` | Run the allowlist sync (section 4). |
| `typecheck` | TypeScript check for the website configuration and components. |
| `build` | Static build with `onBrokenLinks` set to `throw`. |
| `check:content` | Allowlist, denylist and redaction checks. |
| `check:output` | Assertions on build output (no remote script tags, no telemetry). |

Exact script names and the website package name are decided in the scaffold PR. This table is the contract, not an implementation.

## 7. CI

- A separate workflow file for the website, path-filtered to `apps/website/**`, the sync manifest, the published `docs/**` sources and the website workflow itself. It is a new file added by a later PR; `ci.yml` and the other existing workflows are not edited for this purpose.
- The existing extension CI keeps running unchanged on every PR, so it is not weakened. Extension jobs must not run website scripts; the `--filter` scoping of section 3 ensures that.
- A path-filtered job made a required check would leave unrelated PRs waiting for a check that never reports. The website check therefore starts as **not required**; making it required needs an always-reporting aggregator job or a separate decision. This is a design point, not verified branch-protection behaviour (V5).
- `chrome-e2e` triggers on `pnpm-lock.yaml` changes, so the dependency PR will trigger it. That cost is accepted once.
- The tracked-file home-path and credential scan keeps covering website sources.
- Deployment is out of scope. Hosting is deferred; any later choice must be free and is a separate decision (D6).

## 8. Dependency and licence policy

- Website dependencies are `devDependencies`, pinned through the lockfile.
- The licence gate stays global and is not weakened (founder default). The whole-lockfile check will see the Docusaurus tree. A snapshot refresh needs network and is a manual, separately reviewed step, and the allowlist needs review for any licence outside the current set.
- No new licence exception is added by this ADR. Extending the MPL-2.0 exception (for example `@docusaurus/faster` pulls `lightningcss` with a `^1.27` range, which may not match the allowed exact `1.33.0`) or any other non-permissive exception requires founder sign-off and is recorded separately.
- A new dependency needs founder sign-off for any licence outside the current allowlist (section 8) and must keep website packages in `devDependencies`. Prefer not adding `@docusaurus/faster` until the licence result is known.

## 9. Sequence of later PRs

Each is a separate PR with its own ticket reference. None is made by this ADR.

1. This ADR (docs only).
2. `apps/website` scaffold: strict TypeScript, `onBrokenLinks` throw, telemetry off, no remote scripts, devDependencies only, Biome ignores for `.docusaurus` and `build`, licence snapshot refresh (founder-gated, section 8).
3. Content pipeline: sync script, allowlist manifest, denylist and redaction checks.
4. Quality gates: website workflow, extension-output isolation assertion, link and accessibility checks.
5. Reviewed content batches.

## 10. NOT_VERIFIED items and their verification steps

| ID | Claim | Status | Verification step |
|---|---|---|---|
| V1 | Docusaurus 3.10.2 works with the root `typescript` 7.0.2 (type checking and loading `docusaurus.config.ts`). | NOT_VERIFIED | On a throwaway branch, add the website package, run the website `typecheck` and `build` in hosted CI. If it fails, scope a compatible TypeScript version to `apps/website` only (a founder TypeScript-policy question; the extension's pins are not changed). |
| V2 | The licence gate passes over the whole lockfile after Docusaurus is added. | NOT_VERIFIED | On the same throwaway branch, run the existing licence gate in hosted CI. Review every new licence outside the current allowlist. Refresh the snapshot only in the reviewed scaffold PR. |
| V3 | pnpm strict layout keeps website packages out of the extension bundle. | NOT_VERIFIED | Build the extension with the website installed and inspect the output for `react`, `@docusaurus` and `@mdx-js`. |
| V4 | The extension-output assertion of section 3 exists and passes. | NOT_RUN | Implemented in the quality-gates PR (section 9, item 4). |
| V5 | A path-filtered, non-required website check does not block unrelated PRs and does not alter extension CI results. | NOT_VERIFIED | Open a website-only PR and an extension-only PR and compare which checks report. |
| V6 | The sync script publishes no file outside the allowlist and no operational, evidence or local-path content. | NOT_RUN | Negative-control tests in the content pipeline PR (a denylisted file named in the manifest must fail the sync). |
| V7 | All allowlisted documents render under MDX or `detect` format without errors. | NOT_RUN | The website `build` over the manifest, in hosted CI. |
| V8 | Accessibility and light and dark theme behaviour. | NOT_RUN | Rendered checks at desktop, tablet and mobile widths per the Visual QA section of `DOC-CONVENTIONS.md`, where resource-safe. |

No local heavy command (install, build, test run) was executed for this ADR. Hosted CI is the verification venue.

## 11. Alternatives considered

| Option | Why not chosen |
|---|---|
| Keep Markdown on GitHub only | No navigation, search or public presentation; the audit found no user docs or roadmap. Remains the fallback while the website is off the critical path. |
| A different static site generator | The founder chose Docusaurus. React and MDX support and docs navigation were the stated fit. Not re-evaluated here. |
| Publish `docs/` by directory | Would expose operational documents, raw evidence and local paths. Rejected in favour of the allowlist (section 4). |
| Website in a separate repository | Loses the single-source docs link and adds a second CI and licence surface. The monorepo already globs `apps/*`. |

## 12. Open questions for the founder (non-blocking; defaults apply)

| Question | Default |
|---|---|
| Hosting target | Defer deployment; no purchases. |
| Which documents are approved to publish | Only the allowlist; ADR-0014 excluded until accepted. |
| Blog authorship and disclosure | Not decided; the blog is deferred. |
| TypeScript policy for `apps/website` | May differ from the root if V1 fails. |
| Non-permissive licences from the Docusaurus tree | Restrict to `devDependencies`; extend exceptions only with sign-off. |
| Analytics, search, versioning, i18n | None, local search, none, English. |
| Embedding the Level 3 mobile prototype | Later review. |

## Addendum 2026-12-10: version verification record (CIB-83 reconcile)

Status of this addendum: a record only. It does not change the ADR status, the decision, or any text above. The text above (including section 2, "predictions pending verification", and V1 at section 10) is left as written on 2026-12-05.

Why: the batch-3 reconcile audit (`docs/engineering/evidence/RECON-2026-12-09/CIB-83.md`) kept CIB-83 open because the criterion "verify current Docusaurus, Node and React compatibility (and the repo's Node/pnpm versions) BEFORE selecting versions; record evidence and date" is supported only by section 2, which says the facts are predictions. This addendum records what was later verified, by what, and when. Nothing here was re-run for this addendum: no install, build or test was executed; every measurement below is cited from the 2026-12-08 record or read from git objects at the cited commit.

### Timing (stated plainly)

Verification happened after selection. The versions were selected in this ADR on 2026-12-05 (commits `0038538c`, `71c82a1e`; PR #228 merged as `30c86b93`, 2026-12-05T14:36+08:00). The scaffold that first installed Docusaurus is `5de4e0f4` (2026-12-05T20:05+08:00, CIB-84), and the build record is dated 2026-12-08. The criterion's word "BEFORE" is therefore NOT met literally. Git history shows nothing earlier, and this addendum does not retrofit it.

### Evidence used

- Build record: `docs/engineering/evidence/CIB-84/website-build-2026-12-08/README.md`. Tested commit `6a7e3bad32fa3c65b9533f351624d9c1cf0a8139` (merge of PR #321, 2026-12-08T10:21+08:00; an ancestor of `mvp-1.1`). Local run, macOS 15.7.9 x86_64, Node v24.20.0, pnpm 12.25.1. Not a hosted CI run.
- Commands and outcomes as recorded there (each exit 0): `pnpm install --frozen-lockfile --ignore-scripts --offline` (1268 packages); `pnpm --filter @codebax/website typecheck`; `pnpm --filter @codebax/website build` (38 HTML files); `pnpm --filter @codebax/website check:output` ("check:output ok (102 files)").
- Versions at `6a7e3bad`, read with `git show` (this addendum's own check): root `package.json` `packageManager` `pnpm@12.25.1`, `engines.node` `>=22.18`, root devDependency `typescript` 7.0.2; `apps/website/package.json` devDependencies `@docusaurus/core` 3.10.2 (preset-classic, types, tsconfig, module-type-aliases also 3.10.2), `react` and `react-dom` 19.3.1, `@mdx-js/react` 3.1.1, `@types/react` 19.3.3, `typescript` 7.0.2; `pnpm-lock.yaml` resolves `@docusaurus/core@3.10.2` (lockfile `engines: node >=20.0`), `react@19.3.1`, `react-dom@19.3.1`, `typescript@7.0.2`; `ci.yml` `node-version: "24"`. The extension still carries `typescript` 5.9.3 as its own dependency.

### Per-item result

"Selected" means named by this ADR. Items marked "scaffold" were chosen later, in the CIB-84 scaffold, not by this ADR.

| Item | Selected or claimed | Observed at `6a7e3bad` | Status |
|---|---|---|---|
| Docusaurus 3.10.2 | ADR section 2 | `apps/website/package.json` and lockfile 3.10.2; typecheck, build and `check:output` exit 0 | PASS (local, post-selection) |
| Docusaurus 3.10.2 with root `typescript` 7.0.2 (V1) | ADR V1 | website `typecheck` exit 0 and `build` exit 0 (build loads `docusaurus.config.ts`), `typescript@7.0.2` in lockfile | PASS (local, post-selection). V1's stated venue was hosted CI; no hosted CI job builds the website (build record, "Proposal (CI)"), so hosted verification is NOT_VERIFIED |
| pnpm 12.25.1 | ADR section 2 | `packageManager` pnpm@12.25.1; record shows pnpm 12.25.1; frozen install exit 0 | PASS (local, post-selection) |
| Node, CI version 24 | ADR section 2 | record ran Node v24.20.0; `ci.yml` pins 24 | PASS for Node 24 (local only; the CI workflow itself did not run the website build) |
| Node 22.18 (repo minimum) | ADR section 2 | no run on Node 22.x | NOT_VERIFIED |
| Docusaurus Node floor "20 or newer" | ADR section 2 | lockfile metadata `engines node >=20.0` agrees; no run on Node 20 | NOT_VERIFIED by execution (metadata only) |
| React "18 or 19" | ADR section 2 | only React 19.3.1 was built; React 18 was never run | PASS for 19.3.1 (scaffold choice, post-selection); React 18 NOT_VERIFIED |
| `@mdx-js/react` 3.1.1, `@types/react` 19.3.3 | scaffold, not this ADR | present and built successfully | PASS as part of the scaffold build; not an ADR selection |
| Docusaurus 3.10.2 was the current release when selected | implied by "current" in the criterion | not checked against a registry at selection time, and not re-checked here | NOT_VERIFIED |

The extension-isolation checks (V3, V4) and V2, V5, V6, V7, V8 are outside this addendum and keep the statuses recorded in section 10 unless another record says otherwise.

### Correction

Jira comment 32042 on CIB-83 names PR #236 as the ADR's pull request. That is a mix-up: the ADR is PR #228 (merge `30c86b93`, base `main`); PR #236 is the CIB-84 scaffold. Jira was not edited.

### Owner decision (not made here)

OWNER DECISION REQUIRED on criterion A1 (BEFORE selecting versions). Options:

1. Accept the post-selection verification above as sufficient (local build on Node 24.20.0, pnpm 12.25.1, Docusaurus 3.10.2, React 19.3.1, TypeScript 7.0.2, 2026-12-08), with the NOT_VERIFIED rows (Node 22.18, React 18, hosted CI, "current release" check) accepted as out of scope or deferred; or
2. Require re-verification before accepting, for example a hosted CI website build (needs an owner adoption of `docs/engineering/proposals/website-ci.workflow.yml`, since `.github/workflows/**` is protected), a run on Node 22.18, and a dated registry check that 3.10.2 is the intended release.

No acceptance has been recorded. Until the owner chooses, A1 stays literally unmet, and CIB-83 remains open.

## Addendum 2026-12-10: founder acceptance of post-selection verification (CIB-83)

Status of this addendum: a record only. It does not change the ADR status, the decision, or any text above. It answers the "Owner decision (not made here)" section of the version verification addendum and leaves that addendum, section 2 and V1 as written.

### Historical fact (unchanged)

The compatibility verification of the Docusaurus architecture happened after the versions were selected. Selection: 2026-12-05 (PR #228). Build record: 2026-12-08 at `6a7e3bad`, a local run. This is not edited or retrofitted.

### Decision

Source: founder consolidated decision of 2026-12-10, item 4. There is no durable founder record file in this repository. The coordinator's workspace record `CAMPAIGN_STATE.json`, key `founder_decisions_2026_12_10`, holds it and is outside the repository. The substance, as given to the agents:

- Accept valid post-selection compatibility verification for the Docusaurus architecture.
- Preserve the historical fact that verification occurred after selection.
- Complete any remaining applicable compatibility, hosted-build, isolation, accessibility and content-pipeline tests.
- Do not require another founder decision solely because the historical verification sequence differed from the original plan.
- Close CIB-83 and CIB-84 only when their revised and actual acceptance requirements are satisfied.

This resolves option 1 of the earlier owner-decision section for criterion A1 of CIB-83 only. It does not waive any NOT_RUN or NOT_VERIFIED row below, and no local evidence is substituted for a check whose venue is hosted.

### Remaining verification items (section 10, V1 to V8; the list has no V9)

Evidence is local macOS unless stated. "Hosted" means a GitHub Actions run. Statuses were read from the cited records at `origin/mvp-1.1` `bba4072d`; nothing was re-run for this addendum.

| ID | Status | Evidence | Remaining |
|---|---|---|---|
| V1 Docusaurus 3.10.2 with `typescript` 7.0.2 | PASS local post-selection (two runs); hosted NOT_RUN | `docs/engineering/evidence/CIB-84/website-build-2026-12-08/README.md`: typecheck, build and `check:output` exit 0 at `6a7e3bad`. Re-run 2026-12-10 at `origin/mvp-1.1` `a0e7f1ef` (Node v24.20.0, pnpm 12.25.1, clean detached worktree): `pnpm install --frozen-lockfile --ignore-scripts --offline` exit 0, website `typecheck` exit 0, `build` exit 0 (38 HTML files), `check:output` exit 0 (`ok (102 files)`). `git diff --stat 6a7e3bad a0e7f1ef -- apps/website` shows 3 files: `site-content/docs/adr/index.md` (+3), `site-content/docs/quick-start.md` (17 lines changed), and `static/img/quick-start/chrome-extensions-loaded.png` removed (commit `9841762d`). No website workflow exists (`docs/engineering/proposals/website-ci.workflow.yml` is a proposal; `.github/workflows/**` is protected) | Hosted website build after the owner adopts the workflow; no written CIB-83 or CIB-84 criterion requires it |
| V2 licence gate over the whole lockfile | PASS (hosted gate on merged heads; not re-run here) | `node --test tools/quality-gates/*.test.mjs` runs in `ci.yml`; hosted `checks` passed on PR #470 head `398871bd`; allowlist rationales cite the CIB-84 licence review | Run id of the gate over the Docusaurus tree is not cited: NOT_VERIFIED |
| V3 website packages stay out of the extension bundle | PASS local, executed | `docs/engineering/evidence/CIB-84/before-after-build-2026-12-10/README.md` (PR #470): extension output byte-identical before and after the website (A vs B, C vs D), grep for `react`, `@docusaurus`, `@mdx-js` returns 0 files; PR #456 guard runs inside `pnpm build` (hosted `checks` green) | none for V3 |
| V4 extension-output assertion exists and passes | PASS | PR #456 (`apps/extension/scripts/bundleIsolation.ts`, run by `check-built.ts`); negative control fails as required (`negative-control-output.txt`) | none |
| V5 path-filtered website check does not alter extension CI | NOT_RUN | No website workflow. Root scripts filter `@codebax/website` out of `typecheck`, `test` and `build` | Needs the workflow, then a website-only and an extension-only PR |
| V6 sync publishes nothing outside the allowlist | NOT_RUN | The sync script and manifest were never built (`apps/website/scripts` holds only `check-output.mjs`) | Content pipeline PR with negative-control tests |
| V7 allowlisted documents render | NOT_RUN as specified; PASS local for the current site content | 38 HTML files built locally at `6a7e3bad` (not the manifest; there is none); hosted NOT_RUN | Hosted build over the manifest |
| V8 accessibility, light and dark | PARTIAL | Manual rendered check at `6a7e3bad` of home, Quick Start and ADR index, light and dark, desktop (1280) and mobile (390), 12 JPEGs (build record). The Quick Start page has since changed (17 lines, one image removed), so its rendering is not re-checked at `a0e7f1ef`: NOT_VERIFIED there. No axe-core run on the website (PR #369 covers the extension panel only); tablet width NOT_RUN; other pages not viewed | Automated accessibility check, tablet width and a re-view of the changed page |

Other facts recorded elsewhere: website advisories were fixed by PR #458 (`pnpm audit` before 14, after none); Node 22.18, React 18 and a dated registry check remain NOT_VERIFIED as listed in the version verification addendum and are not criteria of CIB-83.

The closure assessment for CIB-83 and CIB-84 is `docs/engineering/evidence/RECON-2026-12-09/CIB-83-84-closure-assessment-2026-12-10.md`.
