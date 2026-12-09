# Gate B v3 validation results (CIB-58), evaluated 2026-12-09

**Label (mvp-1.0 copy):** copied unchanged from mvp-1.1. This is simulation output (AI-assisted, human-unverified); the v3 FAIL (V1, V3(b)) stays recorded as written. It is not tied to a repository head: it is identified by the results-directory manifest sha256 given below, so it needs no re-measure on a mvp-1.0 head, but it is not Gate B acceptance evidence.

**Overall: the pre-registered validation is NOT passed. V1 FAILS (8 of 16 cells) and V3(b) FAILS (36 of 60 per-test cells). V2 PASSES (24 of 24). V8(a)-(d) PASS. V3(a), V4, V5, V6, V7, V8(e) and V9 are NOT_RUN in this result set.** The protocol stays DRAFT_PENDING_VALIDATION and labelling stays disabled.

## What this is, and is not
- A **SYNTHETIC validation of the statistical procedure only** (type-I error, coverage, power and negative controls of the frozen Gate B decision rule on simulated populations). It makes **no accuracy claim about any analyzer**. No real label, draw, agreement file, analyzer output or heldout tree was read.
- The protocol (`docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md`) is **DRAFT**, **labelling is DISABLED**, Gate B remains NOT_VERIFIED.
- The statistical method and this evaluation are **AI-assisted and HUMAN-UNVERIFIED**. **No human statistician has reviewed, approved or signed** the protocol, the simulators or these results.
- The independent Codex cross-family review (protocol section 9.2 V9 / 9.3): **NOT_RUN** (sandbox block; owner action needed).
- Human statistician sign-off: **absent**.
- Founder design-point decisions remain **open**: the 1/3 versus 1/4 power design alternative (O-C) and the 8-repository partial-bucket floor (O-E).
- Criteria and critical values are those frozen in section 9.2 and pinned in `power_analysis.validation_critical_values`; nothing was altered, tuned, or re-run with other seeds after the result was seen. The `failed` flags in the results were independently recomputed from the counts with the repo's own `power_analysis.critical_count` and `corpus_stats.cp_lower` (read-only); all 104 flags matched.

## Per-check status
| check | status | one-line result |
|---|---|---|
| V1 type-I error, full rule | **FAIL** | 8 of 16 cells reach the critical value 134 of 2,000; every failed cell has rho_repo = 0.05 (FWER 0.10 to 0.35); all 8 cells with rho_repo = 0 pass |
| V2 coverage | PASS | 24 of 24 cells below their critical values (max observed rate 0.0208 at alpha 0.05) |
| V3(a) deff sensitivity | NOT_RUN | not in the results; no driver job, only the library function `run_neff_sensitivity` exists |
| V3(b) power, full rule | **FAIL** | 36 of 60 per-test cells have lower99 below threshold; all 20 cells at rho_repo = 0 pass; 16 of 20 at rho_repo = 0.01 fail; 20 of 20 at 0.05 fail |
| V4 sampling weights | NOT_RUN | not in the results (library function only; smoke run was a pipeline proof, not a result) |
| V5 label-error sensitivity | NOT_RUN | same |
| V6 Holm | NOT_RUN | same (the smoke value is not a V6 result) |
| V7 small-error behaviour | NOT_RUN | same |
| V8(a)-(d) negative controls | PASS | 0 violations in 1,000 runs for each of the four controls (upper99 0.0046) |
| V8(e) high fan-out raises | NOT_RUN | `high_fanout_check` exists but is not a driver job and is absent from the results |
| V9 unit tests and independent AI reviews | NOT_RUN | no cross-family review recorded; Codex review blocked (above) |

## V1: type-I error of the full decision rule (FAIL)
Criterion (frozen): a cell fails iff the number of Holm family rejections under the null reaches the exact critical value, **134 of 2,000** (observed rate 0.067), a one-sided binomial test of FWER <= 0.05 at level 0.01/16. Nominal B = 4,000.

| cell (k, rho_symbol, rho_repo, f) | FWER rejections of 2,000 | critical | observed rate | upper99 | verdict |
|---|---|---|---|---|---|
| k5, 0.1, 0.0, 0.2 | 0 | 134 | 0.0000 | 0.0023 | PASS |
| k5, 0.1, 0.0, 0.9 | 0 | 134 | 0.0000 | 0.0023 | PASS |
| k5, 0.1, 0.05, 0.2 | 656 | 134 | 0.3280 | 0.3530 | **FAIL** |
| k5, 0.1, 0.05, 0.9 | 670 | 134 | 0.3350 | 0.3601 | **FAIL** |
| k5, 0.3, 0.0, 0.2 | 16 | 134 | 0.0080 | 0.0140 | PASS |
| k5, 0.3, 0.0, 0.9 | 16 | 134 | 0.0080 | 0.0140 | PASS |
| k5, 0.3, 0.05, 0.2 | 657 | 134 | 0.3285 | 0.3535 | **FAIL** |
| k5, 0.3, 0.05, 0.9 | 696 | 134 | 0.3480 | 0.3733 | **FAIL** |
| k1, 0.1, 0.0, 0.2 | 0 | 134 | 0.0000 | 0.0023 | PASS |
| k1, 0.1, 0.0, 0.9 | 0 | 134 | 0.0000 | 0.0023 | PASS |
| k1, 0.1, 0.05, 0.2 | 202 | 134 | 0.1010 | 0.1177 | **FAIL** |
| k1, 0.1, 0.05, 0.9 | 217 | 134 | 0.1085 | 0.1257 | **FAIL** |
| k1, 0.3, 0.0, 0.2 | 4 | 134 | 0.0020 | 0.0058 | PASS |
| k1, 0.3, 0.0, 0.9 | 5 | 134 | 0.0025 | 0.0065 | PASS |
| k1, 0.3, 0.05, 0.2 | 215 | 134 | 0.1075 | 0.1246 | **FAIL** |
| k1, 0.3, 0.05, 0.9 | 208 | 134 | 0.1040 | 0.1209 | **FAIL** |

**Failed cells (8):** `k5|rs0.1|rr0.05|f0.2` (656), `k5|rs0.1|rr0.05|f0.9` (670), `k5|rs0.3|rr0.05|f0.2` (657), `k5|rs0.3|rr0.05|f0.9` (696), `k1|rs0.1|rr0.05|f0.2` (202), `k1|rs0.1|rr0.05|f0.9` (217), `k1|rs0.3|rr0.05|f0.2` (215), `k1|rs0.3|rr0.05|f0.9` (208). Observed FWER 0.328 to 0.348 for k = 5 and 0.101 to 0.109 for k = 1, against a nominal 0.05 and a critical rate of 0.067. The one-sided 99% Clopper-Pearson lower bound of the failed cell with the lowest count (202 of 2,000, `k1|rs0.1|rr0.05|f0.2`) is 0.0859, well above the nominal 0.05, so the failure is not borderline. All eight cells with rho_repo = 0 pass (maximum 16 of 2,000); for rho_repo = 0 the rule is conservative (counts 0 to 16 against 134).

Marginal per-test counts (DIAGNOSTIC) are in `summary.json`. They are at most the cell FWER count by construction. Cells with k = 1 judge the boundary test `TypeScript:definition_precision` (protocol note: the k = 1 FWER criterion is lenient because TypeScript recall is unassessable).

Caveat that matters for reading the failure (stated in the run plan): repository effects are redrawn each replicate (a superpopulation reading, "stricter than the conditional claim"), while the protocol keeps the claim conditional on the named repositories (R4). The criterion is nevertheless the frozen one and the failure is reported as a failure.

### Mechanism (reviewer-verified; AI-assisted, human-unverified)
This paragraph is the independent reviewer's AI-assisted analysis, not a human statistician's, and is not a measurement made by this run. The reviewer reproduced the failures independently (a real failure, no engine or evaluator bug; reference and fast engine counts identical on two failing cells). Mechanism: the frozen rule has no structural repository-variance term. The Clopper-Pearson component uses the symbol-level design effect only, and the repository bootstrap over about 12 skewed clusters with few errors cannot see the tail. Under a repository-level ICC of 0.05 the realised pooled error rate is below half the target in about 21% of replicates, so the rule passes tests whose realised sample is far better than the true rate. Qualification: the V1 criterion simulates a superpopulation (repository effects redrawn each replicate), whereas the protocol's R4 claim is conditional on the named repositories. That is an estimand mismatch the reviewer flags; it does not change the frozen V1 verdict, which stands as FAIL.

## V2: coverage of the lower bound (PASS)
Criterion: a cell fails iff miscoverages reach 249 of 4,000 (alpha 0.05), 136 of 4,000 (alpha 0.025) or 116 of 10,000 (alpha 0.00833). All 24 cells are below. V2 uses rho_repo = 0 only (the pre-registered grid has no repository term), so V2 passing says nothing about repository correlation.

| cell | miscoverages | R | critical | observed rate | verdict |
|---|---|---|---|---|---|
| rs0.1|f0.2|err0.01|rr0|alpha0.05 | 6 | 4000 | 249 | 0.0015 | PASS |
| rs0.1|f0.2|err0.01|rr0|alpha0.025 | 1 | 4000 | 136 | 0.0003 | PASS |
| rs0.1|f0.2|err0.01|rr0|alpha0.00833333 | 1 | 10000 | 116 | 0.0001 | PASS |
| rs0.1|f0.2|err0.005|rr0|alpha0.05 | 4 | 4000 | 249 | 0.0010 | PASS |
| rs0.1|f0.2|err0.005|rr0|alpha0.025 | 0 | 4000 | 136 | 0.0000 | PASS |
| rs0.1|f0.2|err0.005|rr0|alpha0.00833333 | 0 | 10000 | 116 | 0.0000 | PASS |
| rs0.1|f0.9|err0.01|rr0|alpha0.05 | 3 | 4000 | 249 | 0.0008 | PASS |
| rs0.1|f0.9|err0.01|rr0|alpha0.025 | 0 | 4000 | 136 | 0.0000 | PASS |
| rs0.1|f0.9|err0.01|rr0|alpha0.00833333 | 0 | 10000 | 116 | 0.0000 | PASS |
| rs0.1|f0.9|err0.005|rr0|alpha0.05 | 0 | 4000 | 249 | 0.0000 | PASS |
| rs0.1|f0.9|err0.005|rr0|alpha0.025 | 0 | 4000 | 136 | 0.0000 | PASS |
| rs0.1|f0.9|err0.005|rr0|alpha0.00833333 | 0 | 10000 | 116 | 0.0000 | PASS |
| rs0.3|f0.2|err0.01|rr0|alpha0.05 | 83 | 4000 | 249 | 0.0208 | PASS |
| rs0.3|f0.2|err0.01|rr0|alpha0.025 | 31 | 4000 | 136 | 0.0077 | PASS |
| rs0.3|f0.2|err0.01|rr0|alpha0.00833333 | 16 | 10000 | 116 | 0.0016 | PASS |
| rs0.3|f0.2|err0.005|rr0|alpha0.05 | 44 | 4000 | 249 | 0.0110 | PASS |
| rs0.3|f0.2|err0.005|rr0|alpha0.025 | 9 | 4000 | 136 | 0.0022 | PASS |
| rs0.3|f0.2|err0.005|rr0|alpha0.00833333 | 0 | 10000 | 116 | 0.0000 | PASS |
| rs0.3|f0.9|err0.01|rr0|alpha0.05 | 82 | 4000 | 249 | 0.0205 | PASS |
| rs0.3|f0.9|err0.01|rr0|alpha0.025 | 28 | 4000 | 136 | 0.0070 | PASS |
| rs0.3|f0.9|err0.01|rr0|alpha0.00833333 | 11 | 10000 | 116 | 0.0011 | PASS |
| rs0.3|f0.9|err0.005|rr0|alpha0.05 | 37 | 4000 | 249 | 0.0092 | PASS |
| rs0.3|f0.9|err0.005|rr0|alpha0.025 | 8 | 4000 | 136 | 0.0020 | PASS |
| rs0.3|f0.9|err0.005|rr0|alpha0.00833333 | 1 | 10000 | 116 | 0.0001 | PASS |

## V3(b): power of the full rule at the design alternative (FAIL)
Criterion: `lower99` of the simulated power >= 0.70 per assessable test at rho_symbol 0.3 and >= 0.85 at rho_symbol 0.1 (R = 500 per cell). TypeScript recall is unassessable and not judged.

Per (rho_symbol, rho_repo) group, failed / judged tests: (0.1, 0): 0 / 10; (0.1, 0.01): 8 / 10; (0.1, 0.05): 10 / 10; (0.3, 0): 0 / 10; (0.3, 0.01): 8 / 10; (0.3, 0.05): 10 / 10. At rho_repo = 0.01 only Python reference recall passes (lower99 0.952 to 0.971); the four precision tests fail in every cell. The lowest rho_repo = 0 lower99 is 0.742 (`rs0.3|rr0|f0.2|TypeScript:definition_precision`, threshold 0.70).

| cell (rho_symbol, rho_repo, f, test) | passes of 500 | power | lower99 | threshold | verdict |
|---|---|---|---|---|---|
| 0.1, 0.0, 0.2, Python:definition_precision | 489 | 0.978 | 0.957 | 0.85 | PASS |
| 0.1, 0.0, 0.2, Python:reference_precision | 493 | 0.986 | 0.968 | 0.85 | PASS |
| 0.1, 0.0, 0.2, Python:reference_recall | 500 | 1.000 | 0.991 | 0.85 | PASS |
| 0.1, 0.0, 0.2, TypeScript:definition_precision | 485 | 0.970 | 0.947 | 0.85 | PASS |
| 0.1, 0.0, 0.2, TypeScript:reference_precision | 485 | 0.970 | 0.947 | 0.85 | PASS |
| 0.1, 0.0, 0.9, Python:definition_precision | 500 | 1.000 | 0.991 | 0.85 | PASS |
| 0.1, 0.0, 0.9, Python:reference_precision | 500 | 1.000 | 0.991 | 0.85 | PASS |
| 0.1, 0.0, 0.9, Python:reference_recall | 500 | 1.000 | 0.991 | 0.85 | PASS |
| 0.1, 0.0, 0.9, TypeScript:definition_precision | 499 | 0.998 | 0.987 | 0.85 | PASS |
| 0.1, 0.0, 0.9, TypeScript:reference_precision | 499 | 0.998 | 0.987 | 0.85 | PASS |
| 0.1, 0.01, 0.2, Python:definition_precision | 325 | 0.650 | 0.598 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.2, Python:reference_precision | 334 | 0.668 | 0.617 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.2, Python:reference_recall | 490 | 0.980 | 0.960 | 0.85 | PASS |
| 0.1, 0.01, 0.2, TypeScript:definition_precision | 321 | 0.642 | 0.590 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.2, TypeScript:reference_precision | 340 | 0.680 | 0.629 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.9, Python:definition_precision | 354 | 0.708 | 0.658 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.9, Python:reference_precision | 355 | 0.710 | 0.660 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.9, Python:reference_recall | 493 | 0.986 | 0.968 | 0.85 | PASS |
| 0.1, 0.01, 0.9, TypeScript:definition_precision | 366 | 0.732 | 0.683 | 0.85 | **FAIL** |
| 0.1, 0.01, 0.9, TypeScript:reference_precision | 378 | 0.756 | 0.708 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.2, Python:definition_precision | 257 | 0.514 | 0.461 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.2, Python:reference_precision | 270 | 0.540 | 0.487 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.2, Python:reference_recall | 372 | 0.744 | 0.696 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.2, TypeScript:definition_precision | 263 | 0.526 | 0.473 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.2, TypeScript:reference_precision | 279 | 0.558 | 0.505 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.9, Python:definition_precision | 269 | 0.538 | 0.485 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.9, Python:reference_precision | 282 | 0.564 | 0.511 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.9, Python:reference_recall | 382 | 0.764 | 0.717 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.9, TypeScript:definition_precision | 254 | 0.508 | 0.455 | 0.85 | **FAIL** |
| 0.1, 0.05, 0.9, TypeScript:reference_precision | 262 | 0.524 | 0.471 | 0.85 | **FAIL** |
| 0.3, 0.0, 0.2, Python:definition_precision | 423 | 0.846 | 0.805 | 0.7 | PASS |
| 0.3, 0.0, 0.2, Python:reference_precision | 433 | 0.866 | 0.827 | 0.7 | PASS |
| 0.3, 0.0, 0.2, Python:reference_recall | 500 | 1.000 | 0.991 | 0.7 | PASS |
| 0.3, 0.0, 0.2, TypeScript:definition_precision | 394 | 0.788 | 0.742 | 0.7 | PASS |
| 0.3, 0.0, 0.2, TypeScript:reference_precision | 409 | 0.818 | 0.774 | 0.7 | PASS |
| 0.3, 0.0, 0.9, Python:definition_precision | 459 | 0.918 | 0.885 | 0.7 | PASS |
| 0.3, 0.0, 0.9, Python:reference_precision | 463 | 0.926 | 0.894 | 0.7 | PASS |
| 0.3, 0.0, 0.9, Python:reference_recall | 500 | 1.000 | 0.991 | 0.7 | PASS |
| 0.3, 0.0, 0.9, TypeScript:definition_precision | 426 | 0.852 | 0.811 | 0.7 | PASS |
| 0.3, 0.0, 0.9, TypeScript:reference_precision | 430 | 0.860 | 0.820 | 0.7 | PASS |
| 0.3, 0.01, 0.2, Python:definition_precision | 304 | 0.608 | 0.556 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.2, Python:reference_precision | 302 | 0.604 | 0.551 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.2, Python:reference_recall | 487 | 0.974 | 0.952 | 0.7 | PASS |
| 0.3, 0.01, 0.2, TypeScript:definition_precision | 282 | 0.564 | 0.511 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.2, TypeScript:reference_precision | 313 | 0.626 | 0.574 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.9, Python:definition_precision | 342 | 0.684 | 0.633 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.9, Python:reference_precision | 335 | 0.670 | 0.619 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.9, Python:reference_recall | 494 | 0.988 | 0.971 | 0.7 | PASS |
| 0.3, 0.01, 0.9, TypeScript:definition_precision | 309 | 0.618 | 0.566 | 0.7 | **FAIL** |
| 0.3, 0.01, 0.9, TypeScript:reference_precision | 289 | 0.578 | 0.525 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.2, Python:definition_precision | 276 | 0.552 | 0.499 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.2, Python:reference_precision | 253 | 0.506 | 0.453 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.2, Python:reference_recall | 334 | 0.668 | 0.617 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.2, TypeScript:definition_precision | 242 | 0.484 | 0.431 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.2, TypeScript:reference_precision | 273 | 0.546 | 0.493 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.9, Python:definition_precision | 285 | 0.570 | 0.517 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.9, Python:reference_precision | 243 | 0.486 | 0.433 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.9, Python:reference_recall | 367 | 0.734 | 0.685 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.9, TypeScript:definition_precision | 267 | 0.534 | 0.481 | 0.7 | **FAIL** |
| 0.3, 0.05, 0.9, TypeScript:reference_precision | 258 | 0.516 | 0.463 | 0.7 | **FAIL** |

## V8: negative controls (a)-(d) PASS
`a_precision_0.98`, `b_shuffled_labels`, `c_always_abstains`, `d_constant_wrong`: 0 violations (a PASS of an asserted test) in 1,000 runs each, upper99 0.0046. Criterion: 100% NOT_VERIFIED. V8(e) is not in the results (NOT_RUN).

## Not run in this result set
V3(a), V4, V5, V6 and V7 are "small, run once through library functions" per the run plan, and a driver subcommand was listed there as a follow-up; none of them is in the results directory, so they are NOT_RUN here (the SMOKE file `corpus/v3/SIM-SMOKE-SUMMARY.json` is a pipeline proof at tiny R and is not a result). Running them would be a separate, small, non-heavy task. V9 includes independent AI review, which is NOT_RUN. Freeze conditions (section 9.3) are therefore unmet regardless of V1/V3(b).

## Provenance
- Results file: `corpus/v3/sim-results/results.json` in the sim-run checkout (outside git, read-only). Label of every cell: FULL. Replicates in the file: V1 32,000, V2 80,000, V3(b) 6,000, V8 4,000 (total 122,000).
- Code revision recorded in every cell: `297684b08811cc3bf8b0793c84dceb3ddefc2a79` (merge of PR #345, the fast engine, on `origin/mvp-1.0`). The sim-run checkout's own HEAD was `9934acf1` (merge of PR #329) at evaluation time; the recorded runtime revision is the one used here. Evaluation (flag recomputation and this summary) used the criterion code at `origin/mvp-1.1` `39e01d5d`, whose criterion paths (`criterion_fails`, `power_results`, `negative_control_result`, `power_analysis.critical_count`) are unchanged by #345.
- Engine: `fast`, bit-identical to the reference per PR #345. Coordinator-reported; the engine is not recorded in `results.json`.
- Seed provenance: base seed 20261208 (driver constant, the protocol date, fixed in the committed driver before the run); every replicate seed is derived from (base seed, cell, replicate), so chunked, resumed and single runs give identical counts (tested in PR #329). Resamples B = 4,000 (the frozen value) for every cell.
- Compute: about 63.4 CPU hours and about 122,000 replicates, **coordinator-reported**. The driver state file (where per-chunk CPU is recorded) was deliberately not read, so this figure is not independently verified here. Number of processes: not recorded in `results.json` (coordinator-reported run only).
- Results-dir content hash: sha256 over the sorted manifest (`<sha256>  <relative path>` lines) of every file in `sim-results/` = `502e4db8f412f2a6f0a648f5d9f0ed48bb7129613e4f527cdd4e52d2a7a8e3a7`. The directory contains exactly one file, `results.json`, sha256 `7c82490400a1ccd542334e6c9c5423af6c51ebaa6f2cc8dad781782ea54faeab`, 56309 bytes.
- Machine-readable summary: `summary.json` in this directory.

## Consequences for the protocol (PROPOSAL ONLY; nothing here amends the frozen protocol)
The protocol fixed these consequences before the run; the amendment below is what they would require. Applying any of them is a protocol amendment needing owner (and ideally human statistician) decision, and the criteria are not to be changed after seeing this result.
1. **V1 FAIL -> C2 (repository term).** Failures occur only where rho_repo = 0.05 (all eight such cells, both k, both rho_symbol, both f), while all rho_repo = 0 cells pass. This is the pattern for which section 9.2 pre-declares C2: add a structural repository term (`two_level_deff`) with rho_repo,min the smallest of {0.002, 0.005, 0.01} that restores the criterion, then recompute S from `planned_symbols`. **Gap, stated outright:** rho_repo <= 0.01 is the only pre-declared C2 range, and it cannot cover the failing grid value rho_repo = 0.05 (observed FWER up to 0.35). The protocol therefore has no pre-declared remedy for this case. The options are (a) restrict the claim to rho_repo below the largest tested value that passes (0, per this run), which is C5-style `CLAIM_RESTRICTED` language but is a new decision, or (b) redesign the rule (new amendment). Determining the smallest sufficient term needs a new, separately pre-registered simulation grid (for example the rule with each candidate term over the same cells); it must not reuse this run's seeds to tune.
2. **V3(b) FAIL.** At rho_repo = 0 power is met everywhere (no `POWER_SHORTFALL_AT_SMAX` trigger; the C3 scaling is not indicated by rho_repo = 0 cells). At rho_repo > 0 the protocol's C5 applies when the repository cap makes power unreachable (cap about R / rho_repo = 2,000 at 0.01 and 400 at 0.05, against 477 for a zero-error PASS and the n_eff* target of 1,767): `CLAIM_RESTRICTED`, i.e. a Gate B PASS could be claimed only under a stated repository-correlation bound (here rho_repo = 0 is the only tested value that met the criterion), and the sample is never raised after freeze. A rho_repo = 0.01 cap (2,000) is near n_eff*, so S scaling by C3 (capped at S_max = 2 x S) is a conceivable alternative there but is not shown to reach the target.
3. **Interaction.** If C2 adds a repository term, the planned S must be recomputed and V1, V2, V3(b) re-validated on a new pre-registered run; the present result does not transfer.
4. **Founder items still open and untouched here:** power design alternative (1/3 versus 1/4, O-C), the 8-repository partial floor (O-E), Python extend or not (O-A), TypeScript recall assessability (O-B).
5. **Outstanding before any freeze:** run V3(a), V4, V5, V6, V7 and V8(e); independent cross-family AI review (Codex NOT_RUN); human statistician review (absent). Freeze conditions 9.3 are not met.
