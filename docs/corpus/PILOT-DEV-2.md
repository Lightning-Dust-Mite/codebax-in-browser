# Dev pilot 2: TypeScript, 20 symbols, two blind agent adjudicators (CIB-23)

Evidence for amendment A6. DEV split only; no heldout repository was read or labelled. Data: `corpus/pilot/dev-2/` (20 packets, 20 responses per adjudicator, `draw.json` with the strata and counts that the adjudicators never saw, `report.json` from `corpus_labels.pilot_report`). Code: merged `main` after PR #48 (TypeScript frame with the frame rules, `imported` left out), seed 3025989073, `TS_MODULE_DIR=<typescript 5.9.3> python3 tools/scorer/corpus_pipeline.py corpus/split-TypeScript.json corpus/fetch-TypeScript.json OUT --size 20`. Frame: 218,275 symbols with 1 to 150 candidate sites; pi = 20 / 218,275 for each drawn symbol. The adjudicators received the Part A text of `docs/corpus/ADJUDICATION.md` as it stood for pilot 1 (before the sibling-class sentence), the 20 packets and the pinned read-only snapshots, and were told to read nothing else (an instruction, not an enforced sandbox; NOT_VERIFIED that neither looked elsewhere).

## Result (44 sites in 20 packets, both adjudicators labelled all of them)
| quantity | value |
| --- | --- |
| labels of the first adjudicator | 41 `target`, 3 `not_target`, 0 `optional` |
| undecidable sites | 0 |
| raw per-site agreement | 100% (44 of 44) |
| Cohen's kappa | 1.0 |
| first adjudicator, self-estimated minutes | 40 (not a measurement) |

All 40 responses parsed and validated on the first try. The 3 `not_target` sites are in two packets (`page` in chrome-devtools-mcp, `validated` in next-ai-draw-io); every other site was `target`.

## How to read this
- It proves less than pilot 1. The TypeScript frame is 70% `local` declarations (parameters and block variables), whose candidate lists are short and almost all true references, so the pilot is 44 sites, 93% of them `target`, and the kappa of 1.0 rests on 3 non-target sites. With that prevalence kappa is degenerate and uninformative; the raw agreement is the number to read, and it shows only that easy cases are easy.
- No packet involved an alias, a constructor, a decorator, an overload, a class member or a re-export (checked by reading the packets and snapshots; `draw.json` records no per-symbol stratum, so this cannot be checked mechanically). The packets do include a `function` and a few exported module-level bindings, which are lightly exercised. A pilot of the harder strata (`member`, `class`, `reexport`, `decorated`, `overload`, and aliases) is still to do, with per-site rationales required; it would use the per-stratum supplement of A6 item 3, which is descriptive.
- Each adjudicator wrote ONE identical batch-level `rationale` string in all 20 responses and `minutes: 2` in all of them (so the 40 minutes are 20 x 2, a flat guess). The responses therefore carry no per-packet reasoning and show that each adjudicator handled the packets as a batch; the format asks for one line per non-obvious site, and the validator accepts any non-empty string. The labels were re-checked by the reviewer against the snapshots (all 44 sites correct), but a pilot that wants to measure adjudicator reasoning needs per-site rationales enforced.
- Agreement between two agents of the same model family measures consistency, not truth. Only the human spot-check (CIB-33, pending) can bound label error.
- Every candidate list is the scanner's superset and TypeScript alias closure does not exist (A6 item 6), so the pilot cannot show missed references, in particular references through `import { x as y }`.
- The imported-name exclusion removed 47,246 TypeScript declarations from this frame and the object-literal rule 152,369 (`draw.json`).

## What it changes
Nothing in the rules. It shows that the TypeScript pipeline (extractor, frame, packet, validation, report) runs end to end on real repositories and that low-fan-out locals are cheap to label.

## Notes
`report.json` is `pilot_report` output plus a `disagreement_count` key added by the coordinator. The packets embed about five verbatim source lines per site from third-party repositories, attributed by `repo` and `sha`; their licences were not checked. Not verifiable from the repository: that the responses validated on the first try, which Part A text the adjudicators were given, and the draw reproduction command (NOT_RUN here).
