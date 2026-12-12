# Hover semantics for TypeScript (decision record, CIB-103 and CIB-12, 2026-12-12)

Status: DECIDED under the founder authorization of 2026-12-12 ("resolve routine HOVER semantics from existing requirements, standards and documented reasoning", founder message 2026-12-12, campaign record outside this repository). Level 0/1 engineering decision: no product guarantee, trust boundary, data retention rule or public compatibility is changed. This record closes the "expected hover behaviour is not specified" gap named in `CIB-103-FIXTURE-JOURNEY-RECONCILIATION-2026-12-10.md` and in the `GJ-TS-HOVER-001` declared gap. It does not change any threshold or gate, and it does not make `GJ-TS-HOVER-001` PASS; that journey stays NOT_RUN until a real-Chrome assertion is added.

## Requirements this rests on (existing, quoted by location)

| Source | Requirement |
|---|---|
| ADR-0004, display rules | "Hover shows signature text from the index; no type inference at hover time." |
| ADR-0004, general rule 2 | Abstain over wrong: unresolved, dynamic or external targets give no answer, never a guess. |
| ADR-0004, general rule 5 and CIB-24 note | External targets (lib.d.ts, node_modules): hover "may show a signature only if the snapshot index already holds it"; a stub is not fetched. |
| ADR-0004, display rule | Click/hover target is an identifier token only; keywords, strings and comments never navigate. |
| ADR-0004, overload row | Every overload signature and the implementation are accepted answers for the group. |
| ADR-0004, constructor row and `FOUNDER-DECISIONS-2026-12-03.md` item 3 | Class declaration is the default target; hover may show constructor signatures. |
| ADR-0012 section 1 | Hover answers "what is the signature text of the declaration the token at this position refers to?" |
| ADR-0012 section 3 | Hover text arrives with the per-route reply and is held by the page like CBXS. |

## Decisions

H1. Target. The token is resolved by ECMAScript identifier resolution (ECMA-262 section 9.1 Environment Records; section 16.2 Modules for import, export and re-export, following a re-export chain to the original declaration). The hover is that declaration's, whether the token is a use or the declaration name itself.

H2. Header text. The answer is the source text of the declaration from its first modifier or keyword (`export` counts: it is a modifier on the declaration, TypeScript Handbook, Modules) through the end of its signature, excluding any function or method body, class or interface or enum member list, and any variable initializer. A declared type annotation is kept because it is source text of the signature; nothing is inferred (ADR-0004). Consequences: `export function add(a: number, b: number): number`; `export const k: string`; `const c` (no annotation, so no type is shown); `export class C<T>`; `export interface I`; `export enum E`; `m(x: T): void`; a parameter `a: number`; an enum member `A`.

H3. Type alias. A type alias has no body or initializer distinct from its signature, so the whole declaration is the header: `export type U = string | number;`.

H4. Whitespace. Runs of whitespace in the header are collapsed to one space; nothing else is normalised. The scorer applies the same collapse to both sides.

H5. Overloads. Any one signature of the overload group, or the implementation signature, is correct (ADR-0004 overload row).

H6. Constructor use. `new C()` shows the class header; showing constructor signatures is permitted but not required, and no label depends on it.

H7. Abstention. A token inside a comment or string literal (ECMA-262 section 12.4, section 12.9.4) and a token whose import cannot be resolved in the snapshot give no hover (null). A non-null answer there is wrong, not neutral.

H8. External symbols. Either outcome is allowed (rule 5), so a label for a lib.d.ts symbol is NEUTRAL: reported separately, never counted as PASS.

H9. Not specified, therefore not scored. Destructured bindings, renamed binding elements, accessor pairs, and arrow-function consts with inferred types. For an unannotated `const f = () => 1`, H2 gives `const f`; showing the inferred type would contradict "no type inference" and is out of scope. Any of these may be added later with a documented decision.

H10. Length and privacy. The 512-byte clamp and DATA-RETENTION section 5 (hover strings as an open compliance item) are unchanged by this record.

## Where decisions are tested

Labels `HOV-*` in `tests/fixtures/ground-truth/labels.json` (companion PR "ground-truth fixtures") encode H1 to H8, each with a provenance entry citing this record. The labels are frozen; a disagreement from an analyzer is reported as FAIL and reviewed, and the label is changed only by a new decision here, never to match an analyzer.

## Status labels

- Hover semantics for the cases above: DECIDED.
- Hover accuracy of the extension analyzer: NOT_VERIFIED by this PR (see the scorer-run PR for the fixture result).
- Hover on real repositories: NOT_VERIFIED (no labels).
- `GJ-TS-HOVER-001`: still NOT_RUN; this record supplies the literal expectation (for a fixture token, the H2 header) so a G1 assertion can now be written without inventing a contract.
