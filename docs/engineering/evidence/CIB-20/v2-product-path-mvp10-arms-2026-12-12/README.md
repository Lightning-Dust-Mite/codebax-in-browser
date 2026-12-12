# CIB-20 V2: product-path arms on a mvp-1.0 head (2026-12-12)

Evidence record, docs and data only. Measured on mvp-1.0 code (founder rule: mvp-1.1 evidence does not count for 1.0). The 1.0 runner gained the arms in PR #637.

## Status (read first)

- V2 product level: **NOT_VERIFIED**. Independent statistician review (founder item C6): **NOT_RUN**. Ratification of the 10 MB bound: **NOT_VERIFIED** (see `../ten-mb-bound-provenance-2026-12-12.md`). Attribution of growth to the extension: **NOT_VERIFIED**. No ratified PASS is claimed; every printed PASS or FAIL is under proposed, unratified parameters (`parametersRatified: false`).
- All six sessions completed (`outcome complete`, exit 0).

## Method and provenance

- Revision: `f153f94274738bcdc8eed2cbfbb8e3f053dcb85c` (origin/mvp-1.0 tip at launch, detached worktree; bench and extension built from it). Extension tree sha256 `8e509e52...c59d316` (10 files), identical in the extension-loaded arms.
- Chrome for Testing 143.0.7499.4, macOS, local TLS fixture, 100 navigations, `--max-minutes 85`. Command per arm: `node tools/chrome-e2e/productPathRun.mjs <arm flag> --navigations 100 --max-minutes 85 --out <file>` (see `run-arms.sh`, `progress.txt`). Arm flags: active (none), control `--no-extension`, idle `--extension-idle`, idle-storage `--extension-idle --sample-storage`.
- One heavy job at a time; `memory-admission.py check --weight heavy` returned ADMIT immediately before each launch. Before control-2 admission was refused for about 28 minutes (14 polls at 2-minute intervals, "disk gate: heavy refused in tier low", free about 99 GiB) and before active-2 for about 4 minutes; the runner waited and did not override. This reordered nothing but spaced those runs.
- Host not idle: other processes (source not identified) ran on the same host. Load averages recorded in `progress.txt` at exit include 19.1 (after active-1) and 14.3 (after idle-storage-1), so those runs overlapped other load; "unperturbed" is NOT_VERIFIED for every arm. Idle-storage uses CDP attach to the service worker (perturbation; not comparable with unsampled runs); a storage reading exists in 1 of 100 navigations (the worker is not woken), so the storage series is NOT_VERIFIED.
- Raw files are copied unmodified; logs and progress have the home path replaced by `~`. `productPathCompare.mjs` output is in `compare-output.txt` (informational; it is not a pass criterion). Checksums in `SHA256SUMS.txt`.

## Measured results (tree@pre net, mean of last 10 minus first 10 navigations, MB)

| Arm | n | printed growth verdict | tree@pre net | longest increasing run | ext@post_+0s | offscreen released within 30 s |
|---|---|---|---|---|---|---|
| active (extension indexing) | 2 | FAIL, FAIL | +13.3, +24.6 | 4, 7 | PASS -3.5, PASS -1.0 | 100/100, 100/100 |
| control (no extension) | 2 | PASS, PASS | -4.3, +5.7 | 4, 5 | NOT_VERIFIED (no extension) | n/a |
| idle (extension loaded, no index) | 1 | PASS | +2.5 | 3 | NOT_VERIFIED (1/100 measured) | n/a |
| idle + storage sampling | 1 | PASS | +3.8 | 4 | NOT_VERIFIED (1/100 measured) | n/a |

Per-kind total growth from `productPathCompare` (window 10 / 10, navigation 1 excluded, MB; extension / control / difference): active-1 vs control-1 +19.2 / -2.7 / +21.9; active-2 vs control-2 +28.9 / +7.5 / +21.4; cross pairs +11.7 (active-1 vs control-2) and +31.6 (active-2 vs control-1); idle-1 vs control-1 +8.4 / -2.7 / +11.1; idle-storage vs control-2 +8.9 / +7.5 / +1.4. Growth is in the browser and GPU process kinds; `renderer+ext` growth is +0.0 in every arm. The extension process itself is only measured at navigation 1 (`ext@pre`, `ext@post_+30s` NOT_VERIFIED).

Descriptive reading, no inferential statistic (n is 1 to 2): both active runs grew more than the controls and idle runs in tree total, but control runs alone spanned -4.3 to +5.7 MB, run-to-run spread within an arm is large (active 13.3 vs 24.6), and the earlier 1.0-head active run (`e4a49fc1`) gave +10.1. This record does not separate extension effect from harness noise.

## Against the provisional criteria (not ratified)

- Proposed 10 MB head/tail bound: active-1 FAIL (13.3), active-2 FAIL (24.6); control, idle and idle-storage printed PASS. These are bound checks under unratified parameters, not V2 verdicts.
- Ten-consecutive-increasing rule: not triggered in any arm (longest run 7).
- Offscreen reclamation within 30 s (a registered requirement, measured here only in active arms): 100/100 in both runs; this is a per-run measurement, product-level V2 stays NOT_VERIFIED.

## NOT_RUN / limits

C6 statistician review NOT_RUN; replicate count beyond n above NOT_RUN; 30 MiB idle budget not measured by this runner; attribution NOT_VERIFIED.
