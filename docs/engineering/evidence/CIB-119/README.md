# CIB-119 evidence note: language support policy and analyzer survey (2026-12-08)

Scope: the evidence behind `docs/discovery/language-support-policy.md` and `docs/discovery/analyzer-survey-2026-12.md`. This was a docs-only desk survey. No code was changed, and no analyzer was built or run. One npm tarball (Intelephense 1.18.5) was downloaded only to read its `LICENSE.txt` (Method, step 2).

## Inputs

| Input | Identity |
|---|---|
| Base revision | `origin/mvp-1.1` `08f7bf89`: the merge of PR #332, ADR-0018 PROPOSED |
| Jira | Read 2026-12-08 through the Atlassian MCP, read-only, with no Jira mutation: CIB-119 (the acceptance criteria), CIB-118 (as parent), CIB-120, CIB-121, CIB-125, CIB-142, and CIB-4, CIB-12, CIB-13, CIB-28 and CIB-29 (named by CIB-119 for audit) |
| Founder decisions | The coordinator's `CAMPAIGN_STATE.json`, read and not edited. Keys: `founder_decisions_2026_12_03` (navigation, permissions, budgets), `founder_decisions_2026-12-06`, `lazy_budget`, `founder_decisions_2026_12_08`, `founder_decisions_2026_12_08b` |
| Repository documents | ADR-0003 addendum, ADR-0005, ADR-0008, ADR-0010, ADR-0016, ADR-0018, GATE-B-SAMPLING-PROTOCOL-V3 (DRAFT), RESULTS.md (CIB-12 and CIB-13), py-engine/EVALUATION.md, PY-ENGINE-LICENCE-INVENTORY.md, DEPENDENCY-LICENSES.md, browser-support-tiers.md |
| Repository sources (read) | `apps/extension/src/gates/{size-gate.ts, extensionPagesCsp.ts, manifest-lint.ts, py-engine-state.ts}`, `apps/extension/py-engine.lock.json`, `apps/extension/src/analyzer/analysisKey.ts`, `apps/extension/src/indexer/ts/projects.ts` (`allowJs`), `apps/extension/package.json` |

## Method

1. **Repository facts** were read at the base revision: the budgets, the CSP string, the engine lock and the JavaScript handling. They are labelled SRC in the survey.
2. **Upstream facts** were taken from primary sources on 2026-12-08:
   - the GitHub REST API (`gh api`): licence SPDX, archived flag, last push, latest release, and file contents such as `ty_wasm/Cargo.toml`, `mago` `crates/wasm/src/lib.rs` and `pyrefly_wasm/README.md`;
   - for review fixes on 2026-12-08: `microsoft/typescript-go` archived state, `scip-code/scip-go`, mago `getIntegrations`, `golang/go` `lib/wasm/wasm_exec.js` (16,992 B, no `eval(` or `new Function` by grep), and the Octoverse 2026 methodology period;
   - the npm registry JSON: `typescript`, `@typescript/native-preview`, `@typescript/typescript6`, `pyright`, `web-tree-sitter`, `ty_wasm`, `intelephense`, `@php-wasm/web`;
   - NuGet: `Microsoft.CodeAnalysis.CSharp`;
   - the vendor pages cited as S1 to S22 in the survey.

   The Intelephense licence was read from the `LICENSE.txt` inside the npm tarball of 1.18.5. The tarball was downloaded to a temporary directory and only that file was read. No code was executed.
3. **Delegated research.** One research agent gathered the Go, Rust and C or C++ rows. It was given neutral questions with no expected verdicts. Its licence, release and archived facts for scip-go, scip-clang, golang/tools, rust-analyzer-wasm and clangd-in-browser were re-queried through the API. The Octoverse 2026 page was re-read directly.
4. **No invented numbers.** `power_analysis.py` was not run. A new language has no dev-frame aggregates, so any sizing would need made-up profiles. Corpus feasibility is a stated judgment.

## Results against the CIB-119 acceptance criteria

| CIB-119 criterion | Result |
|---|---|
| Inventory of current Python, TypeScript, TSX, JavaScript and JSX routing, extensions, analyzer APIs and tests | PASS by reading for routing, extensions and APIs: survey sections 2.1 and 2.2 and policy section 8; ADR-0018 Appendix A is reused, not duplicated. PARTIAL for tests: survey section 2.0 lists the existing routing and refusal test files by name; their contents were not audited and none was run |
| Audit CIB-4, 12, 13, 28 and 29 | PARTIAL. Survey section 2.0 records each ticket's status and what it establishes, from Jira and RESULTS.md. CIB-4 was read for summary and status only |
| Audit the named upstream candidates (TypeScript LS, scip-typescript, rust-analyzer, gopls, scip-java, clangd and scip-clang, Roslyn and scip-dotnet, SourceKit-LSP, scip-ruby, PHP and Dart alternatives) | PASS by reading (survey sections 2.1 to 2.3). Each tool is listed with its source |
| Verify current licences, maintenance, version compatibility, runtime and dependency constraints | PASS for the licence, release and archived facts cited. Version compatibility with our protocol is NOT_VERIFIED (nothing built) |
| Precision, portability, total ownership cost | NOT_VERIFIED. Precision is an expectation only; ownership cost is qualitative |
| User demand | PARTIAL. Only Octoverse 2025 and 2026 were used; there is no product research |
| Per-language capability, feature and provider matrix | PASS: survey section 2, by axis |
| Pinned sources and experiments | Sources: PASS, with dated URLs and API queries. Experiments: **DEFERRED** to per-language spike tickets. The owner is the coordinator, and the trigger is decisions N3 and F4 |
| Ranked roadmap with a GO, DEFER or REJECT rationale | PASS: survey section 4 |
| Syntax versus semantic distinguished explicitly | PASS: policy section 2 (testable rule); survey syntax-class rows |
| No duplication of existing analyzers | PASS: scip-typescript is REJECT. No second Python engine is proposed (ty stays the fallback) |
| Reproducible evidence, independent review, Jira traceability | Evidence: this note. Independent review: **NOT_RUN**. Jira link or comment: **NOT_RUN** (read-only by instruction) |

Because experiments are DEFERRED and independent review is NOT_RUN, **CIB-119 cannot close as fully passing on this PR.**

## Notable findings

1. **There is no `'wasm-unsafe-eval'` in the shipped CSP.** Every WebAssembly engine (ty, Pyrefly, Go, Rust, Sorbet, .NET, tree-sitter) is blocked by the current policy. Allowing WebAssembly is decision N3, and it needs a protected-gate edit. The token is global to all extension pages, so limiting it to analyzer engines would need a built-output gate, not CSP.
2. **No new language has a Jira GO yet, and all are UNSUPPORTED** (policy section 8). The review of head `387a679f` found a decision cycle: GO waited for F4 and N3, F4 waited for GO, and N3 waited for F4. Policy section 8.1 breaks it. An out-of-extension spike needs no F4 or N3, GO follows a spike PASS, and F4 and N3 follow GO. This is proposed ADR-0018 amendment A-2. Go is eligible for SPIKE now (spike authorization: N7).
3. **The TypeScript upstream has moved to native code.** `typescript@7.0.2` (2026-07-08) ships per-platform binaries and "does not ship with an API". The JS line ends at 6.0.x. The extension pins 5.9.3. This is decision N1.
4. **No size gate bounds a non-TypeScript engine.** The Python engine and the stdlib stubs total about 6.3 MB raw and are only hash-gated. This is decision N2.
5. **Upstream drift since ADR-0003:**
   - ty is now 1.3.0, but `ty_wasm` is still `publish = false`.
   - Pyrefly moved to `pyrefly-org`.
   - npm `pyright` is still 1.1.414. The extension builds 1.1.415 from source.
6. `github/stack-graphs` is archived (2025-09-09). The rust-analyzer WASM demo is archived (last push 2022).

## Checks run on this PR

- `git diff --check origin/mvp-1.1...HEAD`: see the PR body for the exact-head result.
- The CI home-path and credential regex (`.github/workflows/ci.yml`, step "No home paths or credential-like strings") was run with `git grep` over the changed files. The result is in the PR body.
- Markdown lint: not applicable. The CI runs no Markdown linter, and `biome.json` `files.includes` does not cover `docs/**`. No pnpm script was run.
- Protected paths: no change under `apps/extension/src/gates/**`, `tools/quality-gates/**`, `.github/workflows/**` or `lazy/containment.test.ts`.
