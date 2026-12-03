# Pyright overlay build workflow (CIB-22)

Workflow: `.github/workflows/pyright-overlay-build.yml`. Triggers: pull requests touching `tools/pyright-browser/**` or the workflow itself, and `workflow_dispatch`. It never releases, publishes or deploys.

## What it does
1. Checks out the repository, sets up node 24.20.0, enables corepack (pnpm comes from the pinned upstream tag's `packageManager`).
2. Runs `tools/pyright-browser/src/build.ts --run --overlay` twice into `out/a` and `out/b` (fresh scratch directory each). The script checks the upstream commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e` before applying the overlay and installs with `--frozen-lockfile --ignore-scripts --ignore-pnpmfile`.
3. Compares per-file sha256 of both bundles and the manifests (minus `builtAt`, `buildMs`); any difference fails the job.
4. Runs `inspect-cli.ts` with `--manifest`. Hard failure is any non-zero exit: a blocking finding, a non-data file the scan cannot read, a manifest sha mismatch or a usage error. `--strict` is not used, so needs-replacement and needs-review findings are reported in `inspect.json` but do not fail the job. The generated stdlib module is treated as data and must match its manifest hash.
5. Fails if `codebaxEngine.js` contains `importScripts`, `XMLHttpRequest`, `fetch(`, `WebSocket`, `EventSource`, `sendBeacon`, `eval(`, `new Function`, `import(`, `WebAssembly` or `blob:`.
6. Writes the bundle hashes and pattern counts to the job summary and uploads `tools/pyright-browser/out` (bundles, manifests, inspector report) as an artifact kept 7 days. Bundle hashes are not hard-coded; they change whenever the overlay changes.

## Security properties checklist
- [x] Workflow-level `permissions: contents: read`; no job widens it.
- [x] Every third-party action pinned by full commit SHA (checkout, setup-node, upload-artifact).
- [x] Upstream Pyright pinned by commit (verified by `assertPinnedCommit` before any overlay or install).
- [x] Frozen lockfile, `--ignore-scripts`, `--ignore-pnpmfile`; no dependency cache (no cache-poisoning path).
- [x] No secrets referenced anywhere; `build.ts` passes the build a minimal environment (no `GITHUB_TOKEN`).
- [x] No `pull_request_target`, no `workflow_run`, no write tokens; fork PRs get a read-only token.
- [x] `persist-credentials: false` on checkout.
- [x] Bounded: `timeout-minutes: 30`, per-step timeouts inside `build.ts`, concurrency group with `cancel-in-progress` for PRs.
- [x] Free capacity only: `ubuntu-24.04` (pinned image, not the floating `ubuntu-latest`; this is the basis of the same-image reproducibility claim), no larger runners, no paid features.
- [x] Artifact hashes recorded in the job summary and the manifest. GitHub artifact attestation is not used because it needs `id-token: write` and `attestations: write`, broader than the approved read-only token.

## Honest limits
- A hostile fork PR can run arbitrary code on the hosted runner for up to `timeout-minutes` (for example mining). Code on the same VM can read runner-process memory, including the ephemeral `ACTIONS_RUNTIME_TOKEN`, which is scoped to this run and to the artifact and cache APIs. The VM is the boundary; GitHub's first-time-contributor approval for fork workflows and the timeout bound the exposure. Fork-PR behaviour of this workflow has not been exercised (NOT_VERIFIED).
- The build child process receives only `PATH` and a fixed set of non-secret variables set by `build.ts`: `HOME` (the scratch directory), `CI`, `GIT_TERMINAL_PROMPT`, `COREPACK_ENABLE_DOWNLOAD_PROMPT`, `npm_config_audit`, `npm_config_fund`, `npm_config_update_notifier`. The workflow defines no `env:` and no secrets.
- The `build` job is path-filtered. Do not make it a required status check without a no-op companion job that always reports, or PRs that do not touch the filtered paths will block forever.
- The hosted runner VM is the isolation boundary for the untrusted upstream build. There is no process-level sandbox on the runner; the macOS `sandbox-exec` profiles in `tools/pyright-browser` are not used here.
- The Node bundle smoke (`node-smoke.ts`) is NOT run in CI: its network sandbox exists only on macOS and the unsafe flag must not be used on the runner. It stays a local, sandboxed step.
- Reproducibility is same runner image, same day, two builds. Cross-host and cross-image reproducibility is NOT_VERIFIED. The pnpm binary fetched through corepack is not hash-verified (the tag's `packageManager` has no integrity suffix).
- Forbidden-pattern counts are substring counts on minified code and cannot see computed or aliased access. The inspector is heuristic, not a security proof. Neither replaces a runtime negative test.
- Hosted CI evidence does NOT replace the required real-browser or real-device measurements.

## Smoke job (CIB-75)

The `smoke` job runs after `build` in a fresh VM: it downloads the `pyright-overlay-build` artifact (untrusted data), checks the two bundle files against the hashes the build job computed, the manifest and `PINNED_SHA256`, then runs `tools/pyright-browser/src/node-smoke.ts --containment hosted-linux-ci`. Permissions are `contents: read`; no secrets; actions pinned by SHA; 15 minutes. The Linux containment (empty network namespace, uid 65534, `node --permission`, probes with controls) and its limits are in `docs/discovery/py-engine/OVERLAY-HOSTED-SMOKE.md`; the VM remains the boundary. The check is path-filtered like the rest of the workflow and is not a required check (main has no branch protection); if it ever becomes required it needs a no-op companion for unfiltered PRs. The result artifact `pyright-overlay-smoke` is kept 7 days.
