# CIB-31 real-browser axe run on the 1.0 head, 2026-12-12

Measurement of the backported harness (PR #617) on `origin/mvp-1.0` at `e4a49fc18e1881a0f9150d705aad92c24171f1bd` (clean fresh worktree, `pnpm install --frozen-lockfile` and `pnpm build` in `apps/extension` done first). Compare with the 1.1 run in `../real-browser-a11y-2026-12-10/` (156 axe runs, 0 violations).

- Command: `CHROME_BIN="<Chrome for Testing 143.0.7499.4 macOS binary from the local toolchain cache>" node tools/chrome-e2e/a11yReal.mjs --out <dir>`
- Exit status: 1. Status: FAIL (harness did not start; n = 0 axe runs, 0 keyboard checks). No results.json was produced.
- Heavy admission: `memory-admission.py check --weight heavy` printed ADMIT immediately before launch. Host was not idle (load average about 4.1).

## Exact failure

`tools/chrome-e2e/a11yReal.mjs:46` runs `extRequire.resolve("axe-core/axe.min.js")` and Node throws `MODULE_NOT_FOUND` (require stack: `apps/extension/package.json`).

## Finding

On `origin/mvp-1.0` e4a49fc1, `apps/extension/package.json` has no `axe-core` devDependency (grep finds none), so the frozen install does not provide it. On `origin/mvp-1.1` it declares `"axe-core": "4.14.1"`. The harness backport (#617) therefore cannot run on the 1.0 head as merged. No product code, dependency, or threshold was changed in this measurement. Resolving it needs a decision to add the devDependency (and lockfile entry) on 1.0; this is a finding, not patched here.

Side note: `pnpm install --frozen-lockfile` exits 1 with `ERR_PNPM_IGNORED_BUILDS` (core-js@3.51.0 build script) on this checkout, but the `pnpm build` of the extension succeeded afterwards; the install exit status is unrelated to the missing axe-core.

## Consequence for the 1.0 evidence

The 1.1 axe verdicts (0 violations over 156 runs) are 1.1-head evidence only. For 1.0, accessibility in a real browser is NOT_RUN (harness could not start), not PASS.
