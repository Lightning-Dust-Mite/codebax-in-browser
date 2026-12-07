# ADR-0017: Golden user journey regression protection: test strategy

Status: PROPOSED (slice 1; a stacked PR on #290; independent review pending)
Date: 2026-12-07
Ticket: CIB-102 (epic CIB-101)
Scope: how the real user journey of CIB-99 (index, progress, Partial text, next lookup without reload, Dismiss, Escape, the experimental
Tier A label, Open on the same-commit URL) is protected against regression. Not in scope: any accuracy claim of Tier A (experimental,
NOT_VERIFIED, unchanged).

> **Numbering.** ADR ids are stable and unique; 0017 was the next free number on `main`, on #290 and on every remote branch at the time of
> writing.

## 1. Context

CIB-99 fixed three live frictions (the next click after indexing, Dismiss/Escape on a finished view, an untrue Partial sentence). Each was
found only by a human running a real Chrome on github.com. The hosted harness (`tools/chrome-e2e`, CIB-28 to CIB-99) already drives the
journey in a real browser on a fixture, but its checks are inline assertions inside one 1,300-line phase, judged by helpers in the same
tree as the test, with no stable scenario ids, no per-scenario status, no live layer, and no report a human can read in one screen.

## 2. Decision

1. **Reuse the existing harness; add no framework.** A thin layer (`tools/chrome-e2e/golden/`) holds a hand-written scenario registry with
   stable ids and literal expected outcomes, pure judges, a status model and a CLI. G1 re-judges what the existing harness observed
   (its `indexFlowTrace` and index-flow assertions); no browser code was duplicated.
2. **Literal expectations independent of production code.** Expected texts, button sets, line numbers and URLs are typed into the registry.
   Nothing is imported from `apps/extension`, and no expectation is derived from a build.
3. **Three layers with different trust.** G1 deterministic fixture (can gate PRs); G2 live github.com at a pinned commit (real network and
   DOM, rate-limit bound, never a required check, infrastructure failure is BLOCKED); G3 real device (placeholder, NOT_RUN).
4. **Honest statuses.** PASS, FAIL, BLOCKED, NOT_RUN are never merged; a mandatory scenario that did not run is not a pass; declared
   gaps are visible in every summary. Exit codes 0, 1, 2, 3.
5. **Retries only for infrastructure**, bounded, recorded; a judged flow is never retried, so a product failure cannot be hidden by a rerun.
6. **Negative controls are part of the suite**: tampered expectation, wrong-commit URL, and a build with the CIB-99 re-ask removed must
   make it FAIL.
7. **Change control** for the golden files: never weaken or skip to pass; explanation, regression analysis, independent review, and
   founder authorization when a guarantee changes (see `docs/engineering/GOLDEN-JOURNEYS.md`).

## 3. Alternatives considered

| Option | Why not (for now) |
|---|---|
| A new browser framework (Playwright) | Adds a dependency and a second browser stack beside the pinned Chrome for Testing + raw CDP harness that already carries the CSP, network and provenance evidence. No new dependency without approval. |
| Extend `ghPhase.mjs` with more inline assertions | Keeps the stable-id, status and report problems, and the file is concurrently edited by another change. |
| Unit tests of the controllers only | They passed before CIB-99 was fixed: the defects were in the wiring between the worker answer, the shard client and the view. |
| Make live G2 a PR check | Depends on GitHub's availability, rate limit and DOM; would make PRs flaky. Kept manual or scheduled. |

## 4. Consequences and limits

- G1 depends on the harness's fixture; G1 does not press Escape on a finished view or Open (declared gaps `GJ-TS-NEXT-003`,
  `GJ-TS-OPEN-001`), takes no screenshot inside the index flow and samples no progress. G2 covers all three. Closing the G1 gaps needs
  edits to `ghPhase.mjs` (follow-up, CIB-103).
- The G1 full run is the whole harness (parent and Tier A switch-ON child, two 61 s call-budget waits each): about 10 minutes locally.
- G2 depends on live GitHub: its DOM (`#LC4`, the code lines), its rate limit and its availability. DOM drift is reported FAIL, not BLOCKED.
- Wiring G1 into CI needs a change to a protected workflow file; the exact diff is in the document; commit 28da300 is pushed but unverified on hosted CI.
- Tier A behaviour is experimental: passing this suite says the reviewed journey still happens, nothing about definition accuracy.
- Measured runtime and resource cost is recorded in `docs/engineering/GOLDEN-JOURNEYS.md`; no token-saving figure is claimed.
