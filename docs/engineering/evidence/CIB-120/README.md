# CIB-120 evidence note: language registry ADR audit (2026-12-08)

Scope: the evidence behind ADR-0018 (`docs/discovery/adr/0018-language-registry-and-provider-contract.md`), Appendix A. The work was a docs-only, read-only audit. No code was changed, built, tested or run in a browser.

## Inputs

| Input | Identity |
|---|---|
| Base revision | `origin/mvp-1.1` `8a0f01559c547eee370d25b13690f40d916777d7` (equal to `mvp-1.0` at the mvp-1.1 checkpoint) |
| Jira | CIB-120, CIB-119 and CIB-121, read 2026-12-08 through the Atlassian MCP, read-only. No Jira mutation |
| ADR number | Next free ADR number checked across all `origin/*` branches and open PRs (#331, #329, #270, #227, #218). `0017` is taken by the golden-journey ADR, so `0018` was used |

## Method

The audit read source files directly: `apps/extension/src/**` (analyzer, indexer/ts, indexer/py, sw, store, snapshot, lazy, options), `entrypoints/{background,offscreen/main}.ts`, `tools/scorer/{corpus_fetch,corpus_eligibility,corpus_labels_artifact,corpus_stats,power_analysis}.py`, and `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md`.

It also used greps over non-test sources for `language`, `"python"`, `"typescript"`, `.py`, `.ts`, `pythonEnabled` and `unsupported-language`. Every `file:line` in Appendix A was read at the base revision.

One BUILT observation: `apps/extension/.output/chrome-mv3/background.js` in a local CIB-106 worktree. The source revision of that build was not recorded, so the observation is indicative only. A grep showed the language id emitted as `` `typescript` `` (backticks), which the quote-sensitive `typescriptResidue` regex (`gates/boundaries.ts:171`) does not match.

## Results

| Item | Result |
|---|---|
| Audit of language-neutral and language-specific code (Appendix A) | Done. SRC evidence; one BUILT row (G8) |
| Contract design (ADR-0018 sections 3 to 9) | PROPOSED. Independent review NOT_RUN |
| Executable contract tests (CIB-120 acceptance criterion) | DEFERRED to migration step M1. Specification in ADR-0018 section 7. The ticket cannot close as fully passing on this PR |
| Minimal migration plan | Written (ADR-0018 section 6). Nothing implemented |
| Unknown language: no analyzer initialization | Service-worker side: holds by reading (refusal after commit resolution but before the snapshot download and store open, at `swHandler.ts:102-108` and its three siblings; ADR-0018 section 3.2). Offscreen side: an unregistered language would reach `getLibFiles()` (G6). Both NOT_VERIFIED by a test |
| Honest unsupported UX | FAIL by reading: the definition and index paths show a generic "unavailable" (G3). Fix proposed as M3, which needs a byte measurement |
| Gate B per-language attachment | Rule defined (ADR-0018 section 3.6). Founder decisions F1 and F2 needed |

## Checks run on this PR

- `git diff --check origin/mvp-1.1...HEAD`: see the PR body for the result at the exact head.
- Biome: not applicable. `biome.json` `files.includes` lists only `apps/**` and specific `tools/**` trees, so files under `docs/**` are never checked. No pnpm script was run.
- Protected paths: no change was made under `apps/extension/src/gates/**`, `tools/quality-gates/**`, `.github/workflows/**` or `lazy/containment.test.ts`.
