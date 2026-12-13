# Website content audit records: classification, exposure review, link index (CIB-85)

Status: **Proposed** (docs only; AI-authored, HUMAN-UNVERIFIED). Date: 2026-12-13. Base: `origin/mvp-1.1` `ad0be60e423b7696a0dec2f6b500d5cec7003c70`. Jira: CIB-85 (parent CIB-81). This record closes the gaps the 2026-12-11 audit left (A2: no per-document table; A3: no exposure-review record; A4: no link-index record). It extends `WEBSITE-CONTENT-AUDIT-CIB-85-2026-12-12.md` (the group-level audit) and does not replace it. It edits no exposing document, changes no website link, publishes nothing, and approves no document for publication (ADR-0015 section 4: default deny).

## 1. How these tables were produced (reproducible)

All three tables below are the verbatim output of `tools/website-audit/website-audit.mjs` run in a clean checkout at the base revision above:

```
node tools/website-audit/website-audit.mjs classification   # section 2
node tools/website-audit/website-audit.mjs exposure         # section 3
node tools/website-audit/website-audit.mjs links            # section 4
node --test tools/website-audit/website-audit.test.mjs      # unit tests of the helpers
```

Re-running after this record is merged adds one classification row and four exposure rows for this file itself, plus the same for the 2026-12-12 audit document that is already counted: both quote the patterns they describe, and they are internal-only. Apart from those, output matches the tables below at the base revision. The script is read-only (`git ls-files`, file reads, `git cat-file -e`); it writes nothing and runs no repository code. Rules it applies, all in the script source:

- **Scope.** Every tracked file under `docs/` except `docs/engineering/evidence/**` gets one row (146 files; section 2). Evidence is summarised one row per ticket directory. Website pages are the tracked `.md`/`.mdx` files under `apps/website/site-content`.
- **Linked from website** means a page under `apps/website/site-content` contains a `github.com/Lightning-Dust-Mite/codebax-in-browser/(blob|tree)/<branch>/<path>` URL naming that path. Links in `apps/website/src` and `docusaurus.config.ts` were searched with `grep` and contain no such repository-file links (only the issues/new link and run/PR links).
- **Class.** `public-ready (pattern scan only)`: path rules say it could be published and the exposure patterns found nothing; **no human has read it line by line, so publication readiness is NOT_VERIFIED**. `needs-scrub`: publishable by path rules but has at least one exposure hit. `internal-only`: operational, founder, review, raw-data or proposal documents (rules follow the group classes of the 2026-12-12 audit, section 2.1). `owner-review-first`: ADR-0021 (security-sensitive, per the 2026-12-12 audit). `evidence`: raw evidence directories. One override: `docs/discovery/threat-model-draft.md` is `internal-only` because ADR-0015 section 4 rule 4 excludes it until a security review (finding F1 of the 2026-12-12 audit).
- **Exposure patterns** (two kinds): *workstation path* = `/Users/<name>`, `/home/<name>`, `<drive>:\\Users\\`, `/private/tmp`, `/var/folders`, `/tmp/`, `~/`; *private-packet reference* = `founder-test/`. Secrets, tokens, e-mail and similar shapes are covered by the 2026-12-12 audit section 3.2 (0 matches in its scope) and by the hosted CI scan; this script does not repeat them. A pattern hit is a line to read, not a proven leak; the script does not judge whether a hit is sensitive.
- **Severity** (rule, not judgement): Medium when the document is linked from the website today (public by link), Low otherwise.

## 2. Per-document classification table

| path | class | linked from website | exposure hits | recommended action |
|---|---|---|---|---|
| `docs/DEPENDENCY-LICENSES.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/architecture/browser-support.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/corpus/ADJUDICATION.md` | internal-only | no | 0 | keep unpublished |
| `docs/corpus/PARTIAL-BUCKET.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/corpus/PILOT-DEV-1.md` | internal-only | no | 0 | keep unpublished |
| `docs/corpus/PILOT-DEV-2.md` | internal-only | no | 0 | keep unpublished |
| `docs/corpus/PROTOCOL.md` | internal-only | no | 0 | keep unpublished |
| `docs/corpus/SAMPLING-PLAN.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/discovery/CORRECTIONS.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/DOC-CONVENTIONS.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/FOUNDER-DECISIONS-2026-12-03.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/FOUNDER-DECISIONS-2026-12-03b.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/FOUNDER-DECISIONS-2026-12-03c.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/RESULTS.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0001-build-vs-reuse.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0002-addendum-offscreen-permissions.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0002-runtime-topology.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0003-addendum-engine-selection.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0003-python-analyzer.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0004-navigation-conventions.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0005-ground-truth-corpus-method.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0006-typescript-indexer.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0007-shard-store.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` | needs-scrub | yes | 2 | owner decision: scrub or unlink (linked today) |
| `docs/discovery/adr/0009-true-lazy-delivery.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0010-python-analyzer-worker.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0011-options-page-index-management.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0012-references-and-hover-shards.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0013-displayed-snapshot-identity.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0014-human-authorization-workflow.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/discovery/adr/0014-jira-comment-CIB-STOPGATE.txt` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/adr/0015-docusaurus-website.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0016-missing-external-tsconfig-settings.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0017-golden-journey-test-strategy.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0018-language-registry-and-provider-contract.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/adr/0019-touch-interaction-model.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/adr/0020-bundle-isolation.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/adr/0021-private-repository-access.md` | owner-review-first | no | 0 | owner review before listing |
| `docs/discovery/analyzer-survey-2026-12.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/browser-support-tiers.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/chrome-web-store-policy-note.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/handoff/visual-technical-documentation.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/language-support-policy.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/mobile/FEASIBILITY-MATRIX-2026-12.md` | needs-scrub | no | 3 | scrub before any publication |
| `docs/discovery/mobile/data/budgets.json` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/data/firefox-android.json` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/data/oss-reuse.json` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/data/safari-feasibility.json` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/firefox-android.md` | needs-scrub | no | 2 | scrub before any publication |
| `docs/discovery/mobile/measurement-plan.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/oss-reuse.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/mobile/prototype/README.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/fallback/phone-action-menu.svg` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/fallback/phone-landscape-side-sheet.svg` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/fallback/phone-usages-sheet.svg` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/index.html` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/js/data.js` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/js/main.js` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/src/data.ts` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/src/main.ts` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/styles.css` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/prototype/tsconfig.json` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/mobile/runtime-capabilities.md` | needs-scrub | yes | 1 | owner decision: scrub or unlink (linked today) |
| `docs/discovery/mobile/safari.md` | needs-scrub | no | 1 | scrub before any publication |
| `docs/discovery/mobile/ux-spec.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/py-engine/BUILD-1.1.415.md` | needs-scrub | no | 1 | scrub before any publication |
| `docs/discovery/py-engine/BUILD-OVERLAY-1.1.415.md` | public-ready (pattern scan only) | no | 0 | none from this scan; owner decides publication |
| `docs/discovery/py-engine/EVALUATION.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/discovery/py-engine/OVERLAY-HOSTED-SMOKE.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/py-engine/OVERLAY-NODE-SMOKE.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/security-review-CIB-43-private-repository-access.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/security-review-CIB-77-runtime-messaging.md` | internal-only | no | 0 | keep unpublished |
| `docs/discovery/threat-model-draft.md` | internal-only (linked: owner decision) | yes | 0 | owner decision: unlink, or approve for publication |
| `docs/engineering/ANALYZER-LOAD-COST.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/AUDIT.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/BROWSER-SUPPORT-MATRIX.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/CAMPAIGN-CONTINUATION.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/engineering/CAMPAIGN-DISPATCH.md` | internal-only | no | 7 | keep unpublished (exposure noted) |
| `docs/engineering/CIB-103-FIXTURE-JOURNEY-RECONCILIATION-2026-12-10.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/CIB-41-COMPAT-CORPUS.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/CIB-41-COMPAT-RULE.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/DATA-RETENTION.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/engineering/DEV-BUILD.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/engineering/DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md` | internal-only | no | 4 | keep unpublished (exposure noted) |
| `docs/engineering/EXTERNAL-TSCONFIG-EXTENDS-EVALUATION.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/engineering/GATE-B-CORPUS-V2-PLAN.md` | internal-only | no | 3 | keep unpublished (exposure noted) |
| `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md` | internal-only | no | 5 | keep unpublished (exposure noted) |
| `docs/engineering/GATE-B-V4-AMENDMENT-DESIGN.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/GOLDEN-JOURNEYS.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md` | internal-only | no | 9 | keep unpublished (exposure noted) |
| `docs/engineering/HOSTED-CHROME-E2E.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/engineering/HOVER-SEMANTICS.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/LANGUAGE-CAPABILITY-MATRIX.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/LANGUAGE-PROVIDER-CONTRACT-TESTS.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/LANGUAGE-PROVIDER-MIGRATION-PLAN.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/LAZY-SEND-INTEGRATION.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/MVP-1.0-ACCEPTANCE-LEDGER.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/MVP1.0-ACCEPTANCE-LEDGER.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/NATIVE-PANEL-DIAGNOSIS.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/PREVIEW-SCREENSHOTS.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/PROPAGATION-LEDGER.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/engineering/PYRIGHT-OVERLAY-CI.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/QUALITY-GATES.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/engineering/RUNTIME-MESSAGING-ROUNDTRIP-CIB-77.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/SNAPSHOT-CAPS.md` | public-ready (pattern scan only) | yes | 0 | none from this scan; human read NOT_VERIFIED |
| `docs/engineering/TEST-TIMING-UNDER-LOAD.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/TICKET-ID-VERIFICATION.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/TS-PROJECT-SHAPE-SUPPORT.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/V2-HEADED-DESIGN.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/V2-PRODUCT-PATH-RUNNER.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/V2-REMAINING-PLAN.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/V2-SECOND-TAB-DEDUPE.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/VERSION-DAG.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/VERSION-PROPAGATION-AUDIT-2026-12-09.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/VERSIONING-AND-RELEASE.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/engineering/WEBSITE-CONTENT-AUDIT-CIB-85-2026-12-12.md` | internal-only | no | 3 | keep unpublished (exposure noted) |
| `docs/engineering/WORKLOAD-CLASSIFICATION.md` | needs-scrub | yes | 1 | owner decision: scrub or unlink (linked today) |
| `docs/engineering/browser-support-matrix.json` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/cib41-compat-corpus.json` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/cib41-compat-metadata.json` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/language-capability-matrix.json` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-103-python-engine-lane-ci.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-103-python-journey-ci.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-109-firefox-golden-ci.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-30-quota-lane-job-plan.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-31-axe-core-gate-entries-mvp-1.0.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-31-axe-core-licence-gate.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-32-backport-overrides-with-licence-refresh-to-1.0.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-32-licence-snapshot-refresh.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-32-licence-snapshot.patch` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-38-tools-typecheck-and-test-wiring.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-42-real-browser-kill-harness.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/CIB-55-57-stop-hook-uses-stop-check.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/proposals/CIB-58-gate-b-f1-concentration-probe-DRAFT.md` | internal-only | no | 1 | keep unpublished (exposure noted) |
| `docs/engineering/proposals/CIB-58-gate-b-f2-f3-conformance-DRAFT.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/adapter-canary.workflow.yml` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/ci-unittest-additions-dispatch.md` | internal-only | no | 2 | keep unpublished (exposure noted) |
| `docs/engineering/proposals/ci-unittest-additions-reclaim.md` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md` | internal-only | no | 6 | keep unpublished (exposure noted) |
| `docs/engineering/proposals/gateb-sim-shards.workflow.yml` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/gateb-v4-timing-pilot.workload.json` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/proposals/website-ci.workflow.yml` | internal-only | no | 0 | keep unpublished |
| `docs/engineering/website-isolation-before-after.md` | internal-only | no | 0 | keep unpublished |

Evidence directories (one row per directory; class evidence, never linked as raw evidence):

| directory | files | exposure hits | recommended action |
|---|---|---|---|
| `docs/engineering/evidence/CIB-10/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-103/` | 4 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-105/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-119/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-12/` | 8 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-120/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-14/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-143/` | 22 | 3 | keep unpublished |
| `docs/engineering/evidence/CIB-144/` | 23 | 5 | keep unpublished |
| `docs/engineering/evidence/CIB-146/` | 2 | 21 | keep unpublished |
| `docs/engineering/evidence/CIB-15/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-152/` | 65 | 9 | keep unpublished |
| `docs/engineering/evidence/CIB-153/` | 14 | 1 | keep unpublished |
| `docs/engineering/evidence/CIB-154/` | 2 | 1 | keep unpublished |
| `docs/engineering/evidence/CIB-16/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-20/` | 93 | 12 | keep unpublished |
| `docs/engineering/evidence/CIB-23/` | 7 | 3 | keep unpublished |
| `docs/engineering/evidence/CIB-24/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-25/` | 9 | 1 | keep unpublished |
| `docs/engineering/evidence/CIB-25-26-30-gap-table-2026-12-09.md/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-26/` | 163 | 22 | keep unpublished |
| `docs/engineering/evidence/CIB-27/` | 8 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-30/` | 4 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-31/` | 7 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-32/` | 16 | 6 | keep unpublished |
| `docs/engineering/evidence/CIB-38/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-44/` | 2 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-55-57/` | 1 | 5 | keep unpublished |
| `docs/engineering/evidence/CIB-58/` | 9 | 1 | keep unpublished |
| `docs/engineering/evidence/CIB-59/` | 4 | 2 | keep unpublished |
| `docs/engineering/evidence/CIB-63/` | 13 | 7 | keep unpublished |
| `docs/engineering/evidence/CIB-69/` | 4 | 2 | keep unpublished |
| `docs/engineering/evidence/CIB-74/` | 2 | 1 | keep unpublished |
| `docs/engineering/evidence/CIB-75/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-76/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-77/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-78/` | 12 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-84/` | 22 | 0 | keep unpublished |
| `docs/engineering/evidence/CIB-99/` | 19 | 2 | keep unpublished |
| `docs/engineering/evidence/RECON-2026-12-09/` | 38 | 1 | keep unpublished |
| `docs/engineering/evidence/close-out-audit-2026-12-09/` | 1 | 0 | keep unpublished |
| `docs/engineering/evidence/native-panel/` | 3 | 0 | keep unpublished |

Summary of the 146 document rows (command in section 6): 100 internal-only, 1 internal-only but linked (threat-model-draft), 7 needs-scrub (3 of them linked today: ADR-0008, runtime-capabilities, WORKLOAD-CLASSIFICATION), 1 owner-review-first (ADR-0021), 37 public-ready (pattern scan only; human read NOT_VERIFIED).

## 3. Exposure review record

Command: `node tools/website-audit/website-audit.mjs exposure` (non-evidence files under `docs/` plus `README.md`; evidence directories are counted in section 2 and are class evidence, unpublished). Decision vocabulary: **unlink** (remove the website link), **scrub** (edit the document), **accept** (leave as is). Nothing was scrubbed, unlinked or edited by this record.

| path:line | kind | linked from website | severity | owner decision needed |
|---|---|---|---|---|
| `docs/corpus/PARTIAL-BUCKET.md:3` | private-packet reference | no | Low | accept (unpublished) |
| `docs/corpus/SAMPLING-PLAN.md:6` | workstation path | no | Low | accept (unpublished) |
| `docs/corpus/SAMPLING-PLAN.md:15` | workstation path | no | Low | accept (unpublished) |
| `docs/discovery/adr/0008-browser-adapters-and-index-providers.md:382` | private-packet reference | yes | Medium | scrub / unlink / accept |
| `docs/discovery/adr/0008-browser-adapters-and-index-providers.md:587` | private-packet reference | yes | Medium | scrub / unlink / accept |
| `docs/discovery/adr/0014-human-authorization-workflow.md:266` | workstation path | no | Low | accept (unpublished) |
| `docs/discovery/adr/0014-human-authorization-workflow.md:283` | workstation path | no | Low | accept (unpublished) |
| `docs/discovery/mobile/FEASIBILITY-MATRIX-2026-12.md:107` | workstation path | no | Low | scrub before publication |
| `docs/discovery/mobile/FEASIBILITY-MATRIX-2026-12.md:109` | workstation path | no | Low | scrub before publication |
| `docs/discovery/mobile/FEASIBILITY-MATRIX-2026-12.md:134` | workstation path | no | Low | scrub before publication |
| `docs/discovery/mobile/firefox-android.md:70` | workstation path | no | Low | scrub before publication |
| `docs/discovery/mobile/firefox-android.md:71` | workstation path | no | Low | scrub before publication |
| `docs/discovery/mobile/runtime-capabilities.md:11` | workstation path | yes | Medium | scrub / unlink / accept |
| `docs/discovery/mobile/safari.md:39` | workstation path | no | Low | scrub before publication |
| `docs/discovery/py-engine/BUILD-1.1.415.md:128` | workstation path | no | Low | scrub before publication |
| `docs/engineering/ANALYZER-LOAD-COST.md:53` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-CONTINUATION.md:33` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-CONTINUATION.md:61` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:71` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:74` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:75` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:92` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:183` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:209` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CAMPAIGN-DISPATCH.md:226` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/CIB-41-COMPAT-CORPUS.md:15` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md:4` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md:5` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md:21` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md:46` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/EXTERNAL-TSCONFIG-EXTENDS-EVALUATION.md:6` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/EXTERNAL-TSCONFIG-EXTENDS-EVALUATION.md:7` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-CORPUS-V2-PLAN.md:100` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-CORPUS-V2-PLAN.md:126` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-CORPUS-V2-PLAN.md:159` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md:9` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md:192` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md:27` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md:28` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md:49` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md:98` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GATE-B-V3-SIMULATION-RUN-PLAN.md:100` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/GOLDEN-JOURNEYS.md:110` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:73` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:94` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:105` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:119` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:131` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:153` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:155` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:162` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/HEAVY-LANE-SCHEDULING.md:171` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/TS-PROJECT-SHAPE-SUPPORT.md:155` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/V2-HEADED-DESIGN.md:46` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/V2-REMAINING-PLAN.md:9` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/VERSION-DAG.md:15` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/VERSIONING-AND-RELEASE.md:38` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/VERSIONING-AND-RELEASE.md:111` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/WEBSITE-CONTENT-AUDIT-CIB-85-2026-12-12.md:99` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/WEBSITE-CONTENT-AUDIT-CIB-85-2026-12-12.md:101` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/WEBSITE-CONTENT-AUDIT-CIB-85-2026-12-12.md:160` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/WORKLOAD-CLASSIFICATION.md:115` | workstation path | yes | Medium | scrub / unlink / accept |
| `docs/engineering/cib41-compat-corpus.json:6` | private-packet reference | no | Low | accept (unpublished) |
| `docs/engineering/proposals/CIB-55-57-stop-hook-uses-stop-check.md:3` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/CIB-58-gate-b-f1-concentration-probe-DRAFT.md:29` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/ci-unittest-additions-dispatch.md:22` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/ci-unittest-additions-dispatch.md:23` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md:9` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md:26` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md:55` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md:69` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md:70` | workstation path | no | Low | accept (unpublished) |
| `docs/engineering/proposals/disk-reclaim-workflow-new-config-common.md:71` | workstation path | no | Low | accept (unpublished) |

### 3.1 Findings that need an owner decision now (linked from the website today)

Each was read at the line shown (command: `sed -n <line>p <file>`).

| Id | path:line | Kind | What the line contains | Severity | Owner decision needed |
|---|---|---|---|---|---|
| E1 | `docs/discovery/mobile/runtime-capabilities.md:11` | workstation path | A tooling path (a home-relative path to the memory-admission script (redacted form: `~/<redacted>/memory-admission.py`)) in a probe-status table cell. Linked from `limitations.md:66` and `user-guide/touch-navigate.md:31`. | Medium | scrub (replace by a generic script name) or unlink or accept |
| E2 | `docs/engineering/WORKLOAD-CLASSIFICATION.md:115` | workstation path | The same tooling path in a command example. Linked from `developer/build-and-test.md:71`. **Not in the 2026-12-12 audit (which scanned `docs/engineering` only for other patterns): new here.** | Medium | scrub or unlink or accept |
| E3 | `docs/discovery/adr/0008-browser-adapters-and-index-providers.md:382` and `:587` | private-packet reference | A path under `founder-test/` (a private founder packet that is not in the repository) at line 587; line 382 names a different private file under `founder-test/` (a reconciliation note). Linked from `adr/index.md:35`. A dead reference, not leaked content. | Medium | scrub (reword) or accept |
| E4 | `docs/discovery/threat-model-draft.md` (no pattern hit) | policy conflict | Linked from `security-and-privacy.md:75` although ADR-0015 section 4 rule 4 excludes it until security review (2026-12-12 audit F1). | Medium (policy, not a pattern) | unlink or obtain the security review |

### 3.2 Other hits

All other rows of the table above are in documents the website does not link. They matter only if a later sync publishes the document; until then the decision is **accept (unpublished)** or, for `public-candidate` documents (class `needs-scrub` in section 2), **scrub before publication**. The 2026-12-12 audit also records findings F2 (ADR index missing 0019 to 0023, branch-pinned links), F4 (ticket ids and the word "founder" in ADRs) and F5 (the ADR-0015 sync script does not exist); this record does not re-evaluate them and F4 was not pattern-scanned here (NOT_VERIFIED in this record). One row is self-referential: the 2026-12-12 audit document quotes the patterns it describes.

## 4. Link index record

Command: `node tools/website-audit/website-audit.mjs links`. "exists in this tree" is `test -e` of the path at the base revision. "exists on branch ref" is `git cat-file -e origin/<branch>:<path>` (NOT_VERIFIED if the ref is absent); `origin/main` was `5ff3d2b33175e8b7cf47d7da15bca154e7a60b29` when run. Relative links resolve as the page path joined with the target, trying `<t>`, `<t>.md`, `<t>.mdx`, `<t>/index.md`. This checks existence of the path only; it does not check that anchors exist or that the target text matches the link text.

### 4.1 Website page to repository document

| website page | line | target | branch | exists in this tree | exists on branch ref |
|---|---|---|---|---|---|
| `apps/website/site-content/docs/adr/index.md` | 26 | `docs/discovery/adr/0001-build-vs-reuse.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 27 | `docs/discovery/adr/0002-runtime-topology.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 28 | `docs/discovery/adr/0002-addendum-offscreen-permissions.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 29 | `docs/discovery/adr/0003-python-analyzer.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 30 | `docs/discovery/adr/0003-addendum-engine-selection.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 31 | `docs/discovery/adr/0004-navigation-conventions.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 32 | `docs/discovery/adr/0005-ground-truth-corpus-method.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 33 | `docs/discovery/adr/0006-typescript-indexer.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 34 | `docs/discovery/adr/0007-shard-store.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 35 | `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 36 | `docs/discovery/adr/0009-true-lazy-delivery.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 37 | `docs/discovery/adr/0010-python-analyzer-worker.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 38 | `docs/discovery/adr/0011-options-page-index-management.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 39 | `docs/discovery/adr/0012-references-and-hover-shards.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 40 | `docs/discovery/adr/0013-displayed-snapshot-identity.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 41 | `docs/discovery/adr/0015-docusaurus-website.md` | main | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 42 | `docs/discovery/adr/0016-missing-external-tsconfig-settings.md` | mvp-1.0 | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 43 | `docs/discovery/adr/0017-golden-journey-test-strategy.md` | mvp-1.0 | yes | yes |
| `apps/website/site-content/docs/adr/index.md` | 44 | `docs/discovery/adr/0018-language-registry-and-provider-contract.md` | mvp-1.1 | yes | yes |
| `apps/website/site-content/docs/developer/build-and-test.md` | 71 | `docs/engineering/WORKLOAD-CLASSIFICATION.md` | main | yes | yes |
| `apps/website/site-content/docs/developer/ci-build.md` | 10 | `docs/engineering/DEV-BUILD.md` | main | yes | yes |
| `apps/website/site-content/docs/developer/quality-gates.md` | 8 | `docs/engineering/QUALITY-GATES.md` | main | yes | yes |
| `apps/website/site-content/docs/developer/real-chrome-e2e.md` | 9 | `docs/engineering/HOSTED-CHROME-E2E.md` | main | yes | yes |
| `apps/website/site-content/docs/evidence/index.md` | 40 | `docs/discovery/RESULTS.md` | main | yes | yes |
| `apps/website/site-content/docs/evidence/index.md` | 41 | `docs/engineering/QUALITY-GATES.md` | main | yes | yes |
| `apps/website/site-content/docs/evidence/index.md` | 42 | `docs/engineering/HOSTED-CHROME-E2E.md` | main | yes | yes |
| `apps/website/site-content/docs/evidence/index.md` | 43 | `docs/DEPENDENCY-LICENSES.md` | main | yes | yes |
| `apps/website/site-content/docs/evidence/index.md` | 44 | `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md` | main | yes | yes |
| `apps/website/site-content/docs/evidence/index.md` | 45 | `docs/discovery/py-engine/EVALUATION.md` | main | yes | yes |
| `apps/website/site-content/docs/index.md` | 31 | `README.md` | main | yes | yes |
| `apps/website/site-content/docs/index.md` | 31 | `docs/discovery/DOC-CONVENTIONS.md` | main | yes | yes |
| `apps/website/site-content/docs/limitations.md` | 39 | `docs/engineering/DEV-BUILD.md` | main | yes | yes |
| `apps/website/site-content/docs/limitations.md` | 39 | `docs/engineering/HOSTED-CHROME-E2E.md` | main | yes | yes |
| `apps/website/site-content/docs/limitations.md` | 66 | `docs/discovery/mobile/runtime-capabilities.md` | main | yes | yes |
| `apps/website/site-content/docs/limitations.md` | 67 | `docs/discovery/adr/0004-navigation-conventions.md` | main | yes | yes |
| `apps/website/site-content/docs/limitations.md` | 78 | `docs/engineering/SNAPSHOT-CAPS.md` | main | yes | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 29 | `docs/engineering/DATA-RETENTION.md` | main | yes | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 75 | `docs/discovery/threat-model-draft.md` | main | yes | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 76 | `docs/engineering/DATA-RETENTION.md` | main | yes | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 77 | `docs/engineering/SNAPSHOT-CAPS.md` | main | yes | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 78 | `docs/engineering/HOSTED-CHROME-E2E.md` | main | yes | yes |
| `apps/website/site-content/docs/user-guide/touch-navigate.md` | 31 | `docs/discovery/mobile/runtime-capabilities.md` | main | yes | yes |

| website page | line | relative target | resolves |
|---|---|---|---|
| `apps/website/site-content/docs/adr/index.md` | 55 | `../evidence/index.md` | yes |
| `apps/website/site-content/docs/developer/architecture.mdx` | 35 | `../adr/index.md` | yes |
| `apps/website/site-content/docs/developer/architecture.mdx` | 119 | `../security-and-privacy.md` | yes |
| `apps/website/site-content/docs/developer/architecture.mdx` | 123 | `./quality-gates.md` | yes |
| `apps/website/site-content/docs/developer/architecture.mdx` | 124 | `../evidence/index.md` | yes |
| `apps/website/site-content/docs/developer/build-and-test.md` | 80 | `../evidence/index.md` | yes |
| `apps/website/site-content/docs/developer/contributing.md` | 46 | `./build-and-test.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 14 | `./repo-layout.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 15 | `./build-and-test.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 16 | `./real-chrome-e2e.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 17 | `./quality-gates.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 18 | `./ci-build.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 19 | `./contributing.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 20 | `./architecture.mdx` | yes |
| `apps/website/site-content/docs/developer/index.md` | 26 | `../quick-start.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 27 | `../user-guide/index.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 28 | `../troubleshooting.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 29 | `../security-and-privacy.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 30 | `../limitations.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 36 | `../adr/index.md` | yes |
| `apps/website/site-content/docs/developer/index.md` | 37 | `../evidence/index.md` | yes |
| `apps/website/site-content/docs/developer/quality-gates.md` | 43 | `./contributing.md` | yes |
| `apps/website/site-content/docs/developer/real-chrome-e2e.md` | 97 | `../evidence/index.md` | yes |
| `apps/website/site-content/docs/developer/repo-layout.md` | 48 | `../adr/index.md` | yes |
| `apps/website/site-content/docs/evidence/claims.md` | 13 | `./size-budgets.md` | yes |
| `apps/website/site-content/docs/evidence/claims.md` | 47 | `./not-verified.md` | yes |
| `apps/website/site-content/docs/evidence/index.md` | 19 | `../quick-start.md` | yes |
| `apps/website/site-content/docs/evidence/index.md` | 19 | `../user-guide/index.md` | yes |
| `apps/website/site-content/docs/evidence/index.md` | 23 | `./claims.md` | yes |
| `apps/website/site-content/docs/evidence/index.md` | 24 | `./size-budgets.md` | yes |
| `apps/website/site-content/docs/evidence/index.md` | 25 | `./not-verified.md` | yes |
| `apps/website/site-content/docs/evidence/not-verified.md` | 9 | `../limitations.md` | yes |
| `apps/website/site-content/docs/evidence/not-verified.md` | 9 | `../security-and-privacy.md` | yes |
| `apps/website/site-content/docs/feedback.md` | 19 | `./quick-start.md` | yes |
| `apps/website/site-content/docs/index.md` | 12 | `./quick-start.md` | yes |
| `apps/website/site-content/docs/index.md` | 13 | `./user-guide/index.md` | yes |
| `apps/website/site-content/docs/index.md` | 14 | `./troubleshooting.md` | yes |
| `apps/website/site-content/docs/index.md` | 15 | `./security-and-privacy.md` | yes |
| `apps/website/site-content/docs/index.md` | 16 | `./limitations.md` | yes |
| `apps/website/site-content/docs/index.md` | 17 | `./feedback.md` | yes |
| `apps/website/site-content/docs/index.md` | 26 | `./evidence/index.md` | yes |
| `apps/website/site-content/docs/index.md` | 27 | `./adr/index.md` | yes |
| `apps/website/site-content/docs/index.md` | 29 | `./notices.md` | yes |
| `apps/website/site-content/docs/limitations.md` | 12 | `./quick-start.md` | yes |
| `apps/website/site-content/docs/limitations.md` | 83 | `./feedback.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 13 | `./limitations.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 30 | `./notices.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 34 | `./feedback.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 152 | `./feedback.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 152 | `./troubleshooting.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 152 | `./security-and-privacy.md` | yes |
| `apps/website/site-content/docs/quick-start.md` | 152 | `./user-guide/index.md` | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 8 | `./limitations.md` | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 23 | `./user-guide/index-storage.md` | yes |
| `apps/website/site-content/docs/security-and-privacy.md` | 80 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 13 | `./quick-start.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 13 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 19 | `./quick-start.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 20 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 36 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 52 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 57 | `./user-guide/index-this-version.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 77 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 88 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 95 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 108 | `./feedback.md` | yes |
| `apps/website/site-content/docs/troubleshooting.md` | 120 | `./user-guide/index-storage.md` | yes |
| `apps/website/site-content/docs/user-guide/back-and-out-of-date.md` | 8 | `../quick-start.md` | yes |
| `apps/website/site-content/docs/user-guide/back-and-out-of-date.md` | 8 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/back-and-out-of-date.md` | 35 | `../troubleshooting.md` | yes |
| `apps/website/site-content/docs/user-guide/find-usages.md` | 20 | `./index-this-version.md` | yes |
| `apps/website/site-content/docs/user-guide/go-to-definition.md` | 8 | `../quick-start.md` | yes |
| `apps/website/site-content/docs/user-guide/go-to-definition.md` | 8 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/go-to-definition.md` | 11 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/go-to-definition.md` | 26 | `./index-this-version.md` | yes |
| `apps/website/site-content/docs/user-guide/go-to-definition.md` | 33 | `./back-and-out-of-date.md` | yes |
| `apps/website/site-content/docs/user-guide/index-this-version.md` | 8 | `../quick-start.md` | yes |
| `apps/website/site-content/docs/user-guide/index-this-version.md` | 8 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/index-this-version.md` | 34 | `../troubleshooting.md` | yes |
| `apps/website/site-content/docs/user-guide/index-this-version.md` | 49 | `../security-and-privacy.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 11 | `../quick-start.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 11 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 32 | `./go-to-definition.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 33 | `./find-usages.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 34 | `./index-this-version.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 35 | `./back-and-out-of-date.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 36 | `./back-and-out-of-date.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 37 | `./touch-navigate.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 38 | `./index-storage.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 39 | `./when-it-stays-quiet.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 40 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/index.md` | 41 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/touch-navigate.md` | 8 | `../limitations.md` | yes |
| `apps/website/site-content/docs/user-guide/when-it-stays-quiet.md` | 24 | `../troubleshooting.md` | yes |

## 5. Per-criterion status (CIB-85 audit gaps)

| Criterion | Status | Evidence |
|---|---|---|
| A2 per-document classification table | PASS for the table's existence and reproducibility (section 2, generated by the committed script); **NOT_VERIFIED** that each class is correct, because classes come from path rules, not a line-by-line read | commands in section 1 |
| A3 exposure-review record with owner decisions | PASS for the record (section 3); the owner decisions themselves are PENDING (no scrub, unlink or accept has been made) | section 3.1 |
| A4 link-index record with target-existence check | PASS for existence of every repository target (see the table: no `NO` in the `exists in this tree` column) and of every relative page link; anchors NOT_VERIFIED | section 4 |
| Publication readiness of any document | NOT_VERIFIED (no human read; owner decision) | section 1 |

## 6. Counts and checks

```
node tools/website-audit/website-audit.mjs classification | grep '^| `docs/' | grep -v 'docs/engineering/evidence/' | awk -F'|' '{print $3}' | sort | uniq -c
node tools/website-audit/website-audit.mjs links | grep -c '| NO |'   # expect 0
git diff --check
```
