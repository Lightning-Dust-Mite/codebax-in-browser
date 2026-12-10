# RECON-2026-12-09: reconcile-and-close audit, batch 4

Extends the batch 1 to 3 indexes (`README.md`, `README-batch2.md`, `README-batch3.md`, none modified). Base `origin/mvp-1.1` at `0c829472`; mvp-1.0 evidence (PRs #433, #439, #441, #442) read at `origin/mvp-1.0` `b36f03d7`. Read-only against Jira (read 2026-12-10); docs only; nothing was run, merged or transitioned. Per-ticket files use the batch 1 to 3 format. Hosted CI conclusions and independent reviews on the merged PRs were read with `gh pr view` and `gh run view` (read only). The eight tickets are ELIGIBLE_NOW or In Progress in the backlog reconciliation of 2026-12-09 (a campaign-local file), have merged PRs and had no audit file.

| Ticket | Jira status | Criteria PASS / not met | Recommendation | Exact missing item |
|---|---|---|---|---|
| CIB-157 | To Do | Evaluation with MEASURED and NOT_VERIFIED labels, recommendation, permission delta, own-ADR rule, ADR-0016 and ADR-0005 relationship, all scope items PASS (PR #358, review PASS) | DONE_OK | none; conditions: research record only, recommendation not an accepted decision, experiment data cited from outside the repository |
| CIB-40 | In Progress | Import boundaries, built-output scan, size gate, seeded violation (hosted run 46973475137 failed as designed), ADR-0020 PASS (PRs #359, #398) | DONE_OK | none; conditions: heuristic text scan; engine-included and Firefox builds NOT_RUN (not written criteria) |
| CIB-43 | To Do | Threat model and options written (ADR-0021 PROPOSED); tests, real-browser revocation, security review NOT_RUN; in-product label NOT_VERIFIED | KEEP_OPEN | Acceptance of ADR-0021 with the chosen option, independent security review, in-product unsupported label, items 3 and 4 recorded N/A or DEFERRED |
| CIB-63 | In Progress | Desktop Chromium, Firefox 161.0.1, WebKit reports and mapping PASS (PRs #357, #451); simulator and device NOT_RUN; Worklet, extension lifecycle, quota and eviction not probed; `runtime-capabilities.md` run table stale | KEEP_OPEN | Simulator or device runs or DEFERRED with owner and trigger; uncovered probe items; refresh the document; WebKit OPFS verdict; CIB-61 and CIB-62 dependency |
| CIB-120 | To Do | TS and Python contract suites, routing, UTF-16, typed errors, migration plan PASS (PRs #374, #453); real Pyright NOT_RUN; zero-initialization NOT_VERIFIED; honest unsupported UX DEFERRED | KEEP_OPEN | Real Pyright column or SIMPLIFY, M2 and M4 zero-init, M3 UX or recorded DEFER, ADR-0018 acceptance |
| CIB-24 | In Progress | Scorer rules, TS examples and TS negatives PASS (PR #442 on mvp-1.0); ADR-0004 still PROPOSED; Python analyzer-level negatives NOT_VERIFIED; hover DEFERRED | KEEP_OPEN | ADR-0004 approval, Python analyzer negatives or SIMPLIFY, open rule decisions recorded, #442 propagated to mvp-1.1 |
| CIB-26 | In Progress | Adversarial fixtures, caps documented, rate limit, tests in CI PASS (PRs #373, #441); cancel 250 ms NOT_VERIFIED; four-host allow-list DEFERRED; exclusion report NOT_VERIFIED | KEEP_OPEN | Real-browser cancel measurement and plumbing, allow-list text decision, cap confirmation, one real codeload smoke, exclusion coverage evidence |
| CIB-32 | In Progress | Manifest lint, forged-sender (unit) and XSS fixtures (unit) PASS; licence scan PASS; vulnerability scan PARTIAL (website advisories fixed by #458, gate not re-run); network capture, telemetry, CSP review NOT_VERIFIED | KEEP_OPEN | Real-browser network-capture, no-telemetry check, vulnerability gate re-run on a combined head, written CSP review, forged-message scope beyond the service worker, owner CI wiring |

Totals: 2 DONE_OK recommended (CIB-157, CIB-40), 6 KEEP_OPEN (CIB-43, CIB-63, CIB-120, CIB-24, CIB-26, CIB-32). Neither DONE_OK is unconditional.

## Cross-cutting findings

- Evidence for CIB-24, CIB-26 and CIB-32 lives partly on mvp-1.0 only (#433, #439, #441, #442); the CIB-24 and CIB-32 audit documents are not yet on mvp-1.1, so closure on the 1.1 branch depends on the propagation ledger.
- Jira comments 32160 (CIB-63), 32180 (CIB-120) predate PRs #451 and #453 and understate the delivered evidence; they were not edited.
- Stale text: `docs/discovery/mobile/runtime-capabilities.md` L7-L19 still says no probe result exists and Firefox 144.
- Independent exact-head reviews (`OWNER-MERGE-REVIEW ... verdict=PASS blocking=0`, read from PR comments, records live on the PRs): #358 `4d4e9273`, #359 `c72d0d2a`, #398 `d1bced00`, #357 `bc577c63`, #451 `c6cfdc40`, #374 `07565e07`, #453 `f5d29dad`, #377 `bb6b7ab1`, #442 `12fe70f7`, #373 `80808862`, #441 `e071006d`, #363 `dd995462`, #439 `f28b1f88`.

Notes: no ticket was transitioned or commented. Heavy work was not run.
