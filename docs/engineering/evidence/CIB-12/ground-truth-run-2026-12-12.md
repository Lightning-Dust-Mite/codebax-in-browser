# CIB-12: extension TypeScript analyzer scored on independent ground-truth fixtures (2026-12-12)

Scope: the four hand-authored fixture projects under `tests/fixtures/ground-truth/ts/` and the 30 frozen labels in `labels.json` (provenance in `provenance.json`; hover decisions in `docs/engineering/HOVER-SEMANTICS.md`). Labels were committed before any analyzer ran and were not edited after the run. Raw per-case data: `ground-truth-run-2026-12-12.json`.

Command: `cd apps/extension && GT_REPORT=<file> npx vitest run --no-file-parallelism src/indexer/ts/groundTruth.test.ts`, exit 0, focused run (no heavy lane, no browser). Revision: head of this branch (stacked on the fixtures PR #634). Analyzer: the production TypeScript compiler API path via `analyze` (references, CBXR) and `indexSnapshot` with hover on (CBXH), in node, not a real browser.

## Result history

### Post-fix run (current; JSON: `ground-truth-run-2026-12-12.json`)

Revision: this branch head after merging origin/mvp-1.1 at `32f2f70a237187aac910a004588678df0a42d296`, which contains #639 (hover keeps the `export` modifier on exported variables). Same command as above, exit 0, node, focused, no label changed.

| Kind | PASS | FAIL | NEUTRAL | Total |
|---|---|---|---|---|
| references | 12 | 0 | 0 | 12 |
| hover | 17 | 0 | 1 | 18 |

- `HOV-MOD-k` is now PASS (`export const k: string`).
- `HOV-EXT-parseInt` stays NEUTRAL (external lib symbol, either outcome allowed by ADR-0004 rule 5); it is not counted as PASS.
- All other cases PASS as before. Analyzer behaviour changed only through #639; labels and provenance were not edited.

### Pre-fix run (history; JSON: `ground-truth-run-2026-12-12.pre-fix.json`)

Revision: the branch head 1c282f62e90ec1f82053a51c9b96303a9fbb4edc era, i.e. mvp-1.1 before #639. references 12 PASS, 0 FAIL; hover 16 PASS, 1 FAIL, 1 NEUTRAL. The FAIL was `HOV-MOD-k`: expected `export const k: string`, analyzer returned `const k: string` (dropped `export` on exported variables only). That finding led to #639; it is kept here as a record of what the scorer caught, not as a current result.

## What this does and does not show

- PASS here means the analyzer agrees with independently authored labels on these small fixtures, in node. It is not an accuracy claim for real repositories: accuracy on real repos stays NOT_VERIFIED (no labels exist).
- 30 labels give no confidence interval; the scorer reports counts only.
- Real-browser hover/references answers and query latency: NOT_RUN. `GJ-TS-HOVER-001`: NOT_RUN. No threshold or protocol gate changed; no acceptance criterion is marked PASS by this record.
- Independence limit: the label author had read the analyzer's own hover unit tests before authoring (disclosed in `provenance.json`).
