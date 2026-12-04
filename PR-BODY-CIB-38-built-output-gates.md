## What changed
Adds `tools/quality-gates/builtOutput.mjs` plus `builtOutput.test.mjs`: an offline, Node-stdlib-only check over a built extension directory. It fails if a `build-time-only` package from `licence-allowlist.json` (lightningcss and platform packages) appears in emitted text files, and if emitted JS/CSS carries an `@license` / `SPDX-License-Identifier` marker that is not an allowlisted licence (MPL-2.0 never accepted). Fails closed on symlinks, unreadable or empty output, and entry/depth/size caps. Docs section added to `docs/engineering/QUALITY-GATES.md`.

## Why
CIB-38 follow-up: the licence gate only proves the lockfile closure; the build-time-only claim for MPL-2.0 packages was unautomated evidence about the shipped artifact.

## How to verify
`node --test tools/quality-gates/*.test.mjs` (already a CI step; the new test file is picked up by the glob). Each test names its hand-derived mutation.

## Not verified / not done
- NOT_VERIFIED: not run against a real build; the real bundled typescript may carry markers the rule rejects.
- NOT wired in CI or package.json (needs founder approval); exact proposal in QUALITY-GATES.md. No workflow, package.json, gate, manifest or permission changes.

Related: CIB-38

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01EMJkRgzvbvSUnSa659jbik
