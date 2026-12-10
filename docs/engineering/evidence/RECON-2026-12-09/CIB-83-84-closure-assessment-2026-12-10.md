# CIB-83 and CIB-84 closure assessment (2026-12-10)

Read-only assessment. Base `origin/mvp-1.1` at `bba4072d`. Jira CIB-83 and CIB-84 were read live on 2026-12-10 (descriptions, CIB-83 comment 32042, CIB-84 comments 31997 and 32041); nothing was transitioned or commented. Docs only: no install, build or test was run for this document. Sources: `RECON-2026-12-09/CIB-83.md`, `RECON-2026-12-09/CIB-84.md`, ADR-0015 and its two 2026-12-10 addenda, `docs/engineering/evidence/CIB-84/website-build-2026-12-08/README.md` (local, `6a7e3bad`), `docs/engineering/evidence/CIB-84/before-after-build-2026-12-10/README.md` (local, PR #470), PR #456 (isolation guard), PR #458 (website advisories). Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Rule applied: a criterion that demands a hosted build is not satisfied by a local one; a criterion that says "locally" accepts local evidence.

Founder decision 2026-12-10, item 4 (source: coordinator workspace record `CAMPAIGN_STATE.json`, key `founder_decisions_2026_12_10`, outside this repository): post-selection verification is accepted, the historical sequence is preserved, remaining applicable tests are to be completed, and the tickets close only when their revised and actual acceptance requirements are satisfied.

## CIB-83 (Jira: To Do)

| # | Written criterion | Status | Evidence | Remaining |
|---|---|---|---|---|
| A1 | Verify Docusaurus, Node, React compatibility (and repo Node/pnpm) BEFORE selecting versions; record evidence and date | PASS as accepted by the founder (post-selection verification). Literal "BEFORE": FAIL, preserved as history | Founder acceptance addendum in ADR-0015 (this PR); dated verification `website-build-2026-12-08/README.md` (Node v24.20.0, pnpm 12.25.1, Docusaurus 3.10.2, React 19.3.1, TypeScript 7.0.2, exit 0) | none for the criterion. Node 22.18, React 18 and a registry check stay NOT_VERIFIED and are not written criteria |
| A2 | Website deps never enter the extension bundle or dormant runtime; state how enforced | PASS | ADR-0015 section 3 states it; enforcement now executed: PR #456 guard in every `pnpm build`, PR #470 before and after byte-identical builds and a negative control | none |
| A3 | Alternatives considered and rejected | PASS | ADR-0015 section 11 | none |
| A4 | Dependency licence implications noted | PASS | ADR-0015 section 8; allowlist rationales; PR #458 advisory fix | none |
| Scope | ADR for Docusaurus at `apps/website`, strict TS, isolated deps, no second manager or repo | PASS | RECON S1 | none |

Recommendation: **DONE_OK**, conditional on this PR (the founder-acceptance addendum) being merged. No hosted venue is written in CIB-83's criteria. The ADR's own V-rows that remain open (V1 hosted, V5, V6, V7, V8) are verification of the website, tracked with CIB-84 and the website quality-gate tickets, not acceptance of this ADR ticket.

## CIB-84 (Jira: To Do)

| # | Written criterion | Status | Evidence | Remaining |
|---|---|---|---|---|
| A1 | `pnpm` workspace package only; no separate manager or repo | PASS | RECON A1 | none |
| A2 | Extension build output and dormant runtime bundle unchanged (bundle-isolation check passes, relates CIB-40) | PASS (local executed; guard also in hosted `pnpm build`) | PR #470: A vs B (PR #236) and C vs D (current head, website removed) byte-identical, guard 0 problems, negative control exit 1, grep of `react`, `@docusaurus`, `@mdx-js` returns 0 files; PR #456 and ADR-0020 guard hosted-green on merged heads (`checks` pass on #470 head `398871bd`) | none |
| A3 | Minimal placeholder pages build; no content migration | PASS local (2026-12-08, `6a7e3bad`: install, typecheck, build with `onBrokenLinks` throw, 38 HTML files, `check:output` 102 files). Hosted: NOT_RUN. Build at the current base: NOT_RUN | Jira comment 32041 names the hosted build as unmet acceptance | Hosted website build |
| Scope | Strict TypeScript; builds locally and in isolation | PASS local | RECON S2, S3 | none ("locally" accepts local evidence) |

Items the founder item names that are still open (none is a substitute-able local item): hosted website build and V1 hosted (NOT_RUN, no website workflow; adopting `docs/engineering/proposals/website-ci.workflow.yml` is an owner action because `.github/workflows/**` is protected); V5 (NOT_RUN); V6 sync negative controls (NOT_RUN, sync script never built); V7 (NOT_RUN over a manifest); V8 accessibility: manual rendered check of three pages only, no website axe run, tablet width NOT_RUN. Website advisories fixed by PR #458 (PASS, `pnpm audit` clean after).

Recommendation: **KEEP_OPEN**. Exact remaining item: a hosted website build (frozen install, typecheck, build, `check:output`) green on a head at or after `bba4072d`, which needs the owner to adopt the website workflow. The strict text of the three written bullets and the scope sentence is otherwise met locally; if the founder rules that "builds locally" alone governs and that the Jira reconciliation comment 32041 is not an acceptance requirement, the ticket would be DONE_OK on the local evidence. That ruling is the founder's, and this document does not assume it. V5 to V8 belong to the website quality-gate and content-pipeline tickets (section 9 items 3 and 4 of ADR-0015) and are not closure conditions of CIB-84 unless the founder says so.
