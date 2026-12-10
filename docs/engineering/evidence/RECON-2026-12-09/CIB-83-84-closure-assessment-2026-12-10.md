# CIB-83 and CIB-84 closure assessment (2026-12-10)

Read-only assessment. Base `origin/mvp-1.1` at `bba4072d`. Jira CIB-83 and CIB-84 were read live on 2026-12-10 (descriptions, CIB-83 comment 32042, CIB-84 comments 31997 and 32041); nothing was transitioned or commented. Docs only: no install, build or test was run for this document. Sources: `RECON-2026-12-09/CIB-83.md`, `RECON-2026-12-09/CIB-84.md`, ADR-0015 and its two 2026-12-10 addenda, `docs/engineering/evidence/CIB-84/website-build-2026-12-08/README.md` (local, `6a7e3bad`), `docs/engineering/evidence/CIB-84/before-after-build-2026-12-10/README.md` (local, PR #470), PR #456 (isolation guard), PR #458 (website advisories). Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Rule applied: a criterion that demands a hosted build is not satisfied by a local one; a criterion that says "locally" accepts local evidence. Written criteria (Jira description) are kept apart from reconciliation-comment requirements (CIB-83 comment 32042, CIB-84 comment 32041).

Founder decision 2026-12-10, item 4 (source: coordinator workspace record `CAMPAIGN_STATE.json`, key `founder_decisions_2026_12_10`, outside this repository): post-selection verification is accepted, the historical sequence is preserved, remaining applicable tests are to be completed, and the tickets close only when their revised and actual acceptance requirements are satisfied.

## CIB-83 (Jira: To Do)

| # | Written criterion | Status | Evidence | Remaining |
|---|---|---|---|---|
| A1 | Verify Docusaurus, Node, React compatibility (and repo Node/pnpm) BEFORE selecting versions; record evidence and date | PASS as accepted by the founder (post-selection verification). Literal "BEFORE": FAIL, preserved as history | Founder acceptance addendum in ADR-0015 (this PR); dated verification `website-build-2026-12-08/README.md` (Node v24.20.0, pnpm 12.25.1, Docusaurus 3.10.2, React 19.3.1, TypeScript 7.0.2, exit 0) | none for the criterion. Node 22.18, React 18 and a registry check stay NOT_VERIFIED and are not written criteria |
| A2 | Website deps never enter the extension bundle or dormant runtime; state how enforced | PASS | ADR-0015 section 3 states it; enforcement now executed: PR #456 guard in every `pnpm build`, PR #470 before and after byte-identical builds and a negative control | none |
| A3 | Alternatives considered and rejected | PASS | ADR-0015 section 11 | none |
| A4 | Dependency licence implications noted | PASS | ADR-0015 section 8; allowlist rationales; PR #458 advisory fix | none |
| Scope | ADR for Docusaurus at `apps/website`, strict TS, isolated deps, no second manager or repo | PASS | RECON S1 | none |

Recommendation: **DONE_OK**, conditional on this PR (the founder-acceptance addendum) being merged. All four written criteria are PASS; no hosted venue is written in CIB-83's criteria. Comment 32042 (a reconciliation comment, not a written criterion) lists V1, V3, V7, V8 as unverified: V1 and V3 are now PASS locally, V7 and V8 are NOT_RUN and PARTIAL as stated in the ADR addendum. The ADR's own V-rows that remain open (V1 hosted, V5, V6, V7, V8) are verification of the website, tracked with CIB-84 and the website quality-gate tickets, not acceptance of this ADR ticket.

## Website build at the current base (2026-12-10)

Clean detached worktree of `origin/mvp-1.1` at `a0e7f1ef86319bb582f201a38af120caddcec765`, local macOS, Node v24.20.0, pnpm 12.25.1 (heavy admission ADMIT before the run).

| Command | Exit |
|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts --offline` | 0 |
| `pnpm --filter @codebax/website typecheck` | 0 |
| `pnpm --filter @codebax/website build` | 0 (server and client compiled, static files generated, 38 HTML files) |
| `pnpm --filter @codebax/website check:output` | 0 (`check:output ok (102 files)`) |

Difference from the 2026-12-08 record: `git diff --stat 6a7e3bad a0e7f1ef -- apps/website` is 3 files (`adr/index.md` +3, `quick-start.md` 17 lines changed, `chrome-extensions-loaded.png` removed by commit `9841762d`). Status: PASS (local) at `a0e7f1ef`. This is not hosted evidence.

## CIB-84 (Jira: To Do)

### Written criteria (Jira description)

| # | Written criterion | Status | Evidence |
|---|---|---|---|
| A1 | `pnpm` workspace package only; no separate manager or repo | PASS | RECON A1 |
| A2 | Extension build output and dormant runtime bundle unchanged (bundle-isolation check passes, relates CIB-40) | PASS (local executed; guard also in hosted `pnpm build`) | PR #470 before and after builds byte-identical (A vs B, C vs D), guard 0 problems, negative control exit 1, grep for `react`, `@docusaurus`, `@mdx-js` 0 files; PR #456 guard, hosted `checks` pass on #470 head `398871bd` |
| A3 | Minimal placeholder pages build; no content migration | PASS (local): 2026-12-08 at `6a7e3bad` and 2026-12-10 at `a0e7f1ef` (table above) | The criterion names no hosted venue |
| Scope | Strict TypeScript; builds locally and in isolation | PASS (local) | RECON S2, S3; the table above |

Every written criterion is PASS on local evidence, and the founder rule accepts local evidence where a criterion says local. No written criterion requires a hosted build.

### Reconciliation-comment requirements (not written criteria)

Comment 32041 lists as unmet: a hosted build of the placeholder pages (NOT_RUN: no website workflow; adopting `docs/engineering/proposals/website-ci.workflow.yml` is an owner action, `.github/workflows/**` protected); ADR V1 (PASS local, hosted NOT_RUN), V3 (PASS, PR #470), V7 (NOT_RUN over a manifest; none exists), V8 (PARTIAL); and the website bundle-isolation result (now recorded, PR #470).

### Other ADR verification items, kept honest

V5 NOT_RUN (no website workflow). V6 NOT_RUN (sync script never built). V7 NOT_RUN as specified. V8 PARTIAL: manual check of three pages at `6a7e3bad`, the Quick Start page changed since, no website axe run, tablet width NOT_RUN. Website advisories fixed by PR #458 (PASS). These belong to the website quality-gate and content-pipeline work (ADR-0015 section 9 items 3 and 4).

Recommendation: **DONE_OK on the written criteria** (all PASS locally; the criteria that say "locally" accept local evidence). The hosted website build is a reconciliation-comment requirement and a founder-listed follow-up test, not a written criterion; it stays NOT_RUN and should be tracked on the website quality-gate ticket or by the owner adopting the workflow. If the founder treats comment 32041 as part of the acceptance, the ticket is KEEP_OPEN with exactly one item: a green hosted website build at or after `a0e7f1ef`. The coordinator or founder makes that call; local evidence is not recorded as hosted PASS anywhere here.
