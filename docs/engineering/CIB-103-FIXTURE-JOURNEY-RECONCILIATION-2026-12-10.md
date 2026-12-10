# CIB-103 fixture-layer journey reconciliation (2026-12-10)

Base: origin/mvp-1.1 at e4a5f815. Question: which hover, stale and partial golden journeys are still uncovered at the fixture layer (no real browser)?

| Journey | Status at the fixture layer | Evidence |
|---|---|---|
| GJ-TS-STALE-001 | Already covered. Judged from a real recorded G1 run plus mutations (chip missing, navigation, worker request) | `tools/chrome-e2e/golden/stalePartial.test.mjs`, `fixtures/g1-stale-partial-observed.json` |
| GJ-TS-PARTIAL-001 | Already covered, same file (member text, worker reply, click mutations each FAIL) | same |
| GJ-TS-HOVER-001 | Not coverable honestly. The expected hover behaviour is not specified (`scenarios.mjs` declared gap; matrix row `TS-HOVER-CHROME` is NOT_VERIFIED). Writing a literal now would invent the contract. Shard-level hover behaviour is already unit-tested (`hoverShard.test.ts`, `indexer/ts/hover*.test.ts`) but those are not journey evidence | `docs/engineering/GOLDEN-JOURNEYS.md` scenario table |

Result: nothing further is achievable at the fixture layer without a product decision. No golden journey, gate or threshold was changed.

## Remaining, with owner action

- GJ-TS-HOVER-001: NOT_VERIFIED. Owner action: specify the expected hover content for a fixture token (a literal), then add a G1 assertion in `ghPhase` and a judge in `scenarios.mjs`; a real-Chrome run is required.
- Real-Chrome G1 run: NOT_RUN (memory-admission REFUSED heavy: disk gate tier low). Command: `pnpm test:e2e:golden:typescript` after `python3 scripts/memory-admission.py check --weight heavy` returns ADMIT.
- CI wiring (C5, protected workflow) and Python live lane (C4) are unchanged and remain owner actions.
