# Ground-truth corrections log
| date | symbol | change | justification |
|---|---|---|---|
| 2026-12-01 | py.imports.helper | added ref __init__.py:3 (`__all__` string) | Python semantics: `__all__` entries name module attributes; found when pyright reported it (label gap) |
| 2026-12-01 | ts.reexport.util | added ref index.ts:1 `renamed` | export-specifier alias is a reference to the symbol; TS LS reported it (label gap) |
| 2026-12-03 | ts.reexport.util | moved the four `renamed` alias tokens from `refs` to `alias_refs` | ADR-0004 rows 21/22 make alias tokens neutral for find-usages while D from them must resolve through to the original; `score.py` now scores them in the definition metrics only (supersedes the 2026-12-01 `index.ts:1 renamed` addition: that token is still queried for D, no longer required in U). Fixture find-usages recall gets easier by 4 required references; the TypeScript language service re-scored on it: all 5 definition queries of this symbol correct, no find-usages change for it |
