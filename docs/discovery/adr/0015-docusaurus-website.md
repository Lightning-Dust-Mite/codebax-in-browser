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
