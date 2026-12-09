# CIB-41 real-world compatibility rule (acceptance 1 and the definitions acceptance 2 will use)

Status: definitions plus criterion status. No accuracy, performance or browser measurement is run by this document.
Pinned list and selection rule: `CIB-41-COMPAT-CORPUS.md` and `cib41-compat-corpus.json` (merged, PR #381). Read-only repository metadata:
`cib41-compat-metadata.json` (this change). Gate numbers are those of MVP1, unchanged (ticket acceptance 2).

## 1. What "compatible" means

Compatibility is a property of one **query class on one shape**, judged against a labelled case, never a repository-wide yes/no. A repository
is a source of cases and of shapes (config layout, size); the verdict is reported per repository and per stratum, and the gates are decided on the pooled
cases of a stratum.

### 1.1 Outcomes of one query (mutually exclusive)

| Outcome | Definition |
|---|---|
| ANSWERED-CORRECT | The engine returns an answer and it matches the label. |
| ANSWERED-WRONG | The engine returns an answer and it does not match the label (wrong target, extra reference, wrong location). |
| ABSTAINED-SURFACED | The engine returns no answer and the user is told that and why (unsupported shape, partial index, limit reached). |
| ABSTAINED-SILENT | The engine returns no answer, or an empty or incomplete answer presented as complete, without telling the user. |

ABSTAINED-SURFACED is not a failure of precision or recall; it is reported in the abstention count. ABSTAINED-SILENT is treated as a
correctness failure (it is "silently wrong" in the ticket outcome), and so is ANSWERED-WRONG.

### 1.2 Behaviour tiers

| Tier | Behaviour | Per-case judgement |
|---|---|---|
| Definition | Go to definition of a symbol occurrence | Correct iff the returned target set equals a label target, or one of the label's recorded alternatives (`def_alternatives`). |
| Usages | Find references of a symbol | Per case: reported references are each true or false against the label; labelled static references are each found or missed. |
| Shape | Does the engine recognise the project shape the case lives in (monorepo, `extends`, `references`, `paths`, src layout) | ANSWERED-* if recognised; ABSTAINED-SURFACED if declared unsupported; anything else is a defect class of Definition/Usages above, found by the same cases. |

Only static cases are labelled (statically resolvable occurrences). Dynamic dispatch, computed property access and reflection are out of scope
and are neither passes nor failures; they are not counted in recall.

### 1.3 Pass and fail

Gates are unchanged from MVP1 and are not restated numerically beyond the ticket text:

- Definition precision >= 99%: ANSWERED-CORRECT / (ANSWERED-CORRECT + ANSWERED-WRONG) over definition queries.
- Reference precision >= 99%: true references / reported references.
- Reference recall >= 95%: found labelled static references / labelled static references.
- **Coverage** (answered / queries) and **abstention** (ABSTAINED-SURFACED / queries) are reported separately and are not gated against each
  other: high precision reached by abstaining on everything is reported as low coverage, never as PASS of coverage.
- ABSTAINED-SILENT is zero-tolerance for a shape the support envelope (`TS-PROJECT-SHAPE-SUPPORT.md`) lists as unsupported: any occurrence
  in a labelled case fails that stratum until fixed or surfaced.
- The statistical decision (confidence bounds, multiplicity, effective sample size) is the one of the Gate B protocol
  (`GATE-B-SAMPLING-PROTOCOL-V3.md`, section 3). This rule defines the outcomes counted; it does not choose a different test.
- A stratum or language with no assessable cases is **NOT_VERIFIED**, never PASS. A stratum with zero ANSWERED queries has an undefined
  precision and is reported NOT_VERIFIED.
- Labels on this corpus are agent-adjudicated and human-unverified (as for Gate B); results are "agreement with those labels".

### 1.4 Repository verdict (descriptive, not a gate)

| Verdict | Condition |
|---|---|
| COMPATIBLE | Every labelled case of the repository is ANSWERED-CORRECT or ABSTAINED-SURFACED, and the abstention rate is reported. |
| COMPATIBLE-WITH-ABSTENTION | As above and at least one detected shape is declared unsupported and surfaced to the user. |
| INCOMPATIBLE | At least one ANSWERED-WRONG or ABSTAINED-SILENT case. The cause is classified (shape, dependency, stub, other) and recorded, not averaged away. |

## 2. Independence from Gate B (no heldout reuse)

1. This corpus is **development-exposed** under `GATE-B-CORPUS-V2-PLAN.md` section 2.3: it may be used freely for compat work and analyzer
   changes, and its results are never evidence for a Gate B claim.
2. No Gate B heldout or partial-heldout repository, label, draw, packet or score may be used to tune, select, threshold or debug compat work. This change
   read repository **names** from committed Gate B files only to prove disjointness (section 4); no label, draw content or accuracy figure was read.
3. Compat repositories must never be drawn as Gate B heldout in any corpus version. Six are in the 1000-repository ranking
   (puppeteer 33, astro 65, TanStack/query 94, prisma 100 listed as `prisma/orm`, umi 513, TanStack/router 537) and must be skipped by any continuation walk; the recommendation to record all
   12 as dev-exposed with the Gate B owners stands (`CIB-41-COMPAT-CORPUS.md` 4a, not edited here).
4. Tuning on a compat repository is allowed only after its label set is frozen into a development partition; a held-back compat partition, if one is
   wanted for acceptance 2, must be drawn by the written rule before any analyzer change that looked at the repository. That draw is NOT_RUN.
5. Selection stays accuracy-blind: nothing about analyzer output on a repository may change membership. Replacement happens only by the hash rule
   (licence or SHA failure removes a repository and the next hash in its stratum replaces it).

## 3. Pinned list and metadata check (acceptance 1)

The 12 pins and the selection rule were merged in PR #381. This change adds a read-only metadata verification at `gh api` (2026-12-09;
details in `cib41-compat-metadata.json`; nothing cloned, downloaded as an archive or executed):

- All 12 pinned SHAs resolve to commits (re-compared for all 12 against the merged `cib41-compat-corpus.json`: 12/12 identical) (`GET /repos/{r}/commits/{sha}` returns the same SHA): SHA freshness is closed as PASS for existence. "Fresh" is not
  the aim: pins are frozen on purpose; commit dates range 2026-07-08 (ofetch) to 2026-12-06.
- Licence at the pinned SHA (`GET /repos/{r}/license?ref={sha}`): 9 MIT, 2 Apache-2.0 (prisma, puppeteer), 1 reported `NOASSERTION` (astro). Astro's
  `LICENSE` is MIT plus two quoted MIT notices for code from sveltejs/kit and vitejs/vite (read from the file at the pin through the contents API), so it is
  permissive; recorded with this note. No licence removes a repository.
- `prisma/prisma` is now served as `prisma/orm` (GitHub rename redirect); the pin is by SHA and unaffected. Name kept as in the committed list.
- No repository is archived, a fork or private.
- Size (default-branch head at retrieval, not at the pin) spans 1.5 MB (ofetch) to 1.65 GB (puppeteer). GitHub language bytes: 9 of 12 are >= 93% TypeScript (oclif, prisma, puppeteer, supabase-js, query, router, umi, ofetch, astro);
  `immer` (55% JavaScript), `svelte` (69% JavaScript, 23% Svelte) and `kit` (99% JavaScript, JSDoc-typed) are JavaScript-led and exercise `allowJs`/JSDoc paths, not TypeScript-only paths.
- **Python is not covered.** The ticket outcome names Python src layouts, namespace packages and `.pyi` stubs; the frozen pool is TypeScript only
  (tsconfig is a selection requirement). Extending the pool for Python needs a separate frozen research sample and the same hash rule. DEFERRED, not done here.

## 4. Disjointness check from Gate B (names only)

Method: for each pinned `owner/repo`, case-sensitive substring search of every `corpus/**/*.json` file (list of file names matched only; no content read or printed),
run on `origin/mvp-1.1` at `5f8a2190`; the search covered `corpus/**/*.json` and, in a follow-up, `prisma/orm` for the renamed repository. Non-JSON files naming pinned repos: `corpus/eligibility/TypeScript-batch1.log` (puppeteer) and `TypeScript-batch2.log` (TanStack/query, astro, prisma/orm), both eligibility logs, not heldout. `corpus/heldout-reuse-log.md` was checked by name only: none of the 12 names (nor `prisma/orm`) appear in it.

| Gate B artefact class | Files checked | Pinned repos found |
|---|---|---|
| Heldout (`corpus/heldout/**`, `frame-counts-*-heldout.json`, `heldout-draw-plan.json`) | all | none |
| Dev/heldout splits (`split-*.json`, `corpus/partial/split-v1.json`, `corpus/v2/partial-split*.json`) | all | none |
| v2 freeze2, continuation and queue (`corpus/v2/**`) | all except `partial-frame.v2.json` | none |
| v3 draft (`corpus/v3/**`) | all | none |
| `corpus/partial/frame-v1.json`, `frame-input-v1.json`, `corpus/v2/partial-frame.v2.json` | 3 | all 12, as **excluded** (not members) per the committed record |
| `corpus/candidates/ranking-TypeScript.json` | 1 | 6 (ranks in section 2.3; prisma as `prisma/orm`, rank 100) |
| `corpus/eligibility/TypeScript-batch1/2.json` | 2 | puppeteer (batch1); TanStack/query, astro, prisma as `prisma/orm` (batch2): eligibility candidates, not heldout members |

Result: **PASS (no pinned repository is a Gate B heldout, dev split, draw or queue member)** by this name check. The frame files and ranking are
the only places they appear, and the frame lists them as excluded. This is a name check, not a proof about the whole of Gate B: it holds for the
committed files at the revision above, and the executable guard `apps/extension/tests/cib41CompatCorpus.test.ts` re-checks a subset on every run (not run here).

## 5. Criterion status

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Pinned list of >= 10 real repos beyond MVP1 corpus, written rule before measurement | **PASS (metadata only) for the TypeScript pool** (12 repos); Python **DEFERRED** | List and rule: PR #381 (merged). Metadata, SHA existence and licence at pin: section 3 (`gh api`, 2026-12-09). Disjointness: section 4 (name grep, `5f8a2190`). Guard test not rerun here (NOT_RUN). |
| 2 | Accuracy gates re-measured on new strata | **NOT_RUN** | Needs labels and an engine run. Outcome definitions now fixed in section 1. |
| 3 | Per-repo support envelope, unsupported shapes surfaced | **NOT_VERIFIED** | `TS-PROJECT-SHAPE-SUPPORT.md` gaps G1-G11 unchanged; `references`/`composite`/`workspaces` and stub coverage per repo still unread. |
| 4 | Performance gates unchanged | **NOT_RUN** | Not measured. |
| 5 | Maintainability: typed, tested, no new untyped tooling | **PASS for this change** (docs and data only, no code); whole-ticket NOT_VERIFIED | |
| 6 | Independent review, real-browser verification | Review of this PR: pending; browser **NOT_RUN** | |

Other open items: Strata data gaps (references, composite, workspaces, stubs) NOT_VERIFIED; labelling of any compat site NOT_RUN.
