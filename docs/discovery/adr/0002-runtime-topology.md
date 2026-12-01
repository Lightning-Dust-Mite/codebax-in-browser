# ADR-0002: Runtime topology (status: ACCEPTED as direction; each numbered condition must be validated by an MVP1 task before MVP1 release)

## Measured constraints (RESULTS.md)
- MV3 service worker terminates when idle (45 s; start counter 1->2, no debugger).
- Cold SW wake on the click path: round trip ~147 ms vs warm 2-5 ms (n=2, local page, headless, fast x86).
- Resident analyzers: +64..+189 MB process-tree RSS (pyright worker +92, ty_wasm in page +189); wasm in a page cannot be reclaimed; worker.terminate() in a long-lived renderer returned about half within 30 s; offscreen closeDocument let helper processes exit in ~21-30 s (coarse RSS).
- Persisted occurrence index: 10.8 B/LOC raw, IndexedDB lookup p95 0.2 ms, JS heap 1.7 MB (25k LOC TS repo).
- Source download works only from extension contexts (codeload ACAO restricted); 60 req/h unauthenticated API.

## Decision
1. **Content script**: tiny dormant bootstrap (target <=5 KB gz) matches github.com/* (GitHub is an SPA) and does nothing until a supported blob/PR route with a resolvable commit SHA; lazy chunk (<=50 KB gz total) loads on first modifier/hover intent. No React in the page runtime. Shadow DOM for UI.
2. **Click path never waits for a service-worker cold start**: the current file's definition shard (KBs) is loaded into content-script memory when the file view is ready/on hover intent; clicks answered from memory. Shard transport to evaluate: (a) SW prefetch at page idle, (b) `chrome.storage.local` readable from the content script without waking the SW, (c) extension iframe owning IndexedDB only if both fail. Content-script IndexedDB is the page origin's and is NOT used. Keepalive hacks are rejected.
3. **Service worker**: stateless control plane (routing, permission checks, job scheduling, checkpoints in storage); every message must tolerate cold start.
4. **Analysis**: only in an extension offscreen document (reason WORKERS) hosting a bounded worker, created for an explicit/consented indexing job and closed immediately after; never wasm in the page; one heavy job per machine, deduped by snapshot key across tabs; cancel <=250 ms ack; checkpoints.
5. **Index**: immutable snapshot-keyed shards (host+repo id+commit SHA+config fingerprint+analyzer id/version+schema version), compact private format with SCIP import/export evaluated; per-file definition shards + lazily loaded inverse shards for references + per-symbol signature table for hover (no live analyzer for hover). Index keys designed for future incremental/diff indexing.
6. **Scope**: in-repo symbols only; external symbols labelled "external"; no dependency fetching (keeps the network allowlist); missing deps reported as unresolved.
7. **Operational definition of "cold click"** (clarification, objective NOT weakened): index for the SHA persisted, SW terminated, time from pointerdown to navigation/panel painted, real github.com headed Chrome, 4x CPU throttle, P95 over >=30 runs, <=100 ms. First navigation on an UNINDEXED SHA is a separate SLO with progress UI (tarball download alone ~1.6 s). If the founder meant the unindexed case, that is a product decision to be raised once, with this evidence.

## Validation conditions (become first MVP1 tasks)
V1 cold-click prototype on real github.com under the definition above. V2 offscreen reclamation with private-dirty footprint, 10 cycles, headed, other extension frames open. V3 shard transport (a)/(b)/(c) comparison. V4 DOM-drift/SPA contract tests against live GitHub. V5 idle attributable memory <=30 MiB per supported tab, same-snapshot extra tab <=2 MiB.
