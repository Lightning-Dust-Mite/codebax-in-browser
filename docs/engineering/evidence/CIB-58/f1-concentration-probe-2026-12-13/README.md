# CIB-58 Gate B F1: full-rule concentration probe result, 2026-12-13

**DRAFT instrument, AI-assisted, HUMAN-UNVERIFIED, SYNTHETIC ONLY. This is NOT validation and makes NO Gate B accuracy claim. Nothing here is accepted, frozen or pre-registered as a decision; M1 versus M2 selection and any protocol amendment remain owner decisions. Formal labelling stays disabled.** The criteria were written before the run in `docs/engineering/proposals/CIB-58-gate-b-f1-concentration-probe-DRAFT.md` (PR #648) and the instrument is `tools/scorer/gateb_v4_concentration_probe.py` (PR #649).

## Provenance
- Revision: `bf598790078fa918981285ca7f00d2f43d82de3d` (origin/mvp-1.1, contains #648 and #649). Python 3.15.2, Darwin 24.6.0 x86_64, stdlib only.
- Command (after `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` printed ADMIT; single heavy job, 4 worker processes): `cd tools/scorer && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 gateb_v4_concentration_probe.py --seed 20261212 --reps 2500 --power-reps 500 --procs 4 --out probe.json`. Exit status: the process ended and wrote `probe.json`; the shell exit code was not captured (`nohup`, background).
- Window: 2026-12-12T18:01:20Z to about 19:16Z (probe-reported wall 4,465.7 s = 1.24 h; estimate was 2.3 h). Free disk 100 GiB before, 99 GiB after. Raw output: `probe.json` (2.9 KB). Seed 20261212 is used once; any re-run needs a NEW declared seed.
- B = 4,000 (frozen), S = 4,500, N = 170,214, 20 synthetic repositories, rho_symbol 0.3, f = 0.5, single test at alpha 0.05/6, pinned critical count 37 of 2,500 (frame-family level 0.01/10).

## Per-frame pass counts (of 2,500; a frame FAILS iff count >= 37)
| frame | share | its error rate | M1 | M2 | v3 control |
|---|---|---|---|---|---|
| rank0 | 0.1765 | 0.057 | 2 | 0 | 0 |
| rank1 | 0.1162 | 0.086 | 7 | 0 | 0 |
| ranks 8+9 | 0.0853 | 0.117 | 9 | 0 | 0 |
| rank10 | 0.0359 | 0.279 | 14 | 0 | 0 |
| rank12 | 0.0279 | 0.359 | 28 | 0 | 0 |
| rank14 | 0.0239 | 0.418 | **59** | 3 | 0 |
| rank15 | 0.0198 | 0.506 | **57** | 4 | 0 |
| rank16 | 0.0179 | 0.559 | **52** | 0 | 0 |
| rank17 | 0.0149 | 0.671 | **67** | 2 | 0 |
| rank18 | 0.0123 | 0.811 | **86** | 8 | 0 |

M1 FAILS 5 of 10 frames (rank14 to rank18; worst 86 of 2,500 = 0.0344, 4.1 times the nominal 0.00833). M2 FAILS 0 frames (max 8). The v3 control passed 0 replicates on every frame, so the O4 control clause (v3 control passes any replicate) was not triggered. The second O4 clause (M1 passing more than the CP-only proxy beyond noise: 59 vs 37 passes at rank14, about 22 passes and roughly 3 sd, but with different seeds, samples and implementations) is NOT evaluable and NOT_VERIFIED, so the harness-fault question stays open for independent instrument review. F1 is indicated for the full M1 rule as implemented in this probe (5 of 10 frames fail the critical count), with the M1-vs-CP-proxy discrepancy unresolved. Comparison with the review's CP-only proxy (different seed 20261211, different sample draws, a different implementation) is NOT like-for-like and shows an unexplained discrepancy: at rank14 the probe's M1 passed 59 of 2,500 against 37 for the CP-only proxy, although the full rule should not pass more than its CP component on the same sample. Possible causes (not investigated): sampling noise at these counts (the binomial sd at 50 is about 7), or a difference between the probe's M1 and the review's proxy. This is an open NOT_VERIFIED item for the independent review of the instrument.

## Power check (conditional alternative, one third of permitted error, R = 500; one-sided 99% CP lower bound vs 0.70 at rho_symbol 0.3)
| rho_repo | M1 passes | M1 lower99 | M2 passes | M2 lower99 | v3 passes | v3 lower99 |
|---|---|---|---|---|---|---|
| 0 | 407 | 0.770 | 217 | 0.382 | 397 | 0.749 |
| 0.05 | 399 | 0.753 | 214 | 0.376 | 91 | 0.144 |
| 0.2 | 379 | 0.710 | 219 | 0.386 | 31 | 0.039 |

M1 meets the 0.70 threshold in all three cells (lowest 0.710). M2 does not (lowest 0.376).

## Outcome under the pre-registered partition (as computed by the script): `O5_power_shortfall_apply_C5`
The partition is checked in the order O4, O1, O2, O5, O3. O4 control clause not triggered (v3 control 0); O4 second clause NOT_VERIFIED (not evaluable, see above). O1 no (M1 fails 5 frames). O2 no (M2 clears all frames but fails the power threshold). O5 applies because at least one rule (M2) clears every frame. **Reading with care:** the label O5 was written for "power shortfall without a concentration failure", but here the facts are mixed: M1 has the power but FAILS concentration; M2 clears concentration but FAILS power. No rule satisfies both gates. Neither rule is selected on this evidence, power stays a gate and no threshold is lowered. Whether C5 (S scaling capped at 2 S) is the right consequence, or whether this belongs with O3-type C1 handling or a redesign (for example a per-repository ceiling, a possible later option in the v4 design), is NOT decided here: the DRAFT partition is coarse for this case, and that, M1 versus M2 claim scope and any amendment are owner decisions. Note that C5 (more sample) would not obviously help M1's concentration failure, whose cause is the deleted repository terms, not sample size.

## Status
- Full-rule probe, M1/M2/v3, 10 frames x 2,500: PASS as a completed run (command and revision above); the probe is a DRAFT instrument.
- M1 concentration criterion (0 frames reach 37): FAIL (5 of 10).
- M2 concentration criterion: PASS (0 of 10), NOT a selection.
- M2 power criterion (lower99 >= 0.70): FAIL (0.376 to 0.386).
- M1 power criterion: PASS (0.710 to 0.770).
- v4 rule module, V1c/V2c/V3(b)c/V10, Gate B accuracy: NOT_RUN / NOT_VERIFIED, unchanged.
- M1 versus M2 selection, amendment of any FROZEN text, formal labelling: owner decisions, untouched.

## Limitations
Single seed; one synthetic frame layout, rho_symbol, f; single test at the Bonferroni alpha, not the Holm six-test family; the m1/m2/v3 rule definitions are the DRAFT script's reading of the design doc and are not validated against the frozen `evaluate`; resolution of the frame test is about 1.8 times nominal (note in the DRAFT); same-family AI author, no cross-family or human statistician review.
