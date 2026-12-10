# ADR-0002: Runtime topology (status: ACCEPTED as direction; decision 7 is PROPOSED pending founder confirmation; every item below marked hypothesis or V-condition must be validated by an MVP1 task before MVP1 release)

## Measured constraints (RESULTS.md)
- MV3 service worker restarted after a 45 s idle window (start counter 1->2, no debugger); the termination instant itself was not measured.
- Cold SW wake on the click path: round trip ~147 ms (n=2) vs warm round trips 3.7-24.8 ms in the same runs and 2.0-2.1 ms for the query right after the cold one (local page, headless, fast x86; RESULTS.md click-path table).
- Resident analyzers: +43..+189 MB process-tree RSS (pyright worker +92 in a page-hosted worker; pyright in an offscreen document +43 and +71 in two runs; ty_wasm in the page thread +189, page thread only); wasm in a page cannot be reclaimed; worker.terminate() in a long-lived renderer returned about half within 30 s; after offscreen closeDocument run 2 reached 6 processes/341 MB at +30 s, run 1 still had 7 processes/393 MB at +30 s (coarse whole-tree RSS, headless). The <=30 s release objective is therefore NOT yet demonstrated.
- Persisted occurrence index: 10.8 B/LOC raw for DEFINITIONS ONLY on one 25k-LOC TS repo (completeness unverified; references need an inverse index ~2x; hover not indexed), IndexedDB lookup p95 0.2 ms, JS heap 1.7 MB (JS heap only, not private memory).
- Source download works only from extension contexts (codeload ACAO restricted); 60 req/h unauthenticated API.

## Decision
1. **Content script**: tiny dormant bootstrap (target <=5 KB gz) matches github.com/* (GitHub is an SPA) and does nothing until a supported blob/PR route with a resolvable commit SHA; lazy chunk (<=50 KB gz total) loads on first modifier/hover intent. No React in the page runtime. Shadow DOM for UI.
2. **Click path should never wait for a service-worker cold start (HYPOTHESIS until V3 runs)**: the current file's definition shard (KBs) is loaded into content-script memory when the file view is ready/on hover intent; clicks answered from memory. Shard transport to evaluate: (a) SW prefetch at page idle, (b) `chrome.storage.local` (untested claim: readable from the content script without waking the SW; note it must never hold credentials, see threat model T4), (c) extension iframe owning IndexedDB only if both fail. Content-script IndexedDB is the page origin's and is NOT used. Keepalive hacks are rejected.
3. **Service worker**: stateless control plane (routing, permission checks, job scheduling, checkpoints in storage); every message must tolerate cold start.
4. **Analysis**: only in an extension offscreen document (reason WORKERS) hosting a bounded worker, created for an explicit/consented indexing job and closed immediately after; never wasm in the page; one heavy job per machine, deduped by snapshot key across tabs; cancel <=250 ms ack; checkpoints.
5. **Index**: immutable snapshot-keyed shards (host+repo id+commit SHA+config fingerprint+analyzer id/version+schema version), compact private format with SCIP import/export evaluated; per-file definition shards + lazily loaded inverse shards for references + per-symbol signature table for hover (no live analyzer for hover). Index keys designed for future incremental/diff indexing.
6. **Scope**: in-repo symbols only; external symbols labelled "external"; no dependency fetching (keeps the network allowlist); missing deps reported as unresolved.
7. **PROPOSED operational definition of "cold click"** (clarification, objective NOT weakened; the raw founder objective "cold click <=100 ms" stays the acceptance criterion and acceptance requires BOTH the P95 and the max of the measured runs to be <=100 ms until the founder confirms a different statistic (the proposal below uses P95 over >=30 runs only as a reporting basis); needs founder confirmation, recorded in HANDOFF as one packet): index for the SHA persisted, SW terminated, time from pointerdown to navigation/panel painted, real github.com headed Chrome, 4x CPU throttle, P95 over >=30 runs, <=100 ms. First navigation on an UNINDEXED SHA is a separate case with progress UI (tarball download alone ~1.6 s) and currently has NO numeric budget: owner = founder, state = DEFERRED until proposed (not WAIVED). If the founder meant the unindexed case, that is a product decision to be raised once, with this evidence.

### Diagram: runtime topology (Level 2 visual; text below is canonical; decisions 1-5 as written, nothing here is measured)

```mermaid
flowchart LR
  subgraph PAGE["github.com page"]
    CS["content script<br/>dormant bootstrap, lazy chunk on intent, Shadow DOM UI"]
  end
  SW["service worker<br/>stateless control plane"]
  OFF["offscreen document (WORKERS)<br/>bounded analyzer worker, closed after the job"]
  IDB[("shard storage<br/>immutable snapshot-keyed shards")]
  CS -->|"message; must tolerate SW cold start"| SW
  SW -->|"explicit or consented indexing job"| OFF
  OFF -->|"checkpoints and shards"| IDB
  SW -->|"permission checks, scheduling"| IDB
  IDB -->|"definition shard into memory on hover intent"| CS
```

Text description. The content script lives in the page and does nothing until a supported file route. It sends messages to the service worker, which only routes, checks permissions and schedules jobs. Analysis runs only in an offscreen document that hosts a bounded worker and is closed right after the job; wasm never runs in the page. The index is stored as immutable shards, and the current file's definition shard is loaded into content-script memory so a click is answered without waiting for a service worker cold start (HYPOTHESIS until V3; the shard transport is still undecided). Status: Proposed; each arrow is NOT_VERIFIED until the V1 to V4 conditions below run.

## Validation conditions (become first MVP1 tasks)
V1 cold-click prototype on real github.com under the definition above. V2 offscreen reclamation: analyzer processes reclaimed <=30 s after closeDocument (HVDL-39 resource-release objective), measured with private-dirty footprint, n>=10 cycles, headed, other extension frames open; no growth over 100 navigation cycles. V3 shard transport (a)/(b)/(c) comparison. V4 DOM-drift/SPA contract tests against live GitHub. V5 founder budget (HVDL-39 section 10): <=30 MiB aggregate incremental memory for one supported tab (stretch <=15 MiB) and <=2 MiB per additional same-snapshot tab, attributing worker/offscreen/renderer memory, not just JS heap.


## Amendment 2026-12-09: V2 incremental-memory control baseline (CIB-16 / CIB-20, founder ruling)

Status: clarification of how V2 is measured. No budget, limit or condition above is relaxed. This amendment records a measurement definition only and claims no PASS.

**Ruling.** The analyzer's incremental memory is measured against a lifecycle-matched, alive-process control baseline.

**Lifecycle-matched alive-process control, defined.** A control run is lifecycle-matched to a test mode when all of the following hold:
1. Same browser build, flags, host and extension package as the test run, and the same settle procedure before cycle 1.
2. Same cycle schedule: the same number of cycles, the same event timeline (the same synthetic "close" marker time, the same sample offsets of +0, +10, +20, +30 and +45 s after it), and the same total duration.
3. Same extension-process lifecycle: the extension service worker is kept alive for the whole duration by the same measurement-only keep-alive ping the test mode uses (for the `keepalive` test mode), so the control process is alive at every sample point and is never an exited process.
4. No offscreen document and no analyzer worker is ever created in the control.
5. Per sample offset, the control value is the extension-process (`renderer+ext`) footprint at that offset, taken the same way (macOS `footprint`, per process). A process that exited is not a valid control sample: if the control process is not alive at an offset, that offset has no control value and the run is invalid for comparison (it is reported NOT_VERIFIED, never read as 0).

**What is compared.** Incremental memory at an offset = test extension-process footprint minus the matched control's footprint at the same offset. A mode where the extension process exits (`normal`, `close_during`, `cancel`) keeps the existing rule: an exited process counts as 0 released, with the caveat already recorded in V2-RESULTS that the exit is partly the idle service-worker timeout. The matched alive control is mandatory for the `keepalive` mode and for any other reading that depends on a live process.

**Preserved unchanged.**
- Release within 30 s (`BUDGETS.releaseMs`), counted in at least 9 of 10 cycles.
- Incremental memory at or below matched control plus 10 MB.
- 30 MiB idle budget per supported tab (and 2 MiB per additional same-snapshot tab).
- No monotonic growth over 100 navigation cycles.
- Cancellation (250 ms acknowledgement) and second-tab dedupe by snapshot key.
- Analyzer network isolation.

**History retained, not rewritten.** The CIB-20 run of 2026-12-09 (PR #386, `docs/engineering/evidence/CIB-20/v2-reclaim-2026-12-09/`) is reported under both readings: the literal 10 MB threshold (control counted as exited, 0 MB) and the alive-level reading of 31 MB (control alive level 21 MB plus 10 MB). The observed keep-alive result under the literal reading is **FAIL 0/10** (the live process sat at 25-28 MB, above 10 MB). That FAIL stays in the record. The pre-existing `control` mode in that run was not kept alive by the ping, so it exited at +30 s; it is therefore not the lifecycle-matched control defined above.

**Status after this amendment.** The matched-control keep-alive run is NOT_RUN. Until it runs, the keep-alive criterion is NOT_VERIFIED under the new definition and FAIL (0/10) under the literal historical reading. Product-level V2 is NOT_VERIFIED (see `docs/engineering/V2-REMAINING-PLAN.md`).
