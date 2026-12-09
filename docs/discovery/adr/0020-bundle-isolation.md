# ADR-0020: Tooling must never enter the extension runtime (bundle isolation)

Status: ACCEPTED (slice for CIB-40; independent review pending)
Date: 2026-12-09
Ticket: CIB-40
Scope: how the repository keeps benchmark, test-harness and gate tooling, Node-only modules and unbundled dependencies out of the code that
ships in the browser extension. Not in scope: licence and third-party notice checks of the built output (CIB-38, `tools/quality-gates/builtOutput.mjs`).

## 1. Context

The repository holds the extension (`apps/extension`) next to tools that run on Node (`tools/*`, `benchmarks/`). Tooling code in a shipped
bundle would enlarge the attack surface (threat model T10), break the size gates, and could carry modules that cannot run in a browser. The
seeded-violation acceptance was evidenced at PR #72 (a shipped source importing `node:fs` and `tools/bench/src/sampler` failed CI).

## 2. Decision: three layers, each failing closed

1. **Source imports** (`apps/extension/src/gates/boundaries.ts`, run by `boundaries.test.ts`): shipped source may not import tooling, Node
   built-ins or anything outside the package; `typescript` is allowed only inside the analyzer zone (ADR-0006).
2. **Tool imports** (`tools/quality-gates/tool-boundaries.mjs`): tools may not import `benchmarks/`, other tools or `apps/` outside a
   per-file allow-list, and build scripts import only `apps/extension/src/`.
3. **Built output** (this ADR; `apps/extension/scripts/bundleIsolation.ts`, called by `check-built.ts` at the end of every `pnpm build`, and
   by `tests/bundleIsolation.test.ts`): every emitted text file of the built extension is scanned. The build fails on
   - a path of a repository tool (`tools/<name>`, the names in `TOOLING_NAMES`), a `@codebax/<tool>` package name, or `benchmarks/`;
   - a `node:` module import (static, re-export, side-effect, `import()` or `require()` form);
   - a non-relative module specifier in an import position (an unbundled dependency such as `typescript` or `vitest`);
   - an emitted source map (it would name source and tooling paths).

   `tools/pyright-browser` is deliberately not in the list: the vendored Python engine is built there and copied into the build, so its own
   files may legitimately name their origin. A test fails when a new `tools/*` directory is neither in the list nor this one exception, so the list
   cannot silently go stale.

The pre-existing per-bundle checks stay (`offscreenAstLint.ts` for the offscreen and Python worker bundles, `manifest-lint.ts` for the content
script and service worker, the size gates). Layer 3 adds the cases they do not cover: every other emitted file, and dependencies and source maps.

## 3. Evidence and limits

- Unit tests seed each violation form in memory and require a failure naming the file; a clean fixture containing compiler-style text
  (`node:`, `from "mod"`) must pass; a seeded `tools/bench` string appended to a real built `lazy.js` made `check-built.ts` fail
  (manual run, 2026-12-09, recorded in the PR; not an automated test).
- It is a text heuristic over emitted bytes. A specifier built at runtime, or obfuscated by a minifier, is not detected; the check never executes
  the output. Template text such as `from "{0}"` inside the bundled TypeScript compiler is ignored by construction (specifiers containing `{` or `$`).
- A build that includes the Python engine has not been checked by this layer (NOT_VERIFIED): the engine is not part of the default build.
- The Firefox build (`pnpm build:firefox`) runs the same check; it was not run for this ADR (NOT_RUN).

## 4. Consequences

A new tool directory needs one line in `TOOLING_NAMES`. A legitimate runtime dependency must be bundled; an external one needs a new decision
and a change to this check. `src/gates/**` and `tools/quality-gates/**` are untouched by this change.
