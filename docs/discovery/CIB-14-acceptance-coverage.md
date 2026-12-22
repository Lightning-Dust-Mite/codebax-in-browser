# CIB-14 acceptance coverage (MV3 lifecycle, offscreen/worker, OPFS/IndexedDB feasibility)

Status: **Proposed** reconciliation note, 2026-12-22. It decides nothing, adds no measurement and approves nothing. `READY_FOR_RELEASE` is false. Base: `mvp-1.1` at `e745018b`. Jira: CIB-14. Labels: PASS, NOT_RUN, NOT_VERIFIED, DEFERRED as used across this repository; a pointer to a measurement is not a re-run of it.

CIB-14's acceptance is "measured results, recommended execution topology, store-policy notes". The store-policy note is `chrome-web-store-policy-note.md` (its section 6 says the other two items are not covered there). This note records where the other two items live, what has been added since they were written, and what remains open.

## 1. Measured results

| Question | Where it is measured | Status |
|---|---|---|
| Does the MV3 service worker terminate on idle, and is state lost? | `RESULTS.md` "CIB-14: MV3 service-worker idle termination, valid measurement" (Chrome for Testing 143, no debugger): start 1 at t0, start 2 at t0+45.3 s. Termination instant not measured (bounded at 45 s). | PASS-as-measured, n=1; instant NOT_VERIFIED |
| Cold versus warm service-worker click round trip | `RESULTS.md` "CIB-14/16: real-extension click path, warm vs cold service worker" (n=2 cold ~147 ms; warm 3.7 to 24.8 ms). | PASS-as-measured, small n; hypothesis feeding ADR-0002 decision 2 |
| Analyzer residency and reclamation, page versus offscreen document | `RESULTS.md` "CIB-14/16: browser process-tree RSS attribution ..." and "CIB-14/16: analyzer in an extension OFFSCREEN document, RSS across closeDocument". Coarse process-tree RSS: n=1 for the page-hosted cases, n=2 for the offscreen document (+43 and +71 MB; closeDocument released memory over about 30 s, at the boundary of the 30 s release objective). | measured, coarse; the V2 criterion is CIB-20 and is NOT_VERIFIED there |
| Persistent index lookup cost in IndexedDB | `RESULTS.md` "Architecture hypothesis test: persisted occurrence->definition index" (prototype: definitions only, lookup p95 0.2 ms). | prototype only |
| Real shard-store read latency, quota/LRU behaviour and touch cost (headless Chrome for Testing 143, real `shardStore`, not an extension origin) | New since the CIB-14 text was written: `docs/engineering/evidence/CIB-30/touch-ab-2026-12-17.md` (six repeats on one host, real `shardStore`, awaited versus deferred versus contended LRU touch; the lookup goal P95 <= 1 ms stays NOT_VERIFIED and the 256 KiB class was observed above 1 ms) and `quota-lru-repeat-1.0/1.1-2026-12-14.md`. | measured on one non-idle machine; not independent samples |
| OPFS as a storage option | Only a small preliminary probe: `RESULTS.md` "CIB-14/15 prelim: minimal MV3 extension probe" (extension page, headless, n=1): OPFS 400 small files write 710 ms / read 246 ms versus IndexedDB 4000 x 4 KiB put in one transaction 315 ms and point get p50 0.1 ms / p95 0.2 ms; its reading is that OPFS small-file-per-record is slower and large shard files would be needed. The review section also calls OPFS/SharedWorker exploration over-engineering. IndexedDB is the store ADR-0007 specifies and CIB-30 measures. | prelim only; large-shard OPFS and OPFS in a real topology NOT_RUN; whether OPFS is wanted is an owner decision |

## 2. Recommended execution topology

`adr/0002-runtime-topology.md` is the recommendation (status: ACCEPTED as direction; decision 7, the operational definition of "cold click", is PROPOSED pending founder confirmation; items marked hypothesis or V-condition must be validated before MVP1 release). `adr/0002-addendum-offscreen-permissions.md` records the implemented manifest and offscreen skeleton, and `adr/0007-shard-store.md` the store. The CIB-30 results above are the first real-store evidence for the storage half of that topology: the read path was optimised from them (#780) and the remaining 256 KiB-class gap is an owner decision (founder packet 2q, kept in the campaign directory, not in this repository).

## 3. What is still open for CIB-14

1. Founder confirmation of ADR-0002 decision 7 (owner-only).
2. Owner decision on the 256 KiB shard goal (CIB-30, packet 2q): it changes whether the topology's storage half meets its stated lookup budget.
3. OPFS: only the small prelim probe above exists; either measure large-shard OPFS or explicitly drop it from the acceptance wording (owner decision; not measured here).
4. Idle-host repeat of the six-run set (not requested; the host load in the CIB-30 note was 4.5 to 7.3).

No acceptance criterion is closed by this note, and CIB-14 stays in its current status.
