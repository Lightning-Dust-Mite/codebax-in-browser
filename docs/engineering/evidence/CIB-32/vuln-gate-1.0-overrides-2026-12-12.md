# CIB-32: vulnerability and licence gates on mvp-1.0, before and after the 1.1 overrides

Date: 2026-12-12. Every result below is a single run; none was repeated, and the registry audit is a network call whose result changes as advisories are published.

Base (before): origin/mvp-1.0 `e4a49fc18e1881a0f9150d705aad92c24171f1bd`.
After: local branch `mvp1.0/CIB-32/fix/vuln_overrides` at `0ccb5ffee79ea3e62bd8d05005c4906c73c8c416` (not pushed, no PR). It is a clean `git cherry-pick -x` of 1.1 commit `cd3552912afb8793cca468dce14079b9b6354133`, which changes only `pnpm-workspace.yaml` (the four `overrides:` entries: serialize-javascript >=7.1.5, tinypool >=2.2.0, uuid >=11.1.1 <12, websocket-driver >=0.8.3) and `pnpm-lock.yaml`. No protected path was edited.

| Check | Command | Before (e4a49fc1) | After (0ccb5ffe) |
|---|---|---|---|
| Vulnerability gate | `pnpm audit --json > report; node tools/quality-gates/vulnerabilities.mjs report` | FAIL: 11 high or critical advisories without a waiver (from the 2026-12-09 scan at an earlier 1.0 revision, `licence-vulnerability-scan-2026-12-09.md`; not re-run at e4a49fc1) | PASS (exit 0): 3 advisories, 0 waived, none blocking (`pnpm audit` itself exits 1 because 3 sub-high advisories remain) |
| Licence gate | `node tools/quality-gates/licences.mjs` | PASS at the 2026-12-09 revision (1339 packages); not re-run at e4a49fc1 | FAIL (exit 1): 4 lockfile packages with no snapshot entry (serialize-javascript@7.1.5, tinypool@2.2.0, uuid@11.1.1, websocket-driver@0.8.3) and 5 stale snapshot entries (randombytes@2.1.0, serialize-javascript@6.0.2, tinypool@1.1.1, uuid@8.3.2, websocket-driver@0.7.5) |
| Install | `pnpm install --frozen-lockfile --ignore-scripts` | PASS (exit 0) | first run FAIL (ERR_PNPM_IGNORED_BUILDS, core-js@3.51.0); immediate re-run PASS (exit 0). See flake note |
| Lint, typecheck, impacted tests, CSP, manifest, XSS, built-output | not run | NOT_RUN | NOT_RUN (work stopped at the licence failure) |

The same licence gate passes on 1.1 because 1.1 carries snapshot refresh `0eed4ce1`, which edits `tools/quality-gates/licence-snapshot.json`, a protected path. The licence gate is not a step in `ci.yml` (it runs `node --test tools/quality-gates/*.test.mjs` and the built-output check), so hosted CI may stay green while the gate is red; do not read a green CI as a licence PASS.

Consequence: the overrides alone fix the vulnerability gate on 1.0 but turn the licence gate red. Per coordinator decision, the overrides PR on mvp-1.0 is not opened until the snapshot refresh can ship with it (see `docs/engineering/proposals/CIB-32-backport-overrides-with-licence-refresh-to-1.0.md`).

## Flake note: first-run ERR_PNPM_IGNORED_BUILDS

Observed once, not reproduced. The failing first install on the override branch fetched and linked 9 new packages and removed 5 (the lockfile diff); the re-run reported "Packages: +9 -5" again, so the first run did not complete linking. `core-js@3.51.0` is not in the lockfile diff and `onlyBuiltDependencies: []` is unchanged, and the same install on the base revision exited 0 with nothing to link. Working hypothesis: pnpm 12.25.1 reports an unapproved dependency build script as a hard error on an install that actually links packages (it does so even with `--ignore-scripts`), and not on a no-op install; the re-run passes because the state is already linked. This is a hypothesis, not a confirmed cause. Hosted CI installs into an empty `node_modules`, so a CI install may hit it; that was not tested.
