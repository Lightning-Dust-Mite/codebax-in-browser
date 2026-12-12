# Website content audit: classification, exposure review and link index (CIB-85)

Status: **Proposed** (docs only; AI-authored, HUMAN-UNVERIFIED). Date: 2026-12-12. Base: `origin/mvp-1.1` `378dd40c31335c9ed42a8a2bd9eb3b6189c3f169`. Jira: CIB-85 (parent CIB-81). This document publishes nothing, deploys nothing and changes no product behaviour, no website file, no workflow and no dependency. Nothing here approves a document for publication: publication stays an owner decision (ADR-0015 section 4, rule 2: default is deny).

Related: ADR-0015 (Docusaurus website, section 4 "Docs integration"), `docs/discovery/DOC-CONVENTIONS.md` (stable ADR ids, no mass migration), `apps/website/site-content/docs/adr/index.md` (the existing ADR index page), PR #261 (ADR index and evidence pages, merged 2026-12-07).

## 1. Scope, method and limits

In scope: the existing documentation named by the ticket (ADRs 0001 onward, experiments and benchmarks, RESULTS, founder decisions, handoff, mobile, py-engine) plus the rest of `docs/` and the website content already on the branch (`apps/website/site-content`, 38 files).

Method:

- Classification (section 2) is by path, title and the document's own status header. Documents were not read line by line; a class is therefore a proposal for review, not a publication decision.
- The exposure review (section 3) is an automated pattern scan over the tracked files plus targeted reads of every hit. It is not a human read of every exposed line.
- The link index (section 4) was checked mechanically: every repository path linked from the website content exists in this tree (command in section 7).

Limits: the website was not built (no `pnpm` install or Docusaurus build was run for this ticket, light-work lane): build status is NOT_RUN. Whether the GitHub repository the site links to is publicly readable is NOT_VERIFIED here; the review below assumes that anything linked from the site is read by the public.

## 2. Classification

Classes (the ticket's vocabulary): **U** user docs, **D** developer docs, **A** public ADR, **I** internal operational evidence (not published), **P** public article candidate. "Exposed today" means the website content links to the document or republishes text from it.

### 2.1 Groups

| Group (canonical path) | Files | Class | Exposed today | Notes |
|---|---|---|---|---|
| `docs/discovery/adr/0001` to `0013`, `0015`, `0016`, `0017`, `0018` and the addenda | 19 | A | Yes, by link from the ADR index | One-line summaries and statuses live on the ADR index page; full text stays canonical in `docs/`. |
| `docs/discovery/adr/0019`, `0020`, `0021` | 3 | A (candidate) | No | Present on `mvp-1.1`; not on the ADR index page. 0021 (private repository access, security-sensitive) needs an owner review before it is listed. |
| `docs/discovery/adr/0014-human-authorization-workflow.md` and `0014-jira-comment-CIB-STOPGATE.txt` | 2 | I | No (correct) | ADR-0014 is PROPOSED and operational; the `.txt` is a Jira comment record. Both are on the ADR-0015 denylist. |
| `docs/discovery/FOUNDER-DECISIONS-*.md` | 4 | I | No (correct) | Founder decision records; denylisted by ADR-0015 section 4 rule 3. |
| `docs/discovery/handoff/visual-technical-documentation.md` | 1 | I | No (correct) | Handoff note; denylisted. |
| `docs/discovery/RESULTS.md` | 1 | P | Yes, linked as "Discovery results" | Carries a "superseded figures" banner for scorer v1 numbers; keep the banner if it is ever republished. |
| `docs/discovery/CORRECTIONS.md` | 1 | I | No | Label-correction log. |
| `docs/discovery/DOC-CONVENTIONS.md` | 1 | D | Yes, linked | |
| `docs/discovery/analyzer-survey-2026-12.md` | 1 | P | No | Desk survey, Proposed. |
| `docs/discovery/browser-support-tiers.md`, `docs/architecture/browser-support.md`, `docs/discovery/language-support-policy.md` | 3 | U (candidate) | No | Proposed policies; the website already carries `limitations.md` and `evidence/not-verified.md`. Publish only after an independent review, and only with their Proposed status visible. |
| `docs/discovery/chrome-web-store-policy-note.md` | 1 | I | No | Store-submission preparation. |
| `docs/discovery/threat-model-draft.md` | 1 | I per ADR-0015, **but linked today** | **Yes** (see finding F1) | Header says "PROPOSED, unreviewed". |
| `docs/discovery/security-review-CIB-43-*.md`, `security-review-CIB-77-*.md` | 2 | I | No | Review records; publish only on owner decision. |
| `docs/discovery/mobile/*.md` (7) | 7 | D (`runtime-capabilities.md` linked today); `FEASIBILITY-MATRIX-2026-12.md` P; `measurement-plan.md` I | `runtime-capabilities.md` only | |
| `docs/discovery/mobile/data/*.json` (4) and `mobile/prototype/**` | 4 + prototype | I | No | Raw data; the prototype is a local HTML/CSS/TS artefact, not site content. |
| `docs/discovery/py-engine/*.md` (5) | 5 | `EVALUATION.md` D (linked today); `BUILD-*.md` D; `OVERLAY-*-SMOKE.md` I | `EVALUATION.md` only | |
| `docs/corpus/*.md` (6) | 6 | I | No | Corpus protocol and pilot records; the public method is ADR-0005. |
| `benchmarks/**` (including `mvp0`, `mvp1`, `mobile-probe`) | 386 tracked files under `benchmarks` and `corpus` | I (raw data and harnesses); `benchmarks/mvp1/*RESULTS.md` and `benchmarks/mvp0/README.md` P | No | The ticket's "experiments and benchmarks": raw data and run logs are never published; summary pages are article candidates after review. |
| `docs/engineering/evidence/**` | most of 655 tracked files under `docs/` | I | Selected pages restated on the website, not linked as raw evidence | Raw measurements, logs, screenshots, CI run ids: denylisted. |
| `docs/engineering/*.md` (operational: ledgers, dispatch, campaign, audits, version DAG, proposals) | about 40 | I | No | |
| `docs/engineering/{QUALITY-GATES,HOSTED-CHROME-E2E,DEV-BUILD,SNAPSHOT-CAPS,WORKLOAD-CLASSIFICATION,PY-ENGINE-LICENCE-INVENTORY}.md`, `docs/DEPENDENCY-LICENSES.md` | 7 | D | Yes, linked | |
| `docs/engineering/DATA-RETENTION.md` | 1 | D (source for the U page `security-and-privacy.md`) | Yes, linked | |
| `README.md` | 1 | U | Yes, linked | |
| `apps/website/site-content/**` | 38 | U and D and P (blog) | Is the site | Site-authored; not forks of canonical documents. |

### 2.2 Per-ADR rows

| ADR | Canonical path (relative to repo root) | Status as written (abridged) | Class | On the ADR index page |
|---|---|---|---|---|
| 0001 | `docs/discovery/adr/0001-build-vs-reuse.md` | Accepted with conditions | A | Yes |
| 0002 | `docs/discovery/adr/0002-runtime-topology.md` | Clarification of V2 measurement | A | Yes |
| 0002 add. | `docs/discovery/adr/0002-addendum-offscreen-permissions.md` | Phase 1 implemented | A | Yes |
| 0003 | `docs/discovery/adr/0003-python-analyzer.md` | see file | A | Yes |
| 0003 add. | `docs/discovery/adr/0003-addendum-engine-selection.md` | Provisional | A | Yes |
| 0004 | `docs/discovery/adr/0004-navigation-conventions.md` | see file | A | Yes |
| 0005 | `docs/discovery/adr/0005-ground-truth-corpus-method.md` | see file | A | Yes |
| 0006 | `docs/discovery/adr/0006-typescript-indexer.md` | see file | A | Yes |
| 0007 | `docs/discovery/adr/0007-shard-store.md` | see file | A | Yes |
| 0008 | `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` | Proposed | A | Yes |
| 0009 | `docs/discovery/adr/0009-true-lazy-delivery.md` | follow-up A implemented | A | Yes |
| 0010 | `docs/discovery/adr/0010-python-analyzer-worker.md` | Accepted for one point | A | Yes |
| 0011 | `docs/discovery/adr/0011-options-page-index-management.md` | see file | A | Yes |
| 0012 | `docs/discovery/adr/0012-references-and-hover-shards.md` | Proposed | A | Yes |
| 0013 | `docs/discovery/adr/0013-displayed-snapshot-identity.md` | Proposed | A | Yes |
| 0014 | `docs/discovery/adr/0014-human-authorization-workflow.md` | Proposed | I | No (by design) |
| 0015 | `docs/discovery/adr/0015-docusaurus-website.md` | Accepted (decision) | A | Yes |
| 0016 | `docs/discovery/adr/0016-missing-external-tsconfig-settings.md` | Accepted with conditions | A | Yes (link points at `mvp-1.0`) |
| 0017 | `docs/discovery/adr/0017-golden-journey-test-strategy.md` | Proposed | A | Yes (link points at `mvp-1.0`) |
| 0018 | `docs/discovery/adr/0018-language-registry-and-provider-contract.md` | Proposed | A | Yes (link points at `mvp-1.1`) |
| 0019 | `docs/discovery/adr/0019-touch-interaction-model.md` | Proposed | A candidate | No |
| 0020 | `docs/discovery/adr/0020-bundle-isolation.md` | Accepted (review pending) | A candidate | No |
| 0021 | `docs/discovery/adr/0021-private-repository-access.md` | Proposed | A candidate (owner review first) | No |
| 0023 | `docs/discovery/adr/0023-pr-diff-mapping.md` (version branch `mvp-2.1` only) | Proposed | A candidate, not before it exists on the published line | No |
| 0024 | `docs/discovery/adr/0024-gitlab-host-adapter.md` (`mvp-3.0` only) | not read | A candidate, same rule | No |

"see file" means the header has no one-line `Status:` marker; the ADR index page records its own abridged status for these.

## 3. Exposure review record

### 3.1 What was reviewed

The exposed set is: (a) the 38 files of `apps/website/site-content`; (b) every canonical document those files link to (33 distinct paths, listed in section 4.2); (c) the not-yet-exposed candidates of section 2 that a later sync could publish (`docs/discovery`, `docs/corpus`, `docs/architecture`, `README.md`). Raw evidence under `docs/engineering/evidence/**` and `benchmarks/**` is not a candidate, so it was scanned for the record only.

### 3.2 Scans (git grep over tracked files at the revision above)

| Check | Scope | Result |
|---|---|---|
| CI pattern (macOS, Linux and Windows home-directory paths, GitHub token shapes, AWS key shape, private key header; the exact expression of the `ci.yml` step) | `docs`, `apps/website/site-content`, `benchmarks`, `README.md` | 0 matches. PASS (local run; hosted CI runs the same scan on the whole tree: see the PR) |
| Email addresses | candidate set (a to c) | 0 matches. PASS. Matches exist only in raw Firefox evidence logs under `docs/engineering/evidence/CIB-152/**` and `CIB-69`; those are class I and stay unpublished. |
| Credential assignment shape (`key`, `secret`, `token`, `password` followed by a long value) and `Bearer` tokens | `docs`, `apps/website/site-content`, `benchmarks`, `README.md` | 0 matches. PASS |
| Atlassian site names, cloud ids, account ids | candidate set | 0 matches. PASS (one match in an operational `docs/engineering` file, class I) |
| Personal names or the maintainer's account name | candidate set | 0 matches for personal names. The organisation name appears only in public repository URLs. PASS |
| Local tilde paths and temp paths (`~/..`, `/tmp/`) | candidate set | Recomputed with `git grep -nIE '(/tmp/|/private/tmp|/var/folders|~/)'` over `docs/discovery`, `docs/corpus`, `docs/architecture`, `README.md` and `apps/website/site-content` (prototype excluded): 12 hits across 7 files. By file: `docs/corpus/SAMPLING-PLAN.md` (2, cache directories under a home directory), `docs/discovery/adr/0014-human-authorization-workflow.md` (2, an example lab directory, class I), `docs/discovery/mobile/FEASIBILITY-MATRIX-2026-12.md` (3, a browser cache path and an Android SDK location), `docs/discovery/mobile/firefox-android.md` (2, admission-script path and a home-directory install search), `docs/discovery/mobile/runtime-capabilities.md` (1, admission-script path), `docs/discovery/mobile/safari.md` (1, admission-script path), `docs/discovery/py-engine/BUILD-1.1.415.md` (1, a sandbox probe of `~/.ssh` and `~/.claude`). `runtime-capabilities.md` is linked from the website today (section 4.2); the other six are not. None is a secret; each reveals a workstation layout or tooling detail. Disposition: **redact or keep unpublished** before any of those seven documents is synced, and for `runtime-capabilities.md` before the next review of the exposed set (finding F3). |
| Loopback and `file://` | candidate set | Hits are loopback test servers and `localhost` in design text (RESULTS, ADR-0008, ADR-0010, ADR-0014, mobile docs, py-engine smoke docs, two site pages). No private data; acceptable for developer docs. |
| Founder-test packet references | `docs/corpus/PARTIAL-BUCKET.md`, `adr/0008` | 3 references to a private founder packet path (`founder-test/...`) that is not in the repository. A dead reference, not a leak of content; reword when the documents are synced (finding F3). |
| Internal ticket ids | `adr/*` | 253 references to `CIB-n` and 239 mentions of "founder". Not secrets; they expose that a private tracker and a founder decision process exist. Policy decision for the owner (finding F4). |

### 3.3 Manual reads

Read for this audit: the ADR index page header and table structure, ADR-0015 section 4 and its addenda, the DOC-CONVENTIONS rules, the status headers of the policy documents, and every line that a scan hit in the candidate set. **Not read line by line:** the other 38 site files and the 33 linked canonical documents. A line-by-line human review of each exposed item is therefore NOT_VERIFIED (see criterion 3).

### 3.4 Findings

| Id | Finding | Severity | Proposed owner action |
|---|---|---|---|
| F1 | `apps/website/site-content/docs/security-and-privacy.md` links `docs/discovery/threat-model-draft.md`. ADR-0015 section 4 rule 4 says that document is excluded until a security review approves publishing it; the draft's own header says "PROPOSED, unreviewed". The link says "a draft", but the policy and the page disagree. | Medium (policy inconsistency, no secret found) | Either record the owner's approval to expose the draft, or remove the link in a separate website PR. This audit does not edit the website. |
| F2 | The ADR index page lists 0001 to 0018 only. 0019, 0020 and 0021 exist on `mvp-1.1`; 0023 and 0024 exist on later version branches. Three ADR links point at `mvp-1.0` and `mvp-1.1` branch blobs, not `main` (the page says so). Branch links break if a branch is deleted after promotion. | Low | After promotion to the published line, repoint links to the release tag or `main`; add 0019 and 0020 in a reviewed index update. |
| F3 | Seven documents contain workstation paths (12 hits, section 3.2), and two more (`docs/corpus/PARTIAL-BUCKET.md`, `docs/discovery/adr/0008-browser-adapters-and-index-providers.md`) cite a private packet path that is not in the repository: nine distinct documents in all. Two of the nine are exposed today by link: `runtime-capabilities.md` (path hit) and ADR-0008 (private-packet reference). | Low | Keep them unpublished, or redact when the sync manifest names them. Do not mass-edit canonical documents (DOC-CONVENTIONS). |
| F4 | Ticket ids and the word "founder" are pervasive in ADRs. | Info | Owner decides whether a public site may show internal ticket ids; the sync can leave text unchanged and the site can state that ids are internal. |
| F5 | ADR-0015 describes a sync script, manifest and denylist (V6, V7) that do not exist: `apps/website/scripts` holds only `check-output.mjs`. Today's integration is hand-written pages that link to canonical files. | Info | See section 5. |

## 4. Link index

### 4.1 Rule

Canonical text stays under `docs/` (no forked copies). The website exposes a document by (a) a hand-written page that summarises and links to the canonical path, as the ADR index does today, or (b) after the sync of section 5 is built, a generated copy that is not committed. ADR ids are stable: the id in the file name is the permanent key, and the website derives any URL from the id (ADR-0015 section 4 rule 5).

### 4.2 Canonical documents the website links to today (33 paths)

All exist at the revision above (checked mechanically, section 7). Branch shown is the branch named in the link.

| Canonical path | Link branch | Class | Linked from (page group) |
|---|---|---|---|
| `README.md` | main | U | site docs |
| `docs/DEPENDENCY-LICENSES.md` | main | D | evidence, notices |
| `docs/discovery/DOC-CONVENTIONS.md` | main | D | developer |
| `docs/discovery/RESULTS.md` | main | P | evidence |
| `docs/discovery/adr/0001` to `0013` (with the 0002 and 0003 addenda) and `0015`: 16 files | main | A | ADR index |
| `docs/discovery/adr/0016-missing-external-tsconfig-settings.md` | mvp-1.0 | A | ADR index |
| `docs/discovery/adr/0017-golden-journey-test-strategy.md` | mvp-1.0 | A | ADR index |
| `docs/discovery/adr/0018-language-registry-and-provider-contract.md` | mvp-1.1 | A | ADR index |
| `docs/discovery/mobile/runtime-capabilities.md` | main | D | evidence, limitations |
| `docs/discovery/py-engine/EVALUATION.md` | main | D | evidence |
| `docs/discovery/threat-model-draft.md` | main | I (see F1) | security-and-privacy |
| `docs/engineering/DATA-RETENTION.md` | main | D | security-and-privacy |
| `docs/engineering/DEV-BUILD.md` | main | D | developer |
| `docs/engineering/HOSTED-CHROME-E2E.md` | main | D | developer, evidence |
| `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md` | main | D | evidence, notices |
| `docs/engineering/QUALITY-GATES.md` | main | D | developer, evidence |
| `docs/engineering/SNAPSHOT-CAPS.md` | main | D | developer |
| `docs/engineering/WORKLOAD-CLASSIFICATION.md` | main | D | developer |

### 4.3 Documents not exposed, with their reason

ADR-0014 and its Jira text, the four founder decision records, the handoff note, `CORRECTIONS.md`, `docs/corpus/**`, `docs/discovery/security-review-*`, `chrome-web-store-policy-note.md`, `mobile/data/**`, `mobile/prototype/**`, `py-engine/OVERLAY-*-SMOKE.md`, `benchmarks/**`, `docs/engineering/evidence/**` and the operational `docs/engineering/*.md` files: class I, denylist or default-deny. Each is reachable by anyone who can read the repository, but the website does not point at it.

## 5. Integration mechanism

Chosen: **the mechanism already accepted in ADR-0015 section 4**, applied in two stages. This document does not change that ADR.

1. **Stage 1 (current, built):** hand-written site pages summarise and link to canonical files by stable path. No document is copied, so there is one source of truth and ADR ids and links are preserved. Weakness: links are not checked at build time (F2).
2. **Stage 2 (decided, not built):** a sync script with an explicit publish allowlist manifest, a denylist that fails the sync even if a manifest names a file, synced files kept as plain `.md`, generated output git-ignored, a redaction pass that fails on a match and never prints the value. Default is deny; a document is published only when a reviewed PR adds it to the manifest. The classes of section 2 are the proposed input for that manifest: only **A**, **D** and **U** rows, and **P** after an article review, are candidates; **I** never.

Proposed additions to the stage 2 checks (for the content-pipeline PR, not made here because `.github/workflows/**` and the website scripts are outside this ticket's scope): a link check that every link from `site-content` to a repository path resolves on the link's branch (the script of section 7 is the shape), and the extra redaction patterns of section 3.2 (tilde paths, `founder-test/`, email shapes).

## 6. Acceptance criteria

| # | Criterion (CIB-85) | Status | Evidence |
|---|---|---|---|
| 1 | Preserve ADRs, experiments, benchmarks and history; canonical sources stay; the site exposes approved docs only, no forked copies | **PASS** (as audited) | No canonical file is changed or copied by this change (`git diff --stat` shows one added file). Section 4: the website links to canonical paths and carries no copy; the one linked document that policy excludes is recorded as finding F1 rather than accepted silently. The strict "approved docs only" reading is **NOT_VERIFIED** for F1 until the owner decides it. |
| 2 | Classify each doc: user, developer, public ADR, internal operational evidence, article candidate | **PASS for group and ADR level; NOT_VERIFIED per file** | Section 2 classifies every group under `docs/`, `benchmarks/` and `corpus/` and every ADR file. Classification of the roughly 40 operational files and the raw evidence tree is by group, not file by file, and by path and title, not full read. |
| 3 | Review every exposed item for secrets, local filesystem paths and private details; record the review | **NOT_VERIFIED** | Section 3 records an automated scan of the exposed and candidate sets (0 secret, 0 CI-pattern, 0 email matches; workstation paths in seven documents and a dead private-packet reference in two more, nine distinct documents; two of them, `runtime-capabilities.md` and ADR-0008, are linked from the website today) and reads of every scan hit. A line-by-line human read of the 38 site files and 33 linked documents was **not** done. The review is recorded; it is not complete. |
| 4 | Integration mechanism chosen, stable ADR ids and links preserved | **PASS** for the choice and the id and link rule (ADR-0015 section 4 confirmed, section 5 here); **DEFERRED** for the implementation | The sync script, manifest and checks are not built (ADR-0015 V6 and V7 remain NOT_RUN); no code change is made here. |
| - | Docusaurus build of the site | **NOT_RUN** | Not run for this docs-only ticket. |
| - | Live github.com, real devices, soft navigation, Python usages | **NOT_VERIFIED** | Unchanged from the 2026-12-08 reconciliation; not in this ticket. |

The ticket is **not** closed as fully passing by this change: criterion 3 is NOT_VERIFIED and criterion 4's implementation is DEFERRED to the content-pipeline PR, whose owner and trigger are the founder's decision on F1 and F4 and the start of ADR-0015 section 9 step 3.

## 7. Local checks run

All run in a clean worktree at the base revision plus this file, with no network, install or build.

| Check | Command (summary) | Result |
|---|---|---|
| Home path and credential scan | the exact `git grep -nIE` expression of the `ci.yml` step, over the whole tree | 0 matches (exit 1 from grep, the expected "none found") |
| Whitespace and conflict markers | `git diff --check` against the base | clean |
| JSON parse | not applicable: this change adds no JSON file | NOT_RUN (n/a) |
| Link existence | a short Python script (not committed) extracts every `github.com/<org>/<repo>/(blob\|tree)/<branch>/<path>` link from `apps/website/site-content` and tests that `<path>` exists in the worktree | 33 distinct paths, all exist. This does not prove the branch named in a link contains the path; for `mvp-1.0` and `mvp-1.1` links, ADR-0016 and 0017 were checked against `origin/mvp-1.0`, ADR-0018 against the worktree. |
| Docs lint | The repository has no Markdown lint or link-check step in `ci.yml` (steps are whitespace, home-path scan, JSON parse, Python and Node tests, Biome on code, typecheck, build) | n/a |
