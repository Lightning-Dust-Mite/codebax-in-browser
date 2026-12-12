# CIB-12: extension TypeScript analyzer scored on independent ground-truth fixtures (2026-12-12)

Scope: the four hand-authored fixture projects under `tests/fixtures/ground-truth/ts/` and the 30 frozen labels in `labels.json` (provenance in `provenance.json`; hover decisions in `docs/engineering/HOVER-SEMANTICS.md`). Labels were committed before any analyzer ran and were not edited after the run. Raw per-case data: `ground-truth-run-2026-12-12.json`.

Command: `cd apps/extension && GT_REPORT=<file> npx vitest run --no-file-parallelism src/indexer/ts/groundTruth.test.ts`, exit 0, focused run (no heavy lane, no browser). Revision: head of this branch (stacked on the fixtures PR #634). Analyzer: the production TypeScript compiler API path via `analyze` (references, CBXR) and `indexSnapshot` with hover on (CBXH), in node, not a real browser.

## Result

| Kind | PASS | FAIL | NEUTRAL | Total |
|---|---|---|---|---|
| references | 12 | 0 | 0 | 12 |
| hover | 16 | 1 | 1 | 18 |

References: all 12 cases PASS (required usages all returned; no declaration site, comment or string position returned; shadowed, overload, re-export and alias cases correct).

Hover FAIL (1):
- `HOV-MOD-k` (hover on `k` in `let u: U = k;`): expected `export const k: string`, analyzer returned `const k: string`. The analyzer omits the `export` modifier for an exported variable, while it keeps it for functions, classes, interfaces, enums and type aliases. HOVER-SEMANTICS H2 treats `export` as part of the declaration header. This is a real divergence (likely because `export` sits on the variable statement, not the declaration list), reported as FAIL; the label was not changed. Whether to fix the analyzer or amend H2 is a follow-up decision.

Hover NEUTRAL (1): `HOV-EXT-parseInt` (external lib symbol; either outcome allowed by ADR-0004 rule 5). Not counted as PASS.

## What this does and does not show

- PASS here means the analyzer agrees with independently authored labels on these small fixtures, in node. It is not an accuracy claim for real repositories: accuracy on real repos stays NOT_VERIFIED (no labels exist).
- 30 labels give no confidence interval; the scorer reports counts only.
- Real-browser hover/references answers and query latency: NOT_RUN. `GJ-TS-HOVER-001`: NOT_RUN. No threshold or protocol gate changed; no acceptance criterion is marked PASS by this record.
- Independence limit: the label author had read the analyzer's own hover unit tests before authoring (disclosed in `provenance.json`).
