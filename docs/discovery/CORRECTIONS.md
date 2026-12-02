# Ground-truth corrections log
| date | symbol | change | justification |
|---|---|---|---|
| 2026-12-01 | py.imports.helper | added ref __init__.py:3 (`__all__` string) | Python semantics: `__all__` entries name module attributes; found when pyright reported it (label gap) |
| 2026-12-01 | ts.reexport.util | added ref index.ts:1 `renamed` | export-specifier alias is a reference to the symbol; TS LS reported it (label gap) |
