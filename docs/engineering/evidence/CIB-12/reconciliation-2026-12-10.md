# CIB-12 reconciliation record (2026-12-10)

Ticket: CIB-12 "[MVP0][spike] TypeScript Language Service in browser with virtual FS" (Jira: In Progress, unassigned, epic CIB-1). Repo base: `origin/mvp-1.1` at `677838ee`. Jira read live 2026-12-10 (description, both comments 31327 and 31717). Nothing was transitioned or commented.

Docs-only. No build, test or browser was run, so a PASS below means a committed document or code path at the cited revision satisfies the criterion as written; numbers were produced by their original authors and were NOT re-run. No hosted-CI result is relied on. This record updates `docs/engineering/evidence/RECON-2026-12-09/CIB-12.md` (base `5f8a2190`); the one change is item 4 (scip-typescript), now covered by a recorded decision.

Acceptance (Jira, verbatim): "numbers recorded; tsconfig/path-alias handling findings; recommendation. Depends on: fixtures task." Objective: "prove TS LS (@typescript/vfs) answers definition/references/hover in a worker; measure bundle size, init, memory, query latency, accuracy vs fixtures. Compare scip-typescript feasibility."

| # | Criterion | Status | Evidence (checked at `677838ee`, no command run) |
|---|---|---|---|
| 1 | Numbers recorded, in node | PASS (node only) | `docs/discovery/RESULTS.md` L21-25: TS 5.9.3, 9.1 MB raw, 1.63 MB gz, require 251 ms, first definition 41 ms, warm findReferences 0.45 ms, RSS about 100 MB. Command: none run now; recorded by the author 2026-12-01 |
| 1b | Same numbers measured in a real browser worker (bundle load, init, memory, latency) | NOT_RUN | `docs/discovery/adr/0006-typescript-indexer.md` L53: "TypeScript running in Chromium at all (CIB-12 ran in node only)". Only a build-size measure exists: `docs/engineering/ANALYZER-LOAD-COST.md` sec. 3 (offscreen chunk 4,021,367 B raw / 1,338,041 B gz), explicitly not a runtime measurement |
| 2 | tsconfig / path-alias findings | PASS with a gap | `docs/engineering/TS-PROJECT-SHAPE-SUPPORT.md`; ADR-0006 L8 (config discovery, extends, references, inferred project), L32-34; fixture corpus includes TS path aliases (RESULTS L27). Gap: findings come from the production indexer (CIB-28), not the spike; no dedicated path-alias accuracy number located |
| 3 | Recommendation | PASS | ADR-0001 (reuse the TypeScript compiler API); ADR-0006 L21-27 (one whole-program job per snapshot in an offscreen worker, persisted shards; `@typescript/vfs` and a resident tsserver considered and not proposed) |
| 4 | Compare scip-typescript feasibility | PASS (decision recorded; not built or run) | `docs/discovery/analyzer-survey-2026-12.md` L57-59 and L162: scip-typescript NO-GO in the extension, REJECT as duplicating the TypeScript engine; `docs/engineering/evidence/CIB-119/README.md` L43; ADR-0006 L27. Limit: a desk comparison of metadata and architecture, no SCIP output was generated or sized |
| 5 | Depends on: fixtures task | PASS | RESULTS L26-48 (corpus v2, 33 labeled symbols), `docs/discovery/CORRECTIONS.md` |
| 6 | Objective: definition answered | PASS (node, tiny set; production path scored on repo fixtures) | RESULTS L15-18 (precision 1.0); ADR-0006 L11 (30 definition and alias usages, all answered, none wrong). Not a browser worker |
| 7 | Objective: references answered | NOT_VERIFIED | Spike: findReferences timed on a tiny node project only. ADR-0006 L14: references shards not implemented; L11: references not scored |
| 8 | Objective: hover answered | NOT_VERIFIED | ADR-0004 L43 and ADR-0006 L53: no hover scorer, label or fixture exists |

## Gaps and exact owner action

1. Items 1b, 7, 8 (browser worker measurements, references and hover accuracy): needs real Chromium with the production offscreen analyzer, a measurement harness and a hover scorer. Heavy work, so it requires an ADMIT from `scripts/memory-admission.py check --weight heavy`, and it overlaps the open ADR-0006 NOT_VERIFIED list (idle memory V5, release within 30 s, cancel 250 ms). No founder decision is needed to run it; it is a separate ticket's worth of work, not a docs change.
2. Founder/owner decision (not made here): either (a) keep CIB-12 open until 1b, 7 and 8 are measured, or (b) accept the production CIB-28 path as superseding the spike, close CIB-12, and record 1b, 7 and 8 as DEFERRED to the owning tickets (ADR-0006 NOT_VERIFIED list) with a named owner and trigger. Per the criteria policy, DEFER must be recorded on the ticket and never reported as PASS; WAIVE or REMOVE of a written criterion is a founder packet.
3. Item 2 gap (alias accuracy number): optional; a heldout alias scorer run is already DEFERRED to CIB-23 in ADR-0006 L53.

## Recommendation (not a transition)

KEEP_OPEN. Written acceptance (numbers, tsconfig findings, recommendation) is met at node level only; the browser-worker part of the objective is NOT_RUN. This matches Jira comment 31717. The Jira state is consistent with the repo: no status change is recommended unless the owner takes option 2(b). No small docs or test change closes any gap, so none was made beyond this record.
