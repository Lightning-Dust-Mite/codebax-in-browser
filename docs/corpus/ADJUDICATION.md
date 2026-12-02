# Blind adjudication protocol (CIB-23; PROTOCOL.md A5 item 7, ADR-0005, ADR-0004)

Status: DRAFT for the dev pilot. It governs how a packet (`corpus-adjudication-packet/1`, produced by `corpus_pipeline.py`) is turned into a label. Heldout labelling stays blocked until amendment A6 is merged.

## The adjudicator
An independent reader (an agent today; a human for the spot-check) who sees ONLY the packet and read-only source files of the pinned snapshot named in it (`repo`, `sha`, `tree_hash`; the checkout path is given by the coordinator). It must not: run or consult any analyzer, language server, type checker, IDE or search engine for code intelligence; read analyzer outputs, scorer outputs, strata, inclusion probabilities, other adjudicators' labels or earlier labels of the same symbol; execute repository code; or read outside the snapshot. It may use plain text reading and search (`grep`-like) over the snapshot.

## What is asked
The packet names one declaration (`def`: file, line, column, token) and lists every candidate site (a token with the same name, plus alias names reached by imports). For EACH site decide whether it refers to THAT declaration:

| label | meaning |
| --- | --- |
| `target` | the site is a reference to the declared symbol under the ADR-0004 conventions below |
| `not_target` | the same spelling, but another symbol (shadowing local, other class' member, different module's name, a keyword argument of another callee, an unrelated attribute) or not a reference at all |
| `optional` | a use ADR-0004 says is neutral: an alias token whose resolution is the same symbol, a use that exists only through a missing dependency, and similar cases the convention table marks optional |

Conventions (ADR-0004, authoritative): import and export specifier tokens of the symbol COUNT as references (`target`); uses through a re-export chain are references to the original declaration; an alias token (`from m import x as h`, the `h` and later `h` uses) is `optional`; a docstring or comment is never a site; the `__all__` string entry is a reference; usages exclude the declaration itself; same name in different scopes are different symbols; overloads and multiple declarations: the whole group is one symbol and the other declarations go in `def_alternatives`; a class constructor call `C(...)` is a reference to the class (default until CIB-23 evidence says otherwise: record `as_class`/`as_init` is NOT yet implemented, so note constructor sites in the rationale); dynamic access (`getattr`, `obj[name]`, `eval`) is never a reference; an external or unresolved target is `not_target`.

When a site cannot be decided from the snapshot text (for example it depends on a runtime type), label it `not_target` and say `undecidable` in the rationale: a missed reference lowers recall honestly, a false reference would inflate precision. Do not guess.

## Response format
One JSON object, validated by `corpus_candidates.validate_response` (duplicate keys rejected by `load_response`):

```json
{
  "packet_id": "<copied from the packet>",
  "labels": { "<file>:<line>:<col_cp>": "target | not_target | optional", "...": "one entry per site, no extras" },
  "def_alternatives": ["<file>:<line>:<col_cp>"],
  "rationale": "short free text: reasons for non-obvious sites, every `undecidable`, constructor sites",
  "minutes": 0
}
```
`def_alternatives` lists other declarations that form the same symbol group (overloads, a re-assigned Python name's later assignments); they must be sites of this snapshot. `minutes` is the adjudicator's own wall-clock estimate for the packet and is used only for the pilot's decisions-per-hour measurement.

## Double labelling and disagreement
At least 20% of symbols (seeded, recorded) are labelled by a second adjudicator working independently on the same packet. Cohen's kappa over the per-site labels is reported with its count of sites; every disagreement goes to a third pass that sees both labels and rationales and writes its own rationale. The dev pilot double-labels ALL pilot packets to measure agreement. Labels produced after seeing any engine output carry the `proposed_agreed` tag and are dev-only (A5 item 7).

## What a label is not
A label is an adjudication by an agent from source text, not a verified ground truth until the human spot-check on CIB-33 is approved and done. Corpus results are reported as "agent-adjudicated static corpus".
