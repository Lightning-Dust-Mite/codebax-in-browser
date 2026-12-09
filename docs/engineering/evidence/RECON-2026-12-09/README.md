# RECON-2026-12-09: reconcile-and-close audit, batch 1

Base `origin/mvp-1.1` at `5f8a2190`. Read-only against Jira; docs only; nothing was run, merged or transitioned. Per-ticket files in this directory. PASS requires committed, previously executed evidence; hosted CI is not used as evidence anywhere.

| Ticket | Jira status | Criteria PASS / not met | Recommendation | Exact missing item |
|---|---|---|---|---|
| CIB-10 | In Progress | partial; table FAIL, private/PR NOT_VERIFIED, negatives NOT_RUN | KEEP_OPEN | Per-tool def/ref precision, recall, coverage table on a labeled fixture; private-repo and PR support per tool; shadowing/alias/same-name runs on these tools; HVDL-39 confirmation (at-scale part is CIB-21) |
| CIB-12 | In Progress | node numbers PASS, browser numbers NOT_RUN | KEEP_OPEN | TS LS browser/offscreen worker measurements (bundle load, init, memory, latency); scip-typescript beyond metadata; or owner WAIVE/DEFER as superseded by CIB-28 |
| CIB-14 | In Progress | measured results, topology, permissions PASS; store-policy NOT_VERIFIED | KEEP_OPEN | A store-policy note (nothing located); small-n headless numbers accepted or re-measured |
| CIB-15 | To Do | public paths PASS; private verdict not accepted | KEEP_OPEN | Accepted private-repo verdict (ADR-0021 still PROPOSED, security review pending) and tarball size distribution or DEFER |
| CIB-55 | In Progress | repo evidence none; Jira live record only | KEEP_OPEN | Committed or owner-attested record of the untracked hook and its log; stall limit live observation |
| CIB-74 | To Do | all 4 Acceptance items PASS (QA by limitation); scope (2) partial | KEEP_OPEN | Diagrams for ADR-0002 and ADR-0008, or owner DEFER to CIB-88 on the ticket; then DONE_OK |

Notes: no ticket is DONE_OK. CIB-14 and CIB-74 are one recorded owner decision or one small doc away. A correction to a Jira audit comment: CIB-14 comment 31719 says SharedWorker and WASM-threads availability is not recorded, but `docs/discovery/RESULTS.md` L91-97 records both.
