# CIB-31 Find Usages Alt-click journey, fixture-mode real Chrome (G1)

Result: PASS (fixture layer only). The "NOT_VERIFIED" in the Jira reconciliation was not a failing product path: the golden registry
(`scenarios.mjs`) judged only index/definition scenarios, so the journey was never reported PASS, although the existing harness
(`ghPhase.mjs` step 6b) already asserted it. No product defect was found, so no product code changed.

## Provenance

| Item | Value |
|---|---|
| Base commit | origin/mvp-1.0 `8d91229f82fe023fe03cc8d7fade61422dc9dbab` |
| Browser | Chrome for Testing 143.0.7499.4 (headed, `--load-extension`), pinned by the repo's browser cache |
| OS | macOS (Darwin 24.6.0, x64), Node v24.20.0 |
| Command | `node tools/chrome-e2e/golden/cli.mjs --layer g1 --lang typescript --out <dir>` after `pnpm install --frozen-lockfile` and `pnpm --filter @codebax/extension build` |
| Build | built gate ok: bootstrap 2130 B gz, lazy chunk 18530 B gz (budget 20480, trigger 19968) |
| Build identity | treeSha256 `d085fd9ccd2cdb64075a4c3913a10307fe70c9ec789252f12535013607686e85`, lazy.js sha256 `fd4c5247a1dd1f253d609e6a3f996731d2a690cb084f1b98c75393eba773623a` |
| Run | G1 PASS, 12 PASS / 0 FAIL / 0 BLOCKED / 0 NOT_RUN, 677.7 s; harness 83 assertions (parent) and 88 (Tier A child), all PASS |

## Expected vs observed (both harness runs)

| Expected | Observed |
|---|---|
| Trusted Alt-only click on a code token is claimed | `alt-click-claimed-in-code-lines` PASS (alt true, ctrl/meta false, trusted, defaultPrevented) |
| Panel mounts, closed to the page world | PASS (mounted, page view `usages:false`) |
| Worker answers with rows | `usages-worker-reply-observed` PASS: rows for declaration (line 1, `add`) |
| Panel leaves loading with rows for the displayed commit | `usages-panel-shows-rows-for-displayed-commit` PASS: state `usages`, 3 rows |
| No wrong-commit navigation | `click-never-navigates-to-wrong-commit`, `row-click-never-navigates-to-wrong-commit` PASS (wrong: []) |
| Row in another file navigates once to the displayed commit | `row-click-navigates-exactly-once-to-displayed-commit` PASS, URL `.../blob/1234567890abcdef1234567890abcdef12345678/src/util.ts` |
| Nothing published on the page | `no-handle-published-on-the-page` PASS |
| Latency | first click 36 to 59 ms, warm p95 about 50 ms (generous bounds 15 s / 3 s) |

## Reproduce

1. `pnpm install --frozen-lockfile && pnpm --filter @codebax/extension build`
2. `node tools/chrome-e2e/golden/cli.mjs --layer g1 --lang typescript --out OUT` (about 11 minutes)
3. `node tools/chrome-e2e/golden/altClickUsages.mjs --reuse OUT/harness` (new in this change; exit 0 PASS, 1 FAIL, 3 NOT_RUN)

## Scope and limits

- New coverage is `tools/chrome-e2e/golden/altClickUsages.mjs` plus its unit test and the observed fixture; no existing golden file,
  gate or workflow was edited, and it is not wired into `cli.mjs` or CI (a follow-up would need a change to protected or shared files).
- Not verified by this evidence (stay NOT_VERIFIED): live github.com (G2), Alt-click conflicts with OS or other browsers (ux-spec Q-4),
  keyboard-only operation, axe, light/dark, recordings, non-Chrome browsers, Linux/CI Chrome. This is a local macOS run, not required CI.
