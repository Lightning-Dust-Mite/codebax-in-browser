# Versioning and release convention (CIB-86)

Status: convention recorded 2026-12-07. This is not authorization to tag, publish or deploy anything: each of those keeps its own founder approval.

The convention is the owner's "Development-Ahead / Sequential Release" workflow (`coding-agent-environment/docs/OWNER-MERGE-WORKFLOW.md`, section "Version integration branches"). This page applies it to this repository.

**Development may run ahead; release is strictly sequential (founder decision 2026-12-08).** Which version needs which upstream is recorded in `VERSION-DAG.md` (numeric order is not ancestry), and every sync or cherry-pick between versions is recorded in `PROPAGATION-LEDGER.md`. Where this page and the DAG differ on how a version is cut or when it may start, the DAG's development-entry and release-entry sections apply; the release-first, merge-back-second lifecycle below is unchanged. The decision itself is recorded in the coordinator's `CAMPAIGN_STATE.json` (`founder_decisions_2026_12_08`), outside this repository.

## Lifecycle: release first, merge back second
1. Create a dedicated version branch (for example `mvp-1.0`) from the base (see "Branching the next version").
2. Feature and fix branches start from the version branch.
3. Reviewed feature and fix PRs merge into the version branch, not into `main`.
4. All implementation, integration, regression testing and release acceptance happen on the version branch.
5. With the founder's explicit release GO, the Git tag and GitHub Release are created from the accepted commit on the version branch.
6. Verify the release and its artifacts (checklist below).
7. Only after a verified release, merge the version branch into `main` (merge commit, no squash).

Rules that follow:
- Never merge an unfinished version into `main`.
- Commits of different versions stay isolated: a version branch holds only its own version's work.
- Release artifacts, version metadata, changelog and the Docusaurus docs must all correspond to the exact released commit.

## Who decides what
Convention (not enforced by the gate): a version branch is created by the founder or, under the founder standing authorization of 2026-12-10, by the coding agent for the exact registered branches `mvp-1.0`, `mvp-1.1`, `mvp-2.0`, `mvp-2.1`, `mvp-3.0` only (candidates such as `mvp-1.2` excluded; tag, publication, deployment and post-release promotion not covered). It is cut from the upstream branch the version actually depends on (`VERSION-DAG.md`), at a recorded, reviewed checkpoint (`branch@sha`). The checkpoint may be a reviewed commit of an upstream that is not yet released; the previous version's acceptance and release are release-entry conditions, not development-entry conditions.

| Decision | Owner |
|---|---|
| Creating a registered version branch (`mvp-1.0` to `mvp-3.0`, five names) | Coding agent under the founder standing authorization of 2026-12-10, recorded in `PROPAGATION-LEDGER.md` |
| Adding a branch to the version-branch policy file, or creating any unregistered version branch (for example `mvp-1.2`) | Founder (recorded outside the PR it unblocks) |
| Merging an eligible feature PR into a listed version branch | Main coordinator, after the usual exact-head independent review and gate |
| Release GO, tag name, GitHub Release | Founder |
| Merging the version branch into `main` | Release step with its own founder GO |
| Jira Fix Version marked released | After the release is verified |

## Merge gate behaviour
`scripts/owner-merge-gate.py` (in `coding-agent-environment`) enforces this:
- `main` is the protected cumulative release baseline.
- A PR is accepted only against `main` or a non-default base listed in `~/.config/coding-agent-environment/local/version-branches.json`. That file lives outside any product repo; adding an entry is a founder decision.
- A PR whose head is a listed version branch (or starts with a listed `future_head_prefixes` entry, a literal startswith match) and whose base is `main` is refused with `FUTURE_VERSION_INTO_MAIN`.
- Names that cannot be listed (environment words) are defined in `OWNER-MERGE-WORKFLOW.md`, not here.
- Known limit: `FUTURE_VERSION_INTO_MAIN` checks head branch names, not commit ancestry. The exact-head independent review must check that no future-version commits are included.
- The merge-back of a version branch into `main` runs OUTSIDE this gate (the gate refuses it with `FUTURE_VERSION_INTO_MAIN` by design). It needs its own founder GO, is a merge commit (no squash), and is never self-approved by an agent.

## Branching and naming
Working branches keep the format `<phase>/<ticket>/<type>/<summary>`, but their base is the version branch, and PRs target it. The phase prefix must differ from the version-branch name: git cannot hold both `mvp-1.0` and `mvp-1.0/...`. So for MVP 1.0, PRs target `mvp-1.0` and working branches are `mvp1/<ticket>/<type>/<summary>`.

One policy scheme: each version branch is listed under `branches` in the policy file BEFORE PRs target it. `future_head_prefixes` is a literal startswith match, only useful for working-branch names that differ from the version-branch name; a prefix such as `mvp-1.1/` cannot coexist with a branch named `mvp-1.1`.

Next versions are cut from the upstream version branch named in `VERSION-DAG.md` at a reviewed checkpoint (or from its release tag once released), never from a `main` that holds unreleased work (convention). Numeric order is not ancestry: for example `mvp-2.1` is not assumed to descend from `mvp-2.0`.

## Historical deviation and reconciliation record
Before 2026-12-07 about 200 PRs (the MVP 0.0 evidence and the MVP 1.0 development, including the developer-preview work) were merged directly into `main`. No tags or GitHub Releases exist, the package version is `0.0.0`, and the Jira Fix Versions MVP 0.0 (10359), MVP 1.0 (10360), MVP 1.1 (10361), MVP 2.0 (10362) and the MVP 1.2 candidate (10365) are all unreleased.

Reconciliation (no history rewrite, no revert, no force-push):
- `main` at `5ff3d2b33175e8b7cf47d7da15bca154e7a60b29` is recorded as the "unreleased baseline". It already contains the MVP 0.0 evidence and the MVP 1.0 work merged so far.
- `mvp-1.0` was created on 2026-12-07 at that exact commit.
- No further MVP 1.0 work goes to `main`.
- At the founder's release GO, the tag and GitHub Release are cut from the accepted `mvp-1.0` commit, and then `mvp-1.0` is merged back into `main` (merge commit).
- MVP 0.0 is a historical evidence milestone. No retrospective MVP 0.0 tag is created unless its exact accepted historical commit AND its acceptance evidence can be established.

Open PRs at that time: #276 and #236 were retargeted to `mvp-1.0`; #257, #259, #261, #264 and #270 stack on the #236 branch; #218 and #227 are measurement-only drafts that never merge. Merge order and the review and gate procedure are unchanged.

## Naming: two identities (founder decision 2026-12-07)
MVP milestone identity and SemVer software-release identity are separate:
- Milestone: branch `mvp-1.0` with milestone tag `mvp-1.0`; branch `mvp-1.1` with tag `mvp-1.1`.
- Software release: branch `v0.0.1` with SemVer release tag `v0.0.1`.
- The mapping between a milestone and a SemVer number is not decided here; the founder assigns it if any.
- Which identity an item carries: the milestone tag sits on the accepted version-branch commit; SemVer goes in package and manifest versions, the CHANGELOG and the release notes, once assigned.

This is a naming decision only. Tags and GitHub Releases still need the founder's separate release GO: release first, merge back second.

Ref ambiguity: a tag and a branch with the same name (`mvp-1.0`) are legal in git but ambiguous for plain `git checkout mvp-1.0` or `git push origin mvp-1.0`. Use fully qualified refs (`refs/tags/mvp-1.0`, `refs/heads/mvp-1.0`) in release commands and scripts, and give `gh release create` the explicit tag.

## Release correspondence checklist
All items refer to the exact commit sha being released:
- [ ] SemVer identity (once the founder assigns it): versions in `apps/extension` (manifest and `package.json`) and the root `package.json`, the `CHANGELOG` entry and the release notes all carry it.
- [ ] Artifact checksums (sha256) are recorded against the commit sha.
- [ ] The Docusaurus site is built from that exact commit and shows that version.
- [ ] The milestone tag points at the accepted commit on the version branch, and the GitHub Release (created with the explicit tag) lists the artifacts.
- [ ] Release and artifacts verified (download, checksum, install) before the next step.
- [ ] Jira Fix Version marked released only after that verification.
- [ ] Merge-back PR from the version branch into `main` merged (merge commit), and `main` contains the tag commit (`git merge-base --is-ancestor <tag> origin/main`).

## What the owner policy supports, and six authorization categories
Policy support today: an explicit, repository-scoped list of exact branch names. No wildcards, and no per-version prerequisites, status or expiry. Listing a branch that does not exist yet is allowed and inert, because the gate evaluates only the PR base. Prerequisites are by convention: a version branch is created only after its development-entry conditions are met (`VERSION-DAG.md`, section 6: a reviewed upstream checkpoint and the version's Jira entry conditions), so an early listing cannot receive PRs. Release of a version additionally needs every earlier version in the release order to be released (release-entry conditions in the same section).

Six separate authorizations; none implies another:
1. Roadmap approval: founder, once. Advance roadmap approval is never permission to publish an unfinished version.
2. Version-development eligibility: the branch is listed in the policy file.
3. Routine feature PR merges into the version branch: the owner-merge gate (independent exact-head review, CI, class rules).
4. Version acceptance: all acceptance gates pass on the version branch, with evidence.
5. Formal release authorization: founder GO for the tag(s) and GitHub Release.
6. Post-release merge-back into `main`: founder GO, outside the gate, merge commit, only after the release is verified.

A shared-config improvement (optional `requires_tag` / `status` fields) was proposed to the config owner; this convention does not need it.

## Development ahead, sequential release (reconciliation 2026-12-08)
- Development, technical acceptance and release are separate. Development of a later version does not wait for founder testing or a release GO of an earlier one.
- Development entry needs a recorded reviewed upstream checkpoint (`branch@sha`) and the version's own Jira entry conditions. Release entry needs every earlier version released, the released upstream commit synced into the candidate, every acceptance gate PASS, and the founder's release GO.
- Release first, merge-back second, is unchanged. The merge-back of a version branch into `main` stays a merge commit with its own founder GO. A future shared squash mechanism (owned by New Config Common, NOT_VERIFIED) does not change this rule unless a later founder decision says so.
- Readiness is per version (`VERSION-DAG.md`, section 5). A merged PR, a passing test batch or a handoff is not a release state, and no portfolio-wide READY_FOR_RELEASE exists. READY_FOR_RELEASE is false today.
- Syncs are controlled merge commits from a recorded upstream SHA, never force-pushes, and never move unfinished downstream work upward (`VERSION-DAG.md`, section 7).
- Policy file: unchanged (five branches). The DAG documents a possible need for `mvp-1.2` (only after the CIB-60 entry is met) and for language-version branches (only after CIB-142 creates real Fix Versions); policy-file edits are owner-run.

## Open founder decisions
1. The SemVer number mapping for a milestone, if any.
2. Policy file: the founder installs ONE consolidated, explicit entry once, via the supported owner procedure (sha256 `e3fd5fcc717d8c70717cc62aa679df52fe400875cf17e9d7fd8461ee30f0f8ac`, 316 bytes). For `Lightning-Dust-Mite/codebax-in-browser`: `branches` = `mvp-1.0` (1.0), `mvp-1.1` (1.1), `mvp-2.0` (2.0), `mvp-2.1` (2.1), `mvp-3.0` (3.0); `future_head_prefixes` = []. Deliberately not listed: `mvp-1.2` (candidate; entry: MVP 1.1 released and mobile feasibility evidence accepted; adding it later is one line) and `mvp-4.0` (managed cloud, parked).

## Checking that the merge gate really accepts the version branches (CIB-145)

The gate refuses every non-default base unless the owner policy file `~/.config/coding-agent-environment/local/version-branches.json`
lists it, so a missing or partial file silently stops all merges into `mvp-*` branches. From a clone of this repository:

```
python3 tools/merge-policy/check_version_policy.py
```

It loads the installed file with the gate's own loader (same ownership, mode and schema rules), then checks that exactly `mvp-1.0`,
`mvp-1.1`, `mvp-2.0`, `mvp-2.1` and `mvp-3.0` are registered and that no default or deployment branch is. Exit 0 registered, 1 missing,
invalid, unsafe or incomplete, 2 gate loader not found (NOT_VERIFIED). It only reads. The tests (`python3 -m unittest` in
`tools/merge-policy`) cover an approved registration, a missing file, an absent repository, an unsafe file mode, `main` as a version branch
and an incomplete list; the gate's own suite (`tests/test-owner-merge-gate.py` in coding-agent-environment) already covers the PR-level
cases: eligible PR into an approved branch merges, an unlisted branch is refused, failed CI, a missing or stale review, and a future-version
head into the default branch. The check is not yet run by hosted CI (that needs a protected workflow edit); run it after any change to
the owner policy.
