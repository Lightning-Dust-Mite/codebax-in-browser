# Version dependency DAG

Status: recorded 2026-12-08, amended 2026-12-10. The founder standing authorization of 2026-12-10 lets the coding agent create and manage the registered integration branches mvp-1.0, mvp-1.1, mvp-2.0, mvp-2.1 and mvp-3.0 (see section 4). This document itself authorizes no policy-file edit, tag, release, publication, deployment or post-release promotion. READY_FOR_RELEASE is **false** for every version and for the portfolio.

Jira ticket: CIB-156. The key named in the original work request (CIB-86) is live "[Website] Information architecture and navigation", a website ticket, so it was not used (see `TICKET-ID-VERIFICATION.md`); CIB-156 was created for this record.

## 1. Purpose and the one rule

Development, technical acceptance and release are three separate things, and each version has its own state (section 5). A single portfolio-wide state does not exist and must not be reported.

**Numeric order is not ancestry.** `mvp-2.1` does not descend from `mvp-2.0` merely because 2.1 > 2.0. Every version names the upstream it actually needs, by branch and exact commit (section 4). Each edge below says what kind of dependency it is, with the evidence.

Provenance of the decision: the founder decision "development ahead, sequential release" of 2026-12-08 is recorded in `CAMPAIGN_STATE.json` key `founder_decisions_2026_12_08` (outside this repository, in the coordinator's campaign workspace). No in-repo founder-decision record for it exists yet (NOT_VERIFIED that one will be added). Earlier convention: `VERSIONING-AND-RELEASE.md` (CIB-145, Done).

Evidence classes used below: JIRA (live issue read 2026-12-08, `fixVersions` as returned), DOC (a file in this repository), RECON (`founder-test/JIRA-RECONCILIATION-2026-12-08.md`, section "Next eligible tasks per version", in the coordinator workspace), NOT_VERIFIED (no source found; do not rely on it).

## 2. Machine-readable DAG

Edge kinds: `architectural` (code or contract the downstream builds on), `functional` (a capability the downstream reuses), `acceptance` (a gate or measurement compares against or re-runs the upstream's), `evidence` (research output consumed as input; no code ancestry). Only `architectural` edges can require a branch checkpoint.

```yaml
schema: 1
as_of: "2026-12-08"
ready_for_release: false          # portfolio: never a single state
policy_file_branches: [mvp-1.0, mvp-1.1, mvp-2.0, mvp-2.1, mvp-3.0]   # installed policy, five branches; untouched here
remote_branches_present: [main, mvp-1.0, mvp-1.1, mvp-2.0, mvp-2.1, mvp-3.0]   # git ls-remote 2026-12-10; mvp-1.1 from the mvp-1.0 checkpoint (PL-0001); mvp-2.0, mvp-2.1, mvp-3.0 from mvp-1.1@2cbeaf29 (PL-0029-BR, founder standing authorization 2026-12-10)
baseline_main: 5ff3d2b33175e8b7cf47d7da15bca154e7a60b29               # DOC VERSIONING-AND-RELEASE.md; origin/main unchanged 2026-12-08
mvp-1.0_head_at_authoring: bc853d875b8fd32a4184632ec9f9569519051377    # moves; record the SHA actually used at each sync

nodes:
  MVP0:
    kind: evidence_milestone        # no branch, no tag (DOC VERSIONING-AND-RELEASE.md, historical record)
    branch: null
    scope_remaining: [CIB-1, CIB-10, CIB-12, CIB-13, CIB-14, CIB-15, CIB-16, CIB-59, CIB-61, CIB-62, CIB-63, CIB-64, CIB-65, CIB-66, CIB-105, CIB-117]  # JIRA, Fix Version MVP 0.0 or [MVP0] prefix, not Done
    state: DEV_ACTIVE
  mvp-1.0:
    version: "1.0"
    kind: release_version
    state: DEV_ACTIVE
    source_branch: main
    source_checkpoint: "main@5ff3d2b33175e8b7cf47d7da15bca154e7a60b29"   # created 2026-12-07 at this commit (DOC)
    upstream_edges: []              # baseline only
    jira_acceptance: none_listed    # NOT_VERIFIED: no [MVP1.0] version-acceptance task found in the live reads
  mvp-1.1:
    version: "1.1"
    kind: release_version
    state: DEV_ACTIVE               # development entry only; READY_FOR_RELEASE false
    branch_exists: true
    source_branch: mvp-1.0
    source_checkpoint: "mvp-1.0@8a0f01559c547eee370d25b13690f40d916777d7"   # PL-0001; reviewed checkpoint, 2026-12-08; PR-head CI only, no push CI on mvp-1.0
    upstream_edges:
      - {from: mvp-1.0, kind: architectural, evidence: "CIB-44 DOM canary and CIB-41/42 harden the MVP1.0 adapter, indexer and store (JIRA summaries)"}
      - {from: mvp-1.0, kind: functional,    evidence: "CIB-125 reuses the Gate B method (CIB-23/58); CIB-126 extends golden journeys CIB-101 (JIRA, CIB-118 text)"}
      - {from: mvp-1.0, kind: acceptance,    evidence: "CIB-45 re-runs every MVP1.0 gate on the 1.1 candidate (JIRA CIB-45)"}
      - {from: MVP0,    kind: evidence,      evidence: "CIB-66 ADR-0008 (PROPOSED) -> CIB-106 -> CIB-53/152/108/68; CIB-61/62/63 feasibility (RECON, DOC ADR-0008)"}
    jira_acceptance: CIB-45
  mvp-1.2:
    version: "1.2"
    kind: release_version
    state: CANDIDATE                # candidate, not approved
    branch_exists: false
    in_policy_file: false
    source_branch: mvp-1.1
    source_checkpoint: NOT_SET
    upstream_edges:
      - {from: mvp-1.1, kind: architectural, evidence: "CIB-60 entry: MVP 1.1 released AND CIB-59 accepted (JIRA CIB-60)"}
      - {from: MVP0,    kind: evidence,      evidence: "CIB-59 feasibility epic (In Progress) must be accepted (JIRA CIB-60)"}
    entry_condition_verbatim: "Entry: MVP 1.1 released AND the mobile feasibility epic accepted with evidence."   # JIRA CIB-60; preserved, not relaxed
    jira_acceptance: none_listed    # CIB-72 (mobile budgets, real-device validation) is the release gate named in CIB-60
  mvp-2.0:
    version: "2.0"
    kind: release_version
    state: DEV_ACTIVE               # development entry only; READY_FOR_RELEASE false
    branch_exists: true
    source_branch: mvp-1.1          # created 2026-12-10, see PROPAGATION-LEDGER PL-0029-BR; superseded earlier PROPOSED value
    source_checkpoint: "mvp-1.1@2cbeaf29ae4b22d5c6575fbaf1b0c8e9d3edde9e"
    upstream_edges:
      - {from: mvp-1.0, kind: acceptance,    evidence: "CIB-46 entry criterion: the MVP1 gates and the CIB-20 results show where the browser path falls short (JIRA CIB-46)"}
      - {from: mvp-1.1, kind: acceptance,    evidence: "CIB-46 item 5 and CIB-49: idle browser footprint must not grow versus MVP1.1 (JIRA)"}
      - {from: mvp-1.1, kind: architectural, evidence: "CIB-115 bridge interoperability across browsers needs the 1.1 browser lanes; CIB-122/124 reuse the 1.1 registry (CIB-120) -- NOT_VERIFIED, inferred from summaries"}
    jira_acceptance: CIB-49
  mvp-2.1:
    version: "2.1"
    kind: release_version
    state: DEV_ACTIVE               # development entry only; READY_FOR_RELEASE false
    branch_exists: true
    source_branch: mvp-1.1          # created 2026-12-10, see PROPAGATION-LEDGER PL-0029-BR; superseded earlier PROPOSED value
    source_checkpoint: "mvp-1.1@2cbeaf29ae4b22d5c6575fbaf1b0c8e9d3edde9e"
    upstream_edges:
      - {from: mvp-1.0, kind: acceptance, evidence: "RECON: CIB-50 PR diff design 'after MVP1.0 gates'; CIB-50 wrong-snapshot = 0 same as MVP1"}
      - {from: mvp-1.0, kind: functional, evidence: "CIB-51: base and head fetched only via approved read paths; accuracy gates re-measured (JIRA)"}
      - {from: mvp-1.1, kind: architectural, evidence: "CIB-116 cross-browser PR parity needs the 1.1 browser lanes -- NOT_VERIFIED"}
      - {from: mvp-2.0, kind: none,       evidence: "no source ties 2.1 to the native companion; do not infer ancestry from 2.0 < 2.1"}
    jira_acceptance: CIB-51
  mvp-3.0:
    version: "3.0"
    kind: release_version
    state: DEV_ACTIVE               # development entry only; READY_FOR_RELEASE false
    branch_exists: true
    source_branch: mvp-1.1          # created 2026-12-10, see PROPAGATION-LEDGER PL-0029-BR; superseded earlier PROPOSED value
    source_checkpoint: "mvp-1.1@2cbeaf29ae4b22d5c6575fbaf1b0c8e9d3edde9e"
    upstream_edges:
      - {from: mvp-1.0, kind: architectural, evidence: "CIB-52: fail-closed adapter contract shared with the GitHub adapter (JIRA)"}
      - {from: mvp-1.1, kind: architectural, evidence: "CIB-113/114 secondary browsers extend the cross-browser lanes (JIRA summaries) -- NOT_VERIFIED"}
    jira_acceptance: CIB-54
    open_discrepancy: "CIB-9 description still lists Firefox/Safari/touch under 3.0; live CIB-53/108/152 put Firefox desktop and Safari macOS in 1.1 and touch in 1.2. Not resolved here."
  language_candidates:              # CIB-118 epic; CIB-142 creates Goal and real Fix Versions (To Do)
    state: CANDIDATE
    branch_exists: false
    in_policy_file: false
    fix_versions_live: none         # JIRA 2026-12-08: fixVersions empty on CIB-127..141
    slots:
      MVP1.3: {tasks: [CIB-127, CIB-128], upstream: [{from: mvp-1.0, kind: architectural, evidence: "CIB-118: uses the existing TS engine; mobile is not a technical prerequisite"}], note: "release placement relative to 1.2/2.0 NOT_VERIFIED"}
      MVP2.2: {tasks: [CIB-129, CIB-130], upstream: [{from: mvp-2.0, kind: architectural, evidence: "CIB-118: 'MVP2.0 portable index/native provider foundation'; CIB-122/123/124"}]}
      MVP2.3: {tasks: [CIB-131, CIB-132, CIB-133], upstream: [{from: mvp-2.0, kind: architectural, evidence: "CIB-118 as above"}]}
      MVP2.4: {tasks: [CIB-134, CIB-135], upstream: [{from: mvp-2.0, kind: architectural, evidence: "CIB-118 as above"}]}
      MVP3.x: {tasks: [CIB-136, CIB-137, CIB-138, CIB-139, CIB-140, CIB-141], upstream: [{from: mvp-2.0, kind: architectural, evidence: "CIB-118 as above"}], note: "precise version names chosen by CIB-142"}
    foundations_in_mvp-1.1: [CIB-119, CIB-120, CIB-121, CIB-125, CIB-126]
  cross_browser_lanes:              # CIB-104 epic: a lane is not a branch; its tasks ride the version that owns them
    CIB-104_lanes:
      chromium_family: {version: mvp-1.0, tasks: [CIB-107, CIB-109]}
      firefox_desktop_safari_macos: {version: mvp-1.1, tasks: [CIB-53, CIB-152, CIB-108, CIB-68, CIB-110, CIB-111], needs: [CIB-106]}
      mobile_browsers: {version: mvp-1.2, state: CANDIDATE, tasks: [CIB-112, CIB-69, CIB-70, CIB-71, CIB-72]}
      native_bridge_interop: {version: mvp-2.0, tasks: [CIB-115]}
      pr_navigation_parity: {version: mvp-2.1, tasks: [CIB-116]}
      secondary_experimental: {version: mvp-3.0, tasks: [CIB-113, CIB-114]}
  website_blog:
    tasks: [CIB-84, CIB-85, CIB-86, CIB-87, CIB-88, CIB-100, CIB-146, CIB-148, CIB-149, CIB-150, CIB-151]   # CIB-86 is the live Website IA ticket
    release_gate: independent_of_extension_release_gates   # JIRA CIB-87 summary; RECON "non-blocking"
    own_branch: NOT_VERIFIED
  saas_mvp-4.0:
    state: PARKED                   # no tasks, no branch, no policy entry (JIRA CIB-9, CIB-118)
```

## 3. Per-version prose and evidence

### MVP0 (remaining evidence work)
A historical evidence milestone with no branch and no tag (`VERSIONING-AND-RELEASE.md`). Its open items matter because they are inputs to later versions: CIB-66 (ADR-0008 browser adapters and index-provider seam, PROPOSED, nothing run on Firefox, Safari or a phone) feeds CIB-106 and the 1.1 browser lane; CIB-59 (mobile feasibility, In Progress) is the named entry evidence for the conditional 1.2. Blocked per RECON: Xcode decision (CIB-61) is OPEN. These are `evidence` edges only; no code ancestry.

### 1.0
The active critical path (RECON). Remaining work includes CIB-19 cold-click (measured path FAIL, 146 ms against a 100 ms target, RECON), the Gate B corpus (CIB-23, CIB-58, CIB-153), TypeScript and Python indexers (CIB-28, CIB-29; the Python engine dependency decision is OPEN, RECON), find-usages journey (CIB-31), and the golden-journey and Chromium lanes (CIB-103, CIB-107, CIB-109). Technical acceptance for 1.0 is NOT_VERIFIED: no `[MVP1.0]` acceptance task was found in the live reads. 1.0 is the baseline every other version builds on.

### 1.1
Functional dependency on 1.0 is real, not numeric: the Gate B method (CIB-23/58) is reused by CIB-125, golden journeys (CIB-101) by CIB-126, and the existing implementation is audited by CIB-120. Browser work additionally needs the shared WXT build contract CIB-106 (depends on CIB-34, Done, and the CIB-66 ADR; RECON). CIB-45 re-runs every gate on the 1.1 candidate, so 1.1 acceptance cannot pass before 1.0 acceptance evidence exists.

### 1.2 (conditional candidate, not approved)
Fix Version "MVP 1.2 (candidate)". The CIB-60 entry condition is preserved verbatim: "MVP 1.1 released AND the mobile feasibility epic accepted with evidence". The 2026-12-08 decision does not say whether this is a development-entry or release-entry condition. Until the founder says otherwise it is treated as the stricter reading (blocks development entry as well) and 1.2 stays out of the policy file (DOC; the policy file lists exactly five branches).

### 2.0
CIB-46 is explicitly evidence-gated: entry criterion (4) says the MVP1 gates and the CIB-20 results must show where the browser path falls short, and item 5 requires idle browser footprint not to grow versus MVP1.1. That is an acceptance comparison against 1.1, not proof that 2.0 must descend from 1.1; the source branch above is a proposal pending founder confirmation. CIB-46 development entry stays evidence-gated.

### 2.1
RECON places CIB-50 (PR diff mapping design) and CIB-51 "after MVP1.0 gates". No source ties 2.1 to 2.0 (native companion). The ancestry that 2.1 needs is therefore recorded as `mvp-1.0`, with `mvp-1.1` NOT_VERIFIED for the cross-browser parity task CIB-116. Wrong-snapshot navigation = 0 stays release-blocking (CIB-50).

### 3.0
CIB-52 requires an adapter contract shared with the GitHub adapter, i.e. the 1.0 adapter. Other edges are NOT_VERIFIED. Live Fix Versions exist for MVP 2.1 and MVP 3.0 (on CIB-116, CIB-113, CIB-114); ids are not recorded here.

### Language candidates (CIB-118, CIB-127 to CIB-141)
Candidate milestones, "not unconditional release promises" (CIB-118). Each language ships independently after its own gates. 1.3 uses the existing TypeScript engine; 2.2 and later rely on the 2.0 portable index and native provider foundation. No real Fix Versions or Goal exist yet (CIB-142, To Do), so no branches, policy entries or SHAs are defined. `CIB-142` is also the owner of the Jira identifier reconciliation for the PR-to-ticket collisions.

### Cross-browser lanes
Lanes are cross-cutting: their tasks belong to the version in the YAML. Firefox desktop MV3 (CIB-152, CIB-53) and Safari macOS (CIB-108, CIB-68) are 1.1 tasks in live Jira; ADR-0008 documents the unmeasured platform risks (no `offscreen` on Firefox; Safari `offscreen` UNKNOWN).

### Website and blog
Independent of extension release gates (CIB-87 summary; RECON "non-blocking"). Whether the website needs its own branch or stays on the version branch in use is NOT_VERIFIED. CIB-150 is a preview source "not for merge". Website CI workflow adoption is a protected-path owner action (RECON).

### SaaS (MVP4.0)
Deferred. No tasks, no branch, no policy entry, no spend. Not a node with any edges.

## 4. Source branch and upstream checkpoint rule

**Standing authorization (founder, 2026-12-10).** The coding agent may create and manage exactly the registered integration branches `mvp-1.0`, `mvp-1.1`, `mvp-2.0`, `mvp-2.1`, `mvp-3.0`. It selects the reviewed upstream checkpoint from the actual architectural and functional dependencies, and records upstream branch, exact SHA, review and CI evidence, Jira identity and creation date in `PROPAGATION-LEDGER.md`. Development-entry conditions stay separate from release-entry conditions. MVP 1.2 and other unapproved candidates stay conditional (not creatable), managed SaaS stays deferred, and the authorization covers no tag, publication, deployment or post-release promotion.

Each version records, once, **exactly one source branch** and the **exact upstream commit** it was cut from, and re-records every later sync.

1. **Source branch** is the actual required upstream per the edges above, not the previous number. If edges point to several upstreams, the most downstream required one is the source and the others are brought in by sync (section 7).
2. **Checkpoint** is a commit SHA on the upstream branch, written as `<branch>@<40-hex sha>`. A **reviewed checkpoint** is allowed before the upstream is released: the upstream head at a moment when its exact-head independent review and CI are recorded as passing for that SHA. Development of the downstream may proceed on it; **release of the downstream may not** (section 6).
3. The founder creates the branch and lists it in the policy file (owner action, outside the PR it unblocks). Exception on record: `mvp-1.1` was created by the coding agent under the founder's explicit dev-ahead authorization (PL-0001); the policy file already listed it. The creation record states: downstream branch, upstream branch, upstream SHA, review/CI evidence for that SHA, Jira ticket, date. That record is a row in `PROPAGATION-LEDGER.md` (kind `checkpoint`).
4. A checkpoint is never a moving ref. "mvp-1.0 head" is not a checkpoint; `mvp-1.0@<sha>` is.
5. Required policy-file state: branches `mvp-1.1`, `mvp-2.0`, `mvp-2.1`, `mvp-3.0` are already listed (inert until created). If this DAG implies a branch not listed, the need is documented, not applied: **`mvp-1.2`** (only after the CIB-60 entry is met) and the language versions (only after CIB-142 creates real Fix Versions). Policy-file edits are owner-run; this change does not touch the file.

Version branch names that cannot coexist with working-branch prefixes follow the existing naming rule in `VERSIONING-AND-RELEASE.md`.

## 5. Version readiness states

Per version, never per portfolio. A version is in exactly one state.

| State | Meaning |
|---|---|
| `NOT_STARTED` | No branch. Roadmap exists. |
| `CANDIDATE` | Proposed, not approved by the founder (1.2 and language versions). Cannot enter development. |
| `DEV_ELIGIBLE` | Development-entry conditions (section 6) all met; branch may be created by the founder. |
| `DEV_ACTIVE` | Branch exists and takes reviewed PRs. |
| `BLOCKED` | A named dependency blocks all remaining scope (record it and the independent work still running). |
| `TECH_READY` | Every applicable acceptance gate PASS with evidence on the exact candidate commit; independent QA done. This is the technical READY_FOR_RELEASE condition and is not reached for any version today. |
| `AWAITING_FOUNDER_ACCEPTANCE` | TECH_READY and presented for founder testing/acceptance. Development of downstream versions does not wait for this state. |
| `RELEASE_APPROVED` | Founder release GO recorded. |
| `RELEASED` | Tag and GitHub Release created and verified (checklist in `VERSIONING-AND-RELEASE.md`). |
| `MERGED_BACK` | Version branch merged into `main` after verified release. |
| `PARKED` | Deliberately deferred (SaaS 4.0). |

Current (as of 2026-12-10; the 2026-12-08 reading is kept as a historical note below; from the sources above): MVP0 `DEV_ACTIVE`; 1.0 `DEV_ACTIVE`; 1.1 `DEV_ACTIVE` (branch created by the coding agent, not the founder, under the founder's explicit dev-ahead authorization, from the PL-0001 checkpoint `mvp-1.0@8a0f01559c547eee370d25b13690f40d916777d7`: a recorded exception to sections 4.3 and 6.3; development entry only, not released); 2.0, 2.1, 3.0 `DEV_ACTIVE` (branches `mvp-2.0`, `mvp-2.1`, `mvp-3.0` created 2026-12-10 from `mvp-1.1@2cbeaf29ae4b22d5c6575fbaf1b0c8e9d3edde9e` under the founder standing authorization of 2026-12-10, PROPAGATION-LEDGER PL-0029-BR, recorded by PR #457; development entry only, not released; historical note: as of 2026-12-08 these three were `NOT_STARTED` with no branch); 1.2 and the language versions `CANDIDATE`; 4.0 `PARKED`. No version is `TECH_READY`. Portfolio `READY_FOR_RELEASE` is false.

## 6. Development-entry versus release-entry conditions

These are different gates and must not be conflated. Development may run ahead of an unreleased upstream; release may not.

### Development entry (may open `DEV_ACTIVE` before the upstream is released)
All of:
1. Roadmap approval exists for the version (not for candidates, until approved).
2. The upstream required per section 3 has a **reviewed checkpoint**: recorded `branch@sha`, exact-head independent review and CI evidence for that SHA.
3. Founder creates the branch from that checkpoint and the policy file lists it (owner-run). The branch is not created by an agent, except under an explicit founder authorization recorded in the ledger (PL-0001 is the only such exception).
4. Version-specific entry evidence from Jira is met, kept verbatim as conditional approvals:
   - 1.2: the CIB-60 text above (stricter reading until clarified).
   - 2.0: CIB-46 criterion (4), MVP1 gates and CIB-20 results show where the browser path falls short.
   - Language versions: real Fix Versions exist (CIB-142) and the CIB-118 evidence gates for the language.
5. Resources: heavy work follows resource admission; this is not a version gate.

Not required for development entry: upstream technical acceptance, founder testing, founder release GO, upstream release.

### Release entry (the only way to `RELEASE_APPROVED` then `RELEASED`)
All of:
1. Strictly sequential: every version earlier in the **release order** is `RELEASED` and verified. Release order follows the roadmap sequence 1.0, 1.1, (1.2 if approved), 2.0, 2.1, 3.0; the position of the language versions (1.3, 2.2 to 2.4, 3.x) is NOT_VERIFIED and set by CIB-142.
2. The release candidate contains the released upstream's final commit: the downstream has synced from the upstream's **released** commit (not just the reviewed checkpoint), the sync is recorded in the ledger, and the revalidation list of section 7.5 passes on the exact candidate.
3. The version's acceptance task passes every gate with evidence (1.1: CIB-45; 2.0: CIB-49; 2.1: CIB-51; 3.0: CIB-54). READY_FOR_RELEASE only when every applicable gate is PASS; a gate that is NOT_VERIFIED blocks.
4. Founder release GO (separate authorization), then the release-correspondence checklist of `VERSIONING-AND-RELEASE.md`, then merge-back.

Release-first, merge-back-second is unchanged.

## 7. Upstream synchronisation and maintenance propagation

### 7.1 Principles
- The workflow today is **merge commits**. Squash adoption is a future shared mechanism owned by the "New Config Common" project (shared squash-aware gate, runner and verification). This repository does not invent a competing mechanism and does not disable merge commits; the mechanism is adopted automatically once verified (NOT_VERIFIED as of 2026-12-08).
- Propagation is **downward only**: reviewed upstream work flows to downstream versions. Unfinished downstream work is never propagated upward.
- No force-push on any shared branch (version branches, sync branches under review). Corrections are new commits.

### 7.2 Sync procedure (controlled, traceable merges)
1. Pick the exact upstream commit `U` to bring in (a reviewed checkpoint of the upstream branch, with its review and CI evidence).
2. Create a working branch from the downstream head (never from `main`), merge `U` by SHA into it with a merge commit, and open a PR into the downstream version branch. The PR body records: upstream branch, `U`, downstream head before, the Jira key, the divergence report (7.3), and the revalidation results (7.5).
3. The usual exact-head independent review, CI and merge gate apply. Whether the owner gate accepts a PR whose head is a sync working branch is expected to work (the gate only refuses a listed version branch as the head of a PR into `main`, `FUTURE_VERSION_INTO_MAIN`), but a sync PR into a non-default version base has **not** been exercised: NOT_VERIFIED. Do not use a version branch itself as the PR head.
4. Working-branch naming for sync is NOT_SET (the prefix rule and the type table in the owner config have no `sync` type). Open point for the owner.
5. After the merge, write the ledger rows (`PROPAGATION-LEDGER.md`): checkpoint and sync, with the new upstream `branch@sha` recorded for that downstream.

### 7.3 Divergence and conflict detection
Before every sync and at least once per upstream release or fix:
- `git fetch`, then `git merge-base --is-ancestor <recorded U> <upstream head>` and `git log --oneline <recorded U>..<upstream head>`: what the downstream does not have yet.
- `git merge-tree --write-tree <downstream head> <U>` (or a trial merge in a throwaway worktree) to list conflicts without touching any shared branch.
- Report: upstream commits not in downstream, files conflicting, downstream-only commits touching the same files.
- A conflict is resolved by the downstream owner in the sync branch with a reviewed resolution commit; never by rewriting upstream or downstream history.

### 7.4 Propagating a fix or maintenance change
- A fix is made **once**, on the lowest version that needs it (normally the earliest affected upstream), reviewed and merged there, then flows down by sync. Fixing the same defect independently on several versions is avoided.
- Cherry-picks are the exception, for a fix that must reach a downstream before a full sync is acceptable. Use `git cherry-pick -x` so provenance is in the commit message, and record both commits in the ledger. A cherry-pick is never a substitute for the later sync; the later merge must reconcile it cleanly.
- Never cherry-pick or merge downstream-only or unfinished work into an upstream branch.
- Never merge a version branch into `main` outside the release step.

### 7.5 Revalidation list after a sync (all on the exact merged head)
1. Full regression suite and the required CI checks on the PR head.
2. Golden user journeys (CIB-101 / ADR-0017, PROPOSED), including the real installed-extension lane where it exists.
3. Wrong-commit and wrong-snapshot negative tests (release-blocking).
4. Refresh the exact-head independent review and CI after any new commit; evidence from an earlier head is not reused for a new head.
5. For a sync of a new upstream release: re-check the downstream's version-specific gates that the upstream change can affect (budgets, security gates).
6. Update the ledger and the downstream's recorded upstream checkpoint.

### 7.6 Squash adoption (future, applies after the shared mechanism is verified)
After adoption, one squash commit on the upstream is the propagation unit: PRs are prepared as one coherent logical change, propagation uses `cherry-pick -x` of that squash commit, and stacked PRs are reconciled after the parent squash (see `PROPAGATION-LEDGER.md`). Until then none of this applies. The merge-back of a version branch into `main` remains a **merge commit** until a founder decision says otherwise; this document does not change it.

## 8. What this document does not do
- No branch created, no policy-file edit, no Jira write, no tag or release.
- No SHA is written for a branch that does not exist; those are `NOT_SET`.
- No claim is made about acceptance of any version; every acceptance state is NOT_VERIFIED unless a source above says otherwise.
