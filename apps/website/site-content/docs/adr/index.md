---
title: Architecture decision records
sidebar_position: 21
---

An architecture decision record (ADR) states one design decision, why it was made and what was not verified. ADR ids
are stable and never renumbered. This page is an index: it does not restate the decisions. Each link goes to the full
text on GitHub.

## How to read the table

- **Status** is copied from the ADR's own header and may be abridged. It is the author's status on the day it was
  written.
- **Implementation note** is a separate observation from the code at `main` `063af8a` or from a hosted run. Where a
  header is older than the code, the note says so. Nothing in the note upgrades an ADR's status.
- ADR-0016 and ADR-0017 exist only on the `mvp-1.0` integration branch for now, so their links point there, not at `main`.
- ADR-0018 exists only on the `mvp-1.1` integration branch for now, so its link points there. If it must be renumbered
  because another ADR took `0018` first, this row is updated in the same pull request.
- ADR-0014 (human authorization workflow) is PROPOSED and operational, so it is not listed until it is accepted
  (ADR-0015, section 4).

## Index

| ADR | Topic | Status as written | One-line summary | Implementation note |
|---|---|---|---|---|
| [0001](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0001-build-vs-reuse.md) | Build versus reuse | ACCEPTED with validation conditions; 2026-12-02 | Build an independent extension and reuse existing analyzers. The existing tools it examined (Octohint, GitHub's search-based panel) did not meet the requirements. | Not applicable (decision). |
| [0002](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0002-runtime-topology.md) | Runtime topology | ACCEPTED as direction; decision 7 (cold-click definition) PROPOSED pending founder confirmation; items marked hypothesis or V-condition must be validated before MVP1 release | A tiny dormant content script, a stateless service worker, analysis only in an offscreen document, and immutable snapshot-keyed shards. | Bootstrap, service worker and offscreen entrypoints exist and run in hosted Chrome on fixtures. V1 to V5 (cold click on live github.com, reclamation, memory budget) are NOT_VERIFIED. |
| [0002 addendum](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0002-addendum-offscreen-permissions.md) | Offscreen permission and codeload host | Phase 1 implemented (manifest gate plus inert offscreen document) | Allows exactly the `offscreen` permission and the `codeload.github.com` host, nothing broader. | Enforced by the manifest lint in `src/gates/manifest-lint.ts`. |
| [0003](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0003-python-analyzer.md) | Python analyzer strategy | PROVISIONAL, decided by spike | Pyright's official browser build behind our own virtual file system as primary, `ty_wasm` as fallback. | A Pyright overlay build and a hash-locked engine exist (`py-engine.lock.json`). Accuracy (Gate B) is NOT_RUN. |
| [0003 addendum](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0003-addendum-engine-selection.md) | Python engine selection and dependency vetting | ADR-0003 stays PROVISIONAL for the engine choice | Records the engine evaluation and dependency vetting that back the provisional choice. | See the Python engine evaluation linked from the evidence index. |
| [0004](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0004-navigation-conventions.md) | Navigation conventions | PROPOSED, CIB-24 | What "correct" means for go-to-definition, usages and hover: abstain over wrong, snapshot-scoped answers, external targets are not indexed. | `sameCommitUrl` and the navigation guards follow it. A 2026-12-06 note defines stdlib stub versus external (#241). |
| [0005](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0005-ground-truth-corpus-method.md) | Ground-truth corpus method | PROPOSED, CIB-23 | How accuracy is scored against labels that do not come from the analyzers under test. | The scorer lives in `tools/scorer`. No accuracy result is claimed. |
| [0006](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0006-typescript-indexer.md) | TypeScript indexer | ACCEPTED WITH CONDITIONS by the founder on 2026-12-03; nothing measured in Chromium at that time; phase 1 landed in CIB-28 | The TypeScript compiler runs in the offscreen document and produces the shards. | Real-compiler analysis through production messaging is observed in hosted Chrome on a fixture (assertion `analysis-complete-through-real-messaging`). |
| [0007](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0007-shard-store.md) | Shard store | PROPOSED; implemented in `apps/extension/src/store/` for CIB-30; numeric defaults PROVISIONAL | One IndexedDB database of immutable, snapshot-keyed shards with a completion marker, LRU eviction and per-snapshot deletion. | The header says the store is not wired to any entrypoint. `entrypoints/background.ts` now opens it, so that line is outdated. |
| [0008](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0008-browser-adapters-and-index-providers.md) | Browser adapters and index providers | PROPOSED, CIB-66; an independent review precedes ACCEPTED | A seam for browser capabilities and for swapping index providers. | Not checked for this index. |
| [0009](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0009-true-lazy-delivery.md) | True lazy delivery | Follow-up A implemented and built in CI; load mechanism PROPOSED as browser behaviour; WAR allowlist policy accepted with conditions | The lazy chunk is a separate web-accessible `lazy.js` loaded only after a trusted user intent. Decision 2026-12-06: one chunk (Option A), budget 17920 B gzip. | Delivery is observed once, after intent, in hosted Chrome on a fixture. The budget is enforced (#246); the chunk lint allows three sinks (#247). |
| [0010](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0010-python-analyzer-worker.md) | Python analyzer worker | ACCEPTED for exactly one point (the offscreen `new Worker("/pyWorker.js")` allowance, Option A); everything else PROPOSED | How the Python worker is delivered, linted and started from the offscreen document. | The hosted `chrome-e2e-python` job observes one worker analysing a fixture. Python is not wired to clicks in the TypeScript-only build. |
| [0011](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0011-options-page-index-management.md) | Options page for index management | IMPLEMENTED, built and tested in CI; real-browser behaviour NOT_VERIFIED | An options page that shows what is stored and lets the user clear one repository or everything. | Entrypoint `entrypoints/options` exists. Real-Chrome behaviour is NOT_VERIFIED. |
| [0012](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0012-references-and-hover-shards.md) | Reference and hover shards | PROPOSED; the CBXR codec is implemented in `refShard.ts` | The shard format for references and hover, read only by the service worker usages handler. | Section 12 (PR #267) wires the TypeScript reference producer. Alt-click shows 3 rows in a closed panel on a fixture, and a row click navigates once to the displayed commit (run 47647126048). Python references are not wired. |
| [0013](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0013-displayed-snapshot-identity.md) | Displayed-snapshot identity | PROPOSED; header says nothing is implemented | Validates that an answer belongs to the commit the page shows, using a page-observed SHA that can only make the service worker refuse. | The header is outdated: `pageHint.ts`, `sw/tipReads.ts` and `navigate.ts` exist and run in the click path. Live github.com is NOT_VERIFIED. |
| [0015](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0015-docusaurus-website.md) | Docusaurus website | ACCEPTED as a decision; nothing implemented at the time of writing | Docusaurus in `apps/website`, static output, an allowlist for published documents, no analytics. | The scaffold is merged on the `mvp-1.0` integration branch (pull request #236). No hosted job builds the site (NOT_RUN). |
| [0016](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/mvp-1.0/docs/discovery/adr/0016-missing-external-tsconfig-settings.md) | Resolving missing external tsconfig settings | ACCEPTED-WITH-CONDITIONS; experiment reported 2026-12-07; Tier A eligibility and the serving tag are implemented, nothing is served | An experiment on how a partial index may answer when a package `extends` is missing, and the rule for which hits could be served. | Not yet on `main`: the link points at the `mvp-1.0` integration branch. Serving stays off by default and in release builds, and Tier A accuracy is NOT_VERIFIED. |
| [0017](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/mvp-1.0/docs/discovery/adr/0017-golden-journey-test-strategy.md) | Golden user journey regression protection | PROPOSED | The strategy for permanent end-to-end regression scenarios of the real user journey. | Not yet on `main`: the link points at the `mvp-1.0` integration branch. |
| [0018](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/mvp-1.1/docs/discovery/adr/0018-language-registry-and-provider-contract.md) | Language registry and language-analyzer contract | PROPOSED | A language registry and a contract between the extension and a per-language analyzer, with a migration plan; docs only. | Not yet on `main`: the link points at the `mvp-1.1` integration branch. Nothing is implemented. |

## Reading order for a new engineer

1. ADR-0002 for the shape of the whole system, then the architecture overview in the Developer documentation section.
2. ADR-0009 for how and why code loads lazily, and why the chunk budget is what it is.
3. ADR-0013 and ADR-0004 for what "the right answer" means and how the page's commit is verified.
4. ADR-0006 or ADR-0010 for the analyzer you plan to touch.

## Related

The [evidence index](../evidence/index.md) lists what has been measured. The Developer documentation section explains how
to build, test and contribute.
