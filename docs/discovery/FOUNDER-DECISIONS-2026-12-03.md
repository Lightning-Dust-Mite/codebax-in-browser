# Founder decisions of 2026-12-03 (CIB-33 packet and continuation)

Recorded from the founder's message "CIB — FOUNDER DECISION PACKET AND CONTINUED AUTONOMOUS EXECUTION". The Jira CIB-33 comment 31432 is cited as carrying the full text (not verifiable from this repository). This file is the repository record; it adds no founder decision of its own (the engineering choices it names, such as happy-dom 21.0.4, are marked as such).

| # | Topic | Decision |
|---|---|---|
| 1 | Dependencies | APPROVED WITH CONDITIONS: `typescript` 5.9.3; one of `happy-dom` or `jsdom` (dev; happy-dom 21.0.4 is an engineering choice made in PR #75, not a founder decision); `fake-indexeddb` (dev). Analyzer code and assets isolated from the content script and background; test dependencies never shipped; licence and vulnerability checks. |
| 2 | Permissions | APPROVED, narrow: `offscreen`, `https://codeload.github.com/*`; no telemetry, uploads or other hosts; negative security tests and network-capture evidence required; broader permissions need separate authorization. |
| 3 | Navigation | Constructor call: class is the default definition target, hover may show constructor signatures. Unresolved import: abstain with an explicit indication. Find-references line context on demand from the local snapshot. Heldout ground truth is not modified to favour an implementation. |
| 4 | Memory and build budgets | PROVISIONAL: about 25k LOC build peak 512 MiB, next tier investigate 1 GiB. Idle <= 30 MiB, reclamation <= 30 s, cancel <= 250 ms, content-script budgets unchanged. Measure incremental attributable memory; tiers 25k/100k/500k LOC only where resource-safe. |
| 5 | Corpus size cap | Frozen 40+40 corpus and the 100,000 KB proxy cap accepted for MVP1 with limitations (scope claims to the sampled population, no generalisation to large repositories, selection-bias evidence kept, follow-up CIB-56). |
| 6 | Statistics | Confidence-bound acceptance with clustering, weights, effective n, abstention/coverage, label uncertainty and multiplicity; adjusted Clopper-Pearson needs independent statistical review (CIB-58); targets unchanged (definition precision >= 99%, reference precision >= 99%, reference recall >= 95%); otherwise NOT_VERIFIED plus the strongest narrower claim; no interval for clustered or weighted data is called exact. |
| 7 | Adjudication | Agent adjudication approved as the routine workflow; human spot-check optional and non-blocking; results labelled agent-adjudicated and human-unverified; agreement is not label accuracy. |
| 8 | Indexed cold click | Keep <= 100 ms with P95 AND max; headed real-browser multi-file multi-symbol runs, at least 200 headed measurements before any P99-versus-max distinction; variant A does not pass. |
| 9 | Unindexed first index | Numeric budget deferred until measured; progress, responsiveness, cancel <= 250 ms, no unsolicited indexing, size tiers mandatory. |
| 10 | Routine architecture | Delegated to engineering (storage, IndexedDB, transport, cache, VFS, interfaces, build, serialization, resource-aware indexing). |
| 11 | Resources and continuation | Admission is never overridden; heavy work sequential; no terminating other applications; a verified host-local continuation mechanism is required (CIB-57, `docs/engineering/CAMPAIGN-CONTINUATION.md`). |
| 12 | Campaign | Continue MVP 0.0 to 3.0; `READY_FOR_RELEASE` stays false until every mandatory gate is genuinely satisfied. |
