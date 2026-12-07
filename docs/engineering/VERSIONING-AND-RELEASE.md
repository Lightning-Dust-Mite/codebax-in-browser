# Versioning and release convention (CIB-86)

Status: convention recorded 2026-12-07. This is not authorization to tag, publish or deploy anything: each of those keeps its own founder approval.

The convention is the owner's "Development-Ahead / Sequential Release" workflow (`coding-agent-environment/docs/OWNER-MERGE-WORKFLOW.md`, section "Version integration branches"). This page applies it to this repository.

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
| Decision | Owner |
|---|---|
| Creating a version branch and adding it to the version-branch policy file | Founder (recorded outside the PR it unblocks) |
| Merging an eligible feature PR into a listed version branch | Main coordinator, after the usual exact-head independent review and gate |
| Release GO, tag name, GitHub Release | Founder |
| Merging the version branch into `main` | Release step with its own founder GO |
| Jira Fix Version marked released | After the release is verified |

## Merge gate behaviour
`scripts/owner-merge-gate.py` (in `coding-agent-environment`) enforces this:
- `main` is the protected cumulative release baseline.
- A PR is accepted only against `main` or a non-default base listed in `~/.config/coding-agent-environment/local/version-branches.json`. That file lives outside any product repo; adding an entry is a founder decision.
- A PR whose head is a listed version branch (or starts with a listed `future_head_prefix`) and whose base is `main` is refused with `FUTURE_VERSION_INTO_MAIN`.
- Branch names containing environment words (stage, beta, alpha, release, deploy, prod, qa, live, hotfix and similar) cannot be listed.

## Branching and naming
Working branches keep the format `<phase>/<ticket>/<type>/<summary>`, but their base is the version branch, and PRs target it. For MVP 1.0, PRs target `mvp-1.0`.

Branching the next version: `mvp-1.1`, `mvp-1.2` and `mvp-2.0` are created from the previous accepted version branch or its release tag, never from a `main` that holds unreleased work. The founder adds each to the policy file before PRs target it.

## Historical deviation and reconciliation record
Before 2026-12-07 about 200 PRs (the MVP 0.0 evidence and the MVP 1.0 development, including the developer-preview work) were merged directly into `main`. No tags or GitHub Releases exist, the package version is `0.0.0`, and the Jira Fix Versions MVP 0.0 (10359), MVP 1.0 (10360), MVP 1.1 (10361), MVP 2.0 (10362) and the MVP 1.2 candidate (10365) are all unreleased.

Reconciliation (no history rewrite, no revert, no force-push):
- `main` at `5ff3d2b33175e8b7cf47d7da15bca154e7a60b29` is recorded as the "unreleased baseline". It already contains the MVP 0.0 evidence and the MVP 1.0 work merged so far.
- `mvp-1.0` was created on 2026-12-07 at that exact commit.
- No further MVP 1.0 work goes to `main`.
- At the founder's release GO, the tag and GitHub Release are cut from the accepted `mvp-1.0` commit, and then `mvp-1.0` is merged back into `main` (merge commit).
- MVP 0.0 is a historical evidence milestone with no separate tag. Whether it gets one, and at which commit, is an open founder decision.

Open PRs at that time: #276 and #236 were retargeted to `mvp-1.0`; #257, #259, #261, #264 and #270 stack on the #236 branch; #218 and #227 are measurement-only drafts that never merge. Merge order and the review and gate procedure are unchanged.

## Release correspondence checklist
All items refer to the exact commit sha being released:
- [ ] Version in `apps/extension` (manifest and `package.json`) and the root `package.json` matches the release.
- [ ] `CHANGELOG` entry and release notes exist for this version.
- [ ] Artifact checksums (sha256) are recorded against the commit sha.
- [ ] The Docusaurus site is built from that exact commit and shows that version.
- [ ] The tag points at the accepted commit on the version branch, and the GitHub Release lists the artifacts.
- [ ] Release and artifacts verified (download, checksum, install) before the next step.
- [ ] Jira Fix Version marked released only after that verification.
- [ ] Merge-back PR from the version branch into `main` merged (merge commit), and `main` contains the tag commit (`git merge-base --is-ancestor <tag> origin/main`).

## Open founder decisions
These are not decided here:
1. Release tag naming and the mapping from "MVP 1.0" to a tag (names mentioned: `mvp-1.0`, `mvp-1.1`, `v0.0.1`).
2. Whether MVP 0.0 gets a tag, and at which commit.
3. Installation of the policy entry that lists `mvp-1.0` (and the future prefixes `mvp-1.1/`, `mvp-1.2/`, `mvp-2.0/`) in `version-branches.json`.
