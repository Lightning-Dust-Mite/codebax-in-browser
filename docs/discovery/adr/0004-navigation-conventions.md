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
   separately. Shadowed same-name symbols are distinct symbols.
4. **Everything is snapshot-scoped**: a result is valid only for the snapshot id it was computed from (CIB-25).
5. **External = outside the repo snapshot** (stdlib, site-packages, node_modules, typeshed, lib.d.ts): D/U return no
   in-repo target; H may show a signature only if the snapshot index already holds it. No dependency fetching.

## Per-construct conventions (matched by fixture directories under `tests/fixtures/semantic`)
| Construct | D from a usage | U for the symbol | Fixture |
| --- | --- | --- | --- |
| Import (`from m import f`, `import {f}`) | the definition in the defining module, NOT the import line | usages in all importing files (the import binding itself is excluded) | py/pkg_imports, ts/reexport |
| Re-export chain (`export {f} from`, `__init__` re-import) | the original definition, following the chain | every use through any re-export | ts/reexport |
| Path alias / baseUrl / `paths` | resolved through tsconfig of the owning package; unresolved alias = abstain | via resolved target | ts/pathalias |
| Namespace package, src layout | resolved with the configured source roots; missing root = abstain | via resolved target | py/nspkg |
| Overloads / multiple declarations | ALL signatures plus the implementation are accepted candidates (measured: pyright and tsserver return them) | usages of the whole group are one symbol | py/decor (conv_overload), ts/generics (over) |
| Class constructor call `C(...)` / `new C` | the class's `__init__`/`constructor` when present, else the class; scorer accepts both | counted as a usage of the class | none yet (CIB-23 must add) |
| Method override / interface member | the declaration on the static receiver type; "find implementations" is out of scope for MVP1 | usages of that exact member only (not of overrides) | py/inherit, ts/iface |
| Decorated function | the original function definition, not the decorator's return | normal usages | py/decor |
| Same name in different scopes | scope-correct target; never merged by text match | separate symbols | py/shadowing, ts/shadowing |
| Missing / unresolvable dependency | no answer, marked unresolved | usages inside repo still found by name binding only where the analyzer resolved them | py/missing_dep |
| Dynamic access (`getattr`, `obj[name]`, `eval`) | no answer | not reported | - |
| Non-BMP text, tabs | positions are UTF-16 code units in transport, code points in labels; converted exactly once at the boundary | same | py/uni |

## Display rules
- Click target = identifier token only; keywords, strings and comments never navigate (a docstring mention is not a usage).
- Same-file targets scroll in place; cross-file targets navigate to the SAME snapshot SHA URL with `#L<line>`; the
  address bar never moves to a different commit.
- Hover shows signature text from the index; no type inference at hover time.

## Conformance and open items
- The scorer encodes rules 1-3 and supports `def_alternatives` for overload groups, and the committed labels cover overloads (two symbols) but no constructor case; the constructor row is an unverified convention until CIB-23 adds a fixture. Other fixtures are labelled by hand (CIB-11).
- Find-implementations, rename, cross-repo, dependency symbols: out of scope (later versions, tracked per version plan).
- OPEN: whether the constructor target should be the class or `__init__` when both exist is accepted as either by the
  scorer; the UI will show `__init__` (spec) unless CIB-31 UX testing shows confusion.
