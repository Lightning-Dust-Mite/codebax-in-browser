# CIB-31 real-browser axe run on the 1.0 head with a scratch (out-of-repo) axe-core, 2026-12-12

Supersedes the NOT_RUN in `../real-browser-a11y-1-0-2026-12-12/` for the surfaces that exist on 1.0.

## In-repo devDependency path: BLOCKED

Adding `axe-core@4.14.1` to `apps/extension` on 1.0 fails `node tools/quality-gates/licences.mjs` (`no entry in licence-snapshot.json`); the fix is in protected `tools/quality-gates/**`. See the proposal PR (#631). No dependency, lockfile or gate was changed on 1.0 for this run.

## Setup

- Revision under test: `origin/mvp-1.0` `e4a49fc18e1881a0f9150d705aad92c24171f1bd`, fresh detached worktree, `pnpm install --frozen-lockfile` (exit 1 only from the pre-existing ignored core-js build-script notice).
- axe-core `4.14.1` installed with `npm i axe-core@4.14.1 --save-exact --ignore-scripts` in a scratch directory outside the repo, integrity `sha512-FHfa+lmNjQZfJz1q8wKqIDwC6DExcHt/pkjNQb09a3NPjCKg2rhu5qb2S4r76ASyFNNtuFooJpZe37OgudVGtQ==` (identical to the 1.1 lockfile). The package directory was copied into the worktree's gitignored `apps/extension/node_modules/axe-core` so the unmodified harness resolves it. Nothing tracked changed for this.
- Browser: Chrome for Testing 143.0.7499.4 (macOS x64, local toolchain cache), headless=new. Hosted 158 lane: NOT_RUN.
- Heavy admission: `memory-admission.py check --weight heavy` printed ADMIT immediately before the launch. Host was not idle (load average about 4.0 before and 3.6 after); timings and any flake risk are affected, verdicts are not timing-based.
- Command: `CHROME_BIN=<Chrome for Testing 143 binary> node tools/chrome-e2e/a11yReal.mjs --out <dir>`; run to completion, controls all true.

## Harness change needed (NOT committed anywhere)

The first launch aborted: `TypeError: p.renderMenu is not a function`. The S1 touch menu (`renderMenu`) does not exist in the 1.0 product, only in 1.1. To run the rest, the two `s1-menu:*` surfaces and the `s1-menu:actions` keyboard entry were removed in the run worktree (uncommitted; diff in `skip-s1.patch`). A proper fix would make the harness skip surfaces the module lacks; that is a separate non-protected change on mvp-1.0, not made here.

## Results (24 surfaces x 2 schemes x 3 viewports = 144 axe runs; 1.1 was 26 surfaces, 156 runs)

| Arm | Status | Detail |
|---|---|---|
| color-contrast | PASS | 144/144 runs pass, 0 violations |
| color-contrast-enhanced (AAA) | PASS | 144/144 |
| target-size | PASS | 90 pass, 54 not applicable |
| scrollable-region-focusable | PASS | 6 pass where applicable, 138 not applicable |
| All other axe rules | PASS | 0 violations, 0 incomplete in all 144 runs |
| Controls (defect block trips each of the 4 rules) | PASS | all true |
| Keyboard: usages 3-of-25, usages partial | PASS | row stops, Show more, no trap; ArrowDown/End move rows; Escape returns focus to opener, onClose once |
| Keyboard: back chip | PASS | single Back Tab stop, no trap |
| Keyboard: index view running | PASS | only Cancel is a visible button/Tab stop; dismiss focus return was not exercised |
| S1 touch menu (2 states + keyboard) | NOT_RUN | surface does not exist on 1.0 |

Comparison with 1.1 (0 violations over 156 runs): 1.0 also shows 0 violations over 144 runs. The two sets are not the same surfaces, so this is not a like-for-like total.

## Limits

n = 1 run per cell (axe is deterministic for a fixed DOM; not repeated). Closed-shadow root mode, real GitHub pages, Chrome 158 and a real screen reader are as in the 1.1 document: NOT_VERIFIED / NOT_RUN. Raw data: `results.json`.
