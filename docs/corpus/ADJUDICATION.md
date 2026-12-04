# Blind adjudication protocol (CIB-23; PROTOCOL.md A5 item 7, ADR-0005, ADR-0004)

Status: protocol used for the dev pilots (A6 covers the heldout rules). The coordinator gives an adjudicator ONLY the text of Part A (the section between the "# Part A" and "# Part B" headings), pasted into the prompt; it is self-contained and the adjudicator cannot read this repository's `docs/`. Part B and this header are for the coordinator and are never shown (they would anchor effort and agreement). Heldout labelling stays blocked until amendment A6 is merged.

Resolved (PROTOCOL.md A9, CIB-24): ADR-0004 rows 21 and 22 make alias tokens neutral for find-usages and require D from them to resolve through to the original declaration; this protocol labels them `optional` and the fixture `ts.reexport.util` now carries them as `alias_refs`. The coordinator still derives TypeScript alias sites at report time from the import/export specifier syntax, not from the response.

# Part A: instructions for the adjudicator

## Your task
You receive one packet: a declaration (`def`: file, line, column, token) in a pinned repository snapshot and a list of candidate sites, every token of the same name found by a mechanical scan (plus names reached through `from m import x as h` style imports). For EACH site decide whether it refers to THAT declaration. The list is only what the scan found: do not add sites, and do not judge sites that are not listed.

## What you may use
Only the packet and read-only plain text of the snapshot directory the coordinator names (reading and `grep`-style search). Do not run or consult any analyzer, language server, type checker, IDE, search engine or documentation site for code intelligence; do not execute repository code; do not read outside the snapshot; do not look for or read any file that is not part of the snapshot. You are given no information about how the symbol was chosen, any category, any tool output or any other person's labels, and you must not try to find it.

## How far you may reason
Lexical scoping, the import/export graph inside the snapshot, explicit annotations, `self`/`cls` inside a class and its bases that are in the snapshot, and an obvious local construction (`a = C()` then `a.m()`). No whole-program data-flow, no reasoning about runtime values, framework injection or reflection. When a site needs more than that, it is undecidable (see labels).

## Labels (one per site)
| label | when |
| --- | --- |
| `target` | the site refers to the declared symbol |
| `not_target` | another symbol with the same spelling (a shadowing local, another class's member, another module's name, an unrelated attribute, a keyword argument of another callee), a string or comment, a dynamic access (`getattr`, `obj[name]`, `eval`), a site that resolves to something outside the snapshot, or a later plain re-assignment listed in `def_alternatives` |
| `optional` | neutral: the alias tokens of an import alias and their later uses, an override declaration, and any site you could not decide (also list it in `undecidable`) |

Never guess: an undecided site is `optional` and listed in `undecidable`.

## Rules per construct (these decide ties; follow them even where another convention seems natural)
- The declaration itself is not a site. Docstrings and comments are never sites.
- Import and export specifier tokens of the symbol are `target`: the `x` in `from m import x as h`, in `import {x}`, in `export {x as y}` (the `x`), and the name in an `__init__` re-import such as `from .core import make`. The alias tokens (`h`, `y`, and every later use of the alias) are `optional`.
- A later use through a re-export chain refers to the original declaration: `target`.
- The `__all__` string entry naming the symbol is `target`. Any other exact string equal to the name (a `getattr` literal, a string annotation `"C"`, a dict key) is `not_target`.
- Reads, augmented assignment (`x += 1`), `del x`, `global x` and `nonlocal x` that denote the symbol are `target`. A plain re-assignment or re-definition that rebinds the same name in the same scope (a second `def f`, `x = 2` after `x = 1`, the other overload signatures) is `not_target` AND is listed in `def_alternatives`.
- A decorator application `@deco` where `deco` is the symbol is `target`. A decorated function's declaration is the function itself, not what the decorator returns.
- A non-string type annotation use is `target`.
- A keyword argument `f(a=1)` where `a` is a parameter and `f` resolves to the declaration's own function is `target`; where `f` resolves to another function it is `not_target`; where `f` cannot be resolved within your reasoning limit it is `optional` and listed in `undecidable`. For TypeScript, a property key of an object literal passed to a function that destructures it (`f({ a: 1 })`) follows the same three cases.
- A module or namespace receiver that resolves to the declaring module (`import m; m.x(...)`, `import m as k; k.x`, TypeScript `import * as ns; ns.x`) is `target`.
- Member access `obj.m`: `target` only if the receiver's static type, within your reasoning limit, is the class that declares `m` (or a subclass that does not override it). If the receiver is a subclass that overrides `m`, the site belongs to the override: `not_target`. An override or implementation declaration of the member (a `def m` in a subclass, an implementing method of an interface member) is `optional`. The same-named member of a sibling class (another subclass of the same base, not a subclass of the declaring class) is a different symbol: `not_target`. The abstract or base declaration that the declaring class overrides is `optional`.
- A class constructor call `C(...)` / `new C(...)` is `target` when the declaration is the class `C`. List every constructor site in `constructor_sites`. (A packet for `__init__` never lists `C(...)` because its token is `C`; a `super().__init__(...)` call follows the member-access rule.)
- Same name in a different scope is a different symbol: `not_target`. A site that resolves to something outside the snapshot is `not_target`. Exception: a use of an imported name whose source module is missing refers to that import binding: it is `target` if and only if the packet's declaration is that import binding, otherwise `not_target`.

## Response (one JSON object, no other text)
```json
{
  "packet_id": "<copied from the packet>",
  "labels": { "<file>:<line>:<col_cp>": "target | not_target | optional" },
  "def_alternatives": ["<file>:<line>:<col_cp>"],
  "undecidable": ["<file>:<line>:<col_cp>"],
  "constructor_sites": ["<file>:<line>:<col_cp>"],
  "rationale": "required, non-empty: one line per non-obvious site",
  "minutes": 0
}
```
`labels` has exactly one entry per listed site and no others. `def_alternatives` lists other declarations of the same symbol group (other overloads, later rebindings) that are listed sites of the packet, not the declaration itself; each also appears in `labels` as `not_target`. `undecidable` and `constructor_sites` are subsets of the labelled sites; every undecidable site is `optional`. `minutes` is your own estimate.

# Part B: coordinator only

## Logistics (dev pilot)
- Packets are JSON files `packet-<packet_id>.json`; the coordinator copies exactly the packet files of one adjudicator into a directory that adjudicator can read, and names the read-only snapshot checkout (`repo`, `sha`, `tree_hash` in the packet; the cached tree outside the repository). The repository and its `docs/` are not made available, and a second adjudicator never sees the first one's directory.
- The coordinator saves each response as `response-<packet_id>-<adjudicator>.json`, parses it with `corpus_candidates.load_response` (duplicate keys rejected) and validates it with `corpus_candidates.validate_response(packet, response, known_sites=<every listed site key>)` plus the extra checks of `corpus_labels.validated` (PR in review, not on `main` when this was written): `undecidable` and `constructor_sites` are subsets of the labelled sites, undecidable sites are `optional`, every `def_alternatives` entry is labelled `not_target`. An invalid response is returned to the adjudicator once with the problem list and never used as is.
- Conversion to scorer labels: `target` becomes `refs`, `optional` becomes `optional_refs`, `not_target` is dropped, `def_alternatives` carry over; a `target` site listed in `constructor_sites` becomes `optional_refs` (PROTOCOL.md A10); it is also listed in `constructor_refs`, a subset of `optional_refs` that `report.py` counts separately (a constructor site labelled `optional` is listed too; one labelled `not_target` is in neither), so pooled recall and precision are unchanged; locators are recomputed from `file:line:col_cp`. Every converted symbol carries `provenance` (`method: blind_adjudication`, `passes`), and `corpus_scorer_labels.validate_provenance` rejects a label set whose provenance is missing or names anything else (the CIB-23 negative test: analyzer-derived labels must not enter the corpus). The `corpus-labels/1` artifact (`tools/scorer/corpus_labels_artifact.py`) holds one language and one split of the merged records: per symbol `repo`, pinned `sha`, `split`, `def`, final `labels`, `def_alternatives`, `undecidable`, `constructor_sites`, `provenance`, plus the carried audit fields when the merge recorded them (`rationale_first_pass`, `resolved_by_third_pass`, `def_alternatives_conflicts`; `category` and `adjudicators` are optional and absent from the current merges). A site flagged undecidable by one pass but decided other than `optional` by a later pass is kept as `undecidable_conflicts`, not as an undecidable flag. Bytes are deterministic (`canonical_bytes`), `content_hash` covers the document without itself, and `corpus_hash` pins a set of documents. `validate_corpus` enforces pinned 40-hex SHAs, one SHA and one split per repository, disjoint dev and heldout repositories, the label vocabulary and the provenance rule above. The undecidable rate is computed from the `undecidable` field only; sites in `undecidable_conflicts` are excluded from it and reported separately (the current heldout merges have one such TypeScript site). `undecidable_conflicts` never changes a label. Persisting the artifact files into `corpus/` and tagging a corpus version are separate, later steps.

## Symbol kind for per-kind reporting (what the corpus builder must record)
The merged per-packet records and `corpus-labels/1` carry no symbol kind: the packet a pipeline hands to an adjudicator holds only the name and position of the definition (`corpus_pipeline.make_packet`; kind, scope and flags are withheld on purpose so they cannot leak), `merge_packet` copies only `file`, `line`, `col_cp` and `token`, and `category` is a free-form audit string, not a kind. Until the builder records one, `report.py` puts every symbol under `unspecified`; nothing infers a kind from a name, a file or an analyzer. To enable the per-kind table the corpus builder must, after merging and never in the packet shown to the adjudicator, add a top-level `kind` (a non-empty string such as `function`, `class`, `method`, `variable`, `type`; one fixed vocabulary per corpus version, taken from the sampling frame declaration the packet was drawn from) to each merged record. `corpus_labels_artifact` carries it as an optional symbol field (validated as a non-empty string) and `corpus_scorer_labels.to_scorer_symbol` passes it through as the scorer symbol `kind`. Adding `kind` changes the `content_hash` only of artifacts that add it (existing artifacts without `kind` hash as before), so it belongs with a new corpus version, not a silent edit of a pinned one.

## Why undecidable is `optional`, not `not_target`
`score.py` builds the reference set from `target` sites only. A true reference labelled `not_target` would make a correct engine answer a false positive (precision biased down) and would not penalise an engine that misses it (recall biased up). `optional` is neutral for both, so an undecided site leaves the numerator and the denominator and its rate is reported (ADR-0005 section 5: label noise consumes the error budget). Undecidable is therefore a measured quantity, not a silent default.

## Double labelling and disagreement
At least 20% of symbols (seeded, recorded) are labelled by a second adjudicator working independently on the same packet; the dev pilot double-labels ALL pilot packets. Report the raw per-site agreement AND Cohen's kappa with the number of sites, and the undecidable rate (`corpus_labels.pilot_report`, same PR). Every disagreement goes to a third pass that sees both labels and rationales, is itself blind to engine output, and writes its own rationale. Labels made after seeing any engine output carry the `proposed_agreed` tag and are dev-only (A5 item 7). Constructor sites are reported from `constructor_sites` under the class reading only: ADR-0005 section 6 asks for both readings, but a packet for `__init__` never lists `C(...)` sites, so the `__init__` reading cannot be produced from these packets and needs a separate occurrence frame (open item for A6).

## What a label is not
A label is an adjudication by an agent from source text, not verified ground truth, until the human spot-check on CIB-33 is approved and done. Corpus results are reported as "agent-adjudicated static corpus".
