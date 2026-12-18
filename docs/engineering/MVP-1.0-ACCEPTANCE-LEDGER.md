> Superseded by MVP1.0-ACCEPTANCE-LEDGER.md (on mvp-1.0).

# MVP 1.0 acceptance ledger (CIB-158)

Status: recorded 2026-12-10. Documentation only. **READY_FOR_RELEASE is false** for MVP 1.0, for every other version and for the portfolio. This ledger authorizes no tag, release, publication or deployment. Release approval is a separate founder decision.

Companion to `VERSION-DAG.md` (sections 3, 5, 6), `VERSIONING-AND-RELEASE.md`, `PROPAGATION-LEDGER.md` (rows PL-0003 to PL-0028) and `VERSION-PROPAGATION-AUDIT-2026-12-09.md` (section 10.4).

## 1. Revisions this ledger was checked against

| Role | Revision |
|---|---|
| Documents and evidence directories read | `origin/mvp-1.1@e56fdda4f0c28c5dd4c967fd4f0a77d9db88af5c` |
| mvp-1.0 head used for the re-runs in section 4 | `origin/mvp-1.0@b36f03d7a3abda415fb2a78d83d8989ef26407c7` (merge of #444) |
| PR head whose hosted CI covers that tree | `7806c779857ae92819d2743534a864d7532f9616` (#444 head); `git rev-parse` of both trees is `9d09fbd6c968071d5230c339ed399286a4a84835`, so the tree is identical |

Rule applied (CIB-158, founder Q2/Q5 of 2026-12-09): evidence measured on an mvp-1.1 head counts for 1.0 only after a re-measure on a 1.0 head. Anything below that was measured only on mvp-1.1 is listed as NOT_RUN or NOT_VERIFIED for 1.0, never PASS. States are never collapsed: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED.

Hosted CI note: `mvp-1.0` has no push CI (`ci.yml` triggers on push to `main` only). The only hosted CI is PR-head CI. It is reported as `CI_PASS` of the PR head, never as push CI and never as a required-check result.

## 2. Ledger

| # | Criterion | State | Evidence, command and revision |
|---|---|---|---|
| A1 | V2 reclamation, probe, keep-alive against the lifecycle-matched control (release at +30 s in at least 9 of 10 cycles, control + 10 MB) | **PASS (probe, one run per mode, 10 cycles)** | `node tools/bench/dist/run-v2.js --mode <mode> --cycles 10`, then `node tools/bench/dist/compare-matched.js keepalive control_keepalive` (verdict PASS, released 10/10, required 9). Measured on the code of mvp-1.0 `bba7c8b4`; `compare-matched` built from `1011047c`. Record: `evidence/CIB-20/v2-mvp10-head-2026-12-09/README.md`. Not measured on `b36f03d7`. The probe is the throwaway offscreen harness, not the product analyzer |
| A2 | V2, same criterion under the literal 10 MB reading, keep-alive mode | **FAIL (0/10 retained)** | Same record. The live process sits 3 to 6 MB above an exited control counted as 0. Retained as history, not rewritten |
| A3 | V2, normal, close-during and cancel modes (process exited at +30 s, 10/10) | PASS (probe, n=10) with a caveat | Same record. Exit is partly the idle service-worker timeout, so this is not an offscreen-only reclamation proof |
| A4 | V2, headed run with other extension frames | NOT_RUN | No headed run on a 1.0 head (PL-0019 and PL-0023 record the headed run NOT_RUN) |
| A5 | V2, 100-navigation product-path session on the mvp-1.0 build | NOT_RUN | The six product-path sessions under `evidence/CIB-20/v2-product-path-*` were measured on the mvp-1.1 build `9a13e9b2` with unratified or initial growth parameters. They do not count for 1.0. `v2-product-path-session-2026-12-09/README.md` states "No run yet against the mvp-1.0 build" |
| A6 | V2, second-tab behaviour (founder item 18) | NOT_RUN | No run on a 1.0 head |
| A7 | V2, 30 MiB idle budget | NOT_RUN | No run on a 1.0 head |
| A8 | V2 product-level verdict | NOT_VERIFIED | Follows from A4 to A7. A1 is a probe result only |
| B1 | Gate B v3 validation V1 | **FAIL** (8 of 16 cells) | `evidence/CIB-58/gateb-v3-validation-2026-12-09/README.md`. Synthetic validation of the statistical procedure, no analyzer accuracy claim. Propagated by PL-0021, no simulation re-run on 1.0 (NOT_RUN) |
| B2 | Gate B v3 validation V3(b) | **FAIL** (36 of 60 per-test cells) | Same record |
| B3 | Gate B v3 V2 (24 of 24) and V8(a) to (d) | PASS on the 1.1-side evaluation, **NOT_VERIFIED for 1.0** | Same record, evaluated on mvp-1.1 code. No re-evaluation on a 1.0 head |
| B4 | Gate B v3 V3(a), V4, V5, V6, V7, V8(e), V9 | NOT_RUN | Same record. The independent cross-family review and a human statistician sign-off are absent |
| B5 | Gate B overall and analyzer accuracy | NOT_VERIFIED | The protocol is DRAFT_PENDING_VALIDATION, labelling is disabled. The v4 amendment (`GATE-B-V4-AMENDMENT-DESIGN.md`) is DRAFT and is not on 1.0 |
| C1 | Cold-click latency (CIB-19), 100 ms candidate criterion | **FAIL (open)**: 146 ms measured path against 100 ms | Recorded in `VERSION-DAG.md` section 3 (1.0). Not re-measured on `b36f03d7` |
| C2 | Cold-click founder protocol (200+ live runs, P95, 4x throttle) | NOT_RUN | `evidence/CIB-143/cold-click-cost-2026-12-08/README.md`: it measured request cost (3 to 4 API calls per cold lookup) and delivered a runner; the protocol result itself is NOT_RUN. That evidence lives on 1.1 and is not a 1.0 re-measure |
| D1 | Golden User Journey G1, TypeScript and Python flows, regression judge unit tests | **PASS (fixture)** | `node --test tools/chrome-e2e/golden/*.test.mjs` on `b36f03d7`: 87 tests, 87 pass, 0 fail, exit 0. These test the judges and negative controls, not a browser journey |
| D2 | G1 real-browser run on the 1.0 build | NOT_VERIFIED | `chrome-e2e.yml` runs the G1 step on PR heads; the `real-chrome` job on #444 head `7806c779` passed (`CI_PASS`, PR head only). The per-step result was not inspected here. No local run (heavy admission refused, see section 4) |
| D3 | G1 as a required CI gate, and push CI on mvp-1.0 | **NOT_RUN / owner action** | No push CI on mvp-1.0; whether the step is a required check is NOT_VERIFIED (`GOLDEN-JOURNEYS.md`). Wiring it is a protected-workflow change owned by the repository owner (CIB-103, Q6). Not changed here |
| D4 | Live github.com golden journeys (G2), Python live (GJ-PY-JOURNEY-001), device G3 | NOT_RUN | `GOLDEN-JOURNEYS.md` placeholders; Python live waits on a pinned-repository decision |
| E1 | Wrong-commit navigation fails closed (CIB-25) | **PASS (unit)** | `pnpm exec vitest run src/wrongCommitRedirect.test.ts` and `node --test tools/chrome-e2e/extras-late/wrongCommitFailClosed.test.mjs` on `b36f03d7` |
| E2 | Tar negatives (CIB-26) | **PASS (unit)** | `src/tar.test.ts` and `node --test tools/chrome-e2e/tarball.test.mjs` on `b36f03d7` |
| E3 | Forged-message and sink tests (CIB-32, CIB-38) | **PASS (unit)** | `src/securityForgedSw.test.ts`, `src/lazy/sink.test.ts` on `b36f03d7` |
| E4 | Bundle isolation test (CIB-40) | **PASS (unit)** | `tests/bundleIsolation.test.ts` on `b36f03d7`. The built-bundle scan (`check-built`) was not re-run here: NOT_RUN |
| E5 | Keyboard and ARIA (CIB-31), touch menu excluded | **PASS (unit, happy-dom)** | `src/lazy/a11yKeyboard.test.ts` on `b36f03d7` |
| E6 | Real screen reader, real-browser axe, native Tab behaviour | NOT_RUN | Declared NOT_RUN in PL-0007 |
| E7 | Hosted PR-head CI covering the 1.0 tree | PASS (`CI_PASS`, PR head only) | #444 head `7806c779`: `checks` pass, `real-chrome` pass (`gh pr checks 444`). Not push CI |

Commands for E1 to E5 (one invocation, from `apps/extension` of a worktree at `b36f03d7`, after `pnpm install --frozen-lockfile --offline`): `npx vitest run src/wrongCommitRedirect.test.ts src/tar.test.ts src/securityForgedSw.test.ts src/lazy/sink.test.ts src/lazy/a11yKeyboard.test.ts tests/bundleIsolation.test.ts` gave 6 files passed, 181 tests passed, 1 skipped, 0 failed. From the repository root: `node --test tools/chrome-e2e/extras-late/wrongCommitFailClosed.test.mjs tools/chrome-e2e/tarball.test.mjs` gave 8 tests, 8 pass, 0 fail, exit 0.

## 3. Out of scope and not claimed

MVP 1.1 and 1.2 content (Firefox, touch CIB-69, mobile), release approval, and any claim of analyzer accuracy are out of scope. No version is `TECH_READY`. Python remains EXPERIMENTAL with accuracy NOT_VERIFIED.

## 4. Limits of this ledger

- The unit results in E1 to E5 and D1 were run once, locally, on `b36f03d7` (`LOCAL_EQUIVALENT`). They are not a required-CI PASS and not a real-browser PASS.
- Heavy admission (`memory-admission.py check --weight heavy`) returned REFUSE (disk gate, tier low) when this ledger was written, so no built-extension, Chrome for Testing or full-suite run was done. The full suite, lint and typecheck of the 1.0 head are covered only by the PR-head CI above.
- PR-body test counts quoted in `PROPAGATION-LEDGER.md` (PL-0003 to PL-0028) were not independently re-run, except as listed in section 2.
- Items B3, C1 and the 1.1-side parts of A5 and C2 are carried from existing records and were not re-measured.

## 5. Open items that keep 1.0 not releasable

1. Re-measure V2 on a 1.0 head: headed, 100-navigation product path, second tab, idle budget (A4 to A7).
2. Gate B v3 V1 and V3(b) FAIL stay open; human statistician sign-off and independent review absent (B1 to B5).
3. CIB-19 cold-click 146 ms against 100 ms stays open (C1, C2).
4. G1 is not a verified required check and mvp-1.0 has no push CI; the owner must make that protected-workflow decision (D2, D3).
5. Real screen reader and real-browser accessibility checks (E6).
