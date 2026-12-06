# ADR-0004: Navigation conventions (status: PROPOSED, CIB-24)

Fixes what "correct" means for go-to-definition (D), find usages (U) and hover (H) so the indexer, the UI and the
scorer (`tools/scorer`) agree. Level 1 decision (product guarantees unchanged); revisit only with evidence from CIB-23.
Python and TypeScript, in-repo symbols only (ADR-0002 decision 6).

## General rules
1. **Answer set, not guess.** D returns zero, one or several candidate locations. Several is allowed only when the
   language genuinely has several declarations (below); the UI shows a picker. Candidates must all be correct to score.
2. **Abstain over wrong.** Unresolved, dynamic or external targets return "no answer" (UI: nothing, or an "external /
   unresolved" label), never a best guess. Abstention lowers coverage, never precision (scorer rule).
3. **Usages exclude the declaration site** and are reported per file with line context; the declaration itself is shown
   separately. Shadowed same-name symbols are distinct symbols. Line context is deferred and on demand (founder decision P2-6, packet D6, `FOUNDER-DECISIONS-2026-12-04.md`): no stored shard or persisted record carries source-line text; any line text is fetched on demand and not persisted; usages are reported per file with locations only until an on-demand fetch exists.
4. **Everything is snapshot-scoped**: a result is valid only for the snapshot id it was computed from (CIB-25).
5. **External = outside the repo snapshot** (stdlib, site-packages, node_modules, typeshed, lib.d.ts): D/U return no
   in-repo target; H may show a signature only if the snapshot index already holds it. No dependency fetching.

## Per-construct conventions (matched by fixture directories under `tests/fixtures/semantic`)
| Construct | D from a usage | U for the symbol | Fixture |
| --- | --- | --- | --- |
| Import (`from m import f`, `import {f}`) | the definition in the defining module, NOT the import line | usages in all importing files; import/export specifier tokens of the symbol COUNT as usages (labels require them); only the declaration is excluded; alias tokens (`h` in `as h`) and their later uses are neutral for U, and D from them must resolve THROUGH to the original declaration (label `alias_refs`, CIB-24) | py/pkg_imports, ts/reexport |
| Re-export chain (`export {f} from`, `__init__` re-import) | the original definition, following the chain | every use through any re-export (labels: specifier tokens of the symbol required; alias tokens and their later uses neutral for U; D from an alias token must resolve THROUGH to the original declaration: label `alias_refs`, CIB-24) | ts/reexport |
| Path alias / baseUrl / `paths` | resolved through tsconfig of the owning package; unresolved alias = abstain (convention; the fixture has only resolving cases) | via resolved target | ts/pathalias |
| Namespace package, src layout | resolved with the configured source roots; missing root = abstain (convention; the fixture has only resolving cases) | via resolved target | py/nspkg |
| Overloads / multiple declarations | all signatures plus the implementation are ACCEPTED answers; an analyzer may return any non-empty subset and a single overload passes (scorer cannot test overload binding; RESULTS.md overload section: pyright and tsserver return the group) | usages of the whole group are one symbol | py/decor (conv_overload), ts/generics (over) |
| Class constructor call `C(...)` / `new C` | DECIDED (founder 2026-12-03): the class declaration is the default Go to Definition target; hover may show the constructor signatures; a dedicated Go to Constructor action may be added later. For scoring, constructor call sites are neutral (PROTOCOL.md A10) | counted as a usage of the class | none yet (CIB-23 labels record `constructor_sites`) |
| Method override / interface member | the declaration on the static receiver type; "find implementations" is out of scope for MVP1 | usages of that exact member only (not of overrides) | py/inherit, ts/iface |
| Decorated function | the original function definition, not the decorator's return | normal usages | py/decor |
| Same name in different scopes | scope-correct target; never merged by text match | separate symbols | py/shadowing, ts/shadowing |
| Missing / unresolvable dependency | abstain with an explicit unresolved indication in the UI (founder 2026-12-03; never a lexical name guess; the import binding is no longer a product target). The corpus label still accepts both, so abstention scores as an abstention, not as an error | only usages the analyzer resolved; no name-based guessing | py/missing_dep |
| Dynamic access (`getattr`, `obj[name]`, `eval`) | no answer | not reported | - |
| Non-BMP text, tabs | positions are UTF-16 code units in transport (a new decision, not in ADR-0002), code points in labels; converted exactly once at the boundary (tested for astral characters only; no fixture has tabs) | same | py/uni |

## Display rules
- Click target = identifier token only; keywords, strings and comments never navigate (a docstring mention is not a usage). Labelled exception: the `__all__` string entry counts as a reference of the exported name (Python semantics), so find-usages may list it, but a click on the string does not navigate.
- Same-file targets scroll in place; cross-file targets navigate to the SAME snapshot SHA URL with `#L<line>`; the
  address bar never moves to a different commit (new UX policy, not yet evidenced by any test).
- Hover shows signature text from the index; no type inference at hover time.

## Conformance and open items
- The scorer encodes rules 1-3 and supports `def_alternatives` for overload groups, and the committed labels cover overloads (two symbols) but no constructor case; the constructor row is an unverified convention until CIB-23 adds a fixture. Other fixtures are labelled by hand (CIB-11).
- Find-implementations, rename, cross-repo, dependency symbols: out of scope (later versions, tracked per version plan).
- Hover: no hover scorer, label or fixture exists; the hover rule rests on ADR-0002 decision 5 only and is untested.
- DECIDED (founder 2026-12-03): constructor target = class declaration (see the constructor row); unresolved imports abstain with an explicit unresolved indication. Find-references line context is fetched on demand from the authorized local snapshot rather than stored in every references shard (to be validated against latency, memory and privacy budgets).
- Scorer docstring says the overload implementation signature is not a valid target while the labels accept it; the docstring needs correcting (follow-up).

## Note 2026-12-06 (CIB-77): external targets stay external
Founder decision 2026-12-06 (`FOUNDER-DECISIONS-2026-12-04.md`, P4-3) preserves these conventions unchanged. A target outside the snapshot (stdlib, site-packages, typeshed, `node_modules`, `lib.d.ts`) is shown honestly as external or unresolved (general rule 5) and is never mapped to an invented repository location, for either language. Navigation into external libraries is a separate future enhancement, not part of MVP 1.0.

## Note 2026-12-06 (CIB-24): stdlib stub versus "external, not indexed"
A symbol whose declaration lives in a bundled stub (typeshed `*.pyi`, `lib.d.ts`) or any other file outside the snapshot
is EXTERNAL, whether or not the analyzer can locate that stub. Convention, consistent with general rules 2 and 5 and
founder decision P4-3 (D7):
- **Product answer:** D shows an explicit "external, not indexed" label (the same unresolved indication used for missing
  dependencies); U lists only in-repo usages. The stub's file path or line is never turned into a repository location,
  never linked, and never shown as a definition candidate, even when the analyzer returns one.
- **Hover:** may show a signature only if the snapshot index already holds it (rule 5); a stub is not fetched for it.
- **Scoring:** an engine answer that points outside the snapshot root is recorded as `EXTERNAL:<file>:<line>:<col>` and
  scores as a wrong definition (labels never accept such a target), whereas abstaining scores as unresolved and lowers
  coverage only. An engine must therefore abstain for external symbols rather than return the stub location.
  Gate B targets (definition and reference precision >= 99%, reference recall >= 95%) are unchanged.
- **Not decided here:** navigation into stubs or dependencies (a separate future enhancement) and the case-variant,
  `__all__` string, multi-declaration, unresolved-import and constructor follow-ups, which stay open or as recorded above.
