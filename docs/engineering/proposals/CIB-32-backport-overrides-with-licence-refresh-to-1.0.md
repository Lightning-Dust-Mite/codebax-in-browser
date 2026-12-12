# Proposal: backport the CIB-32 overrides to mvp-1.0 together with the licence-snapshot refresh

Status: for the owner. Needs a protected-path edit (`tools/quality-gates/licence-snapshot.json`), which this worker did not make and is not authorized to make. Evidence: `docs/engineering/evidence/CIB-32/vuln-gate-1.0-overrides-2026-12-12.md`.

## Problem

mvp-1.0 lacks the four `pnpm-workspace.yaml` overrides that mvp-1.1 has, so the vulnerability gate fails there (11 blocking advisories at the 2026-12-09 scan). Backporting only the overrides (1.1 commit `cd355291`, clean cherry-pick, local head `0ccb5ffe`) makes the vulnerability gate pass (3 non-blocking) but turns the licence gate red (4 missing and 5 stale snapshot entries), because the licence snapshot must change with the lockfile.

## Proposed operation (one operation, one PR on mvp-1.0)

1. Cherry-pick `cd3552912afb8793cca468dce14079b9b6354133` (overrides and lockfile).
2. Cherry-pick `0eed4ce1` (licence-snapshot refresh for the overridden packages). This commit also modifies `docs/engineering/proposals/CIB-32-licence-snapshot-refresh.md`, which does not exist on mvp-1.0, so the cherry-pick hits a modify/delete conflict. Resolve it by taking only the `tools/quality-gates/licence-snapshot.json` hunk and dropping the proposal-doc hunk (`git rm` that path before continuing).
3. Verify on the result: `pnpm install --frozen-lockfile --ignore-scripts`, `node tools/quality-gates/licences.mjs` (expect PASS), and the vulnerability gate over a fresh `pnpm audit --json` report (expect no blocking advisory).

The two commits must land together so no revision of 1.0 has a red licence gate.

## Interaction with CIB-31 (PR #631)

PR #631 (axe-core licence-gate entries for 1.0) also edits `tools/quality-gates/licence-snapshot.json` (and the allowlist). Both changes touch the same file, so they will conflict textually and must be sequenced: apply one, then regenerate or rebase the other and re-run `node tools/quality-gates/licences.mjs`. Do not hand-merge the snapshot; re-run `licence-refresh.mjs` after both lockfile changes and review the diff. Note that a full regeneration also flips `require-like@0.1.2` from MIT to null (registry metadata drift, unrelated); handle it separately as in the earlier proposal.

## Not decided here

The order of the two PRs, and whether the owner authorizes the protected-path edit for 1.0. Until then the backport branch stays local and unpushed.
