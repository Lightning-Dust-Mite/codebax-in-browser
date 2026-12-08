# Analyzer survey and ranked language roadmap (CIB-119; 2026-12-08; status: Proposed; docs only)

Status: **Proposed.** This survey is a desk survey. No analyzer was built or run for it. One npm tarball (Intelephense 1.18.5) was downloaded only to read its `LICENSE.txt`. Every precision statement is an expectation with a reason, never a measurement. The policy that defines the verdict axes is `language-support-policy.md`. Evidence method: `docs/engineering/evidence/CIB-119/README.md`.

Evidence classes:
- **SRC**: read in this repository at `08f7bf89`.
- **WEB**: a primary source fetched on 2026-12-08. The ids S1 to S22 are listed in section 6.
- **API**: GitHub REST API (`gh api repos/...`, `.../releases/latest`, `.../contents/...`) or the npm registry JSON, queried 2026-12-08.
- **NOT_VERIFIED**: no primary source was read.

## 1. Verdict axes

Each analyzer gets **GO / NO-GO / UNKNOWN** on each axis.

| Axis | GO means | NO-GO means |
|---|---|---|
| A1 Browser-runnable | An official JS or WASM artifact or build target exists upstream and is maintained | Needs a JVM, the .NET runtime or a native binary, or the only browser build is archived or third-party |
| A2 CSP today | Pure JS with no `eval` or `new Function` fits the shipped CSP | Needs `eval`, or needs `SharedArrayBuffer` with cross-origin isolation. WASM is **BLOCKED by decision N3**, written "N3" below, not NO-GO |
| A3 Offline and no repository code | Resolves in-snapshot symbols with no network, no dependency download, and no build-script, macro or plugin execution; can abstain on the rest | Precise results require running a build tool or downloading dependencies |
| A4 Size | Fits a recorded budget | Exceeds it. Because no per-engine budget exists (N2), this axis is UNKNOWN for every new engine; known sizes are quoted |
| A5 Precision potential (definitions and references) | A real semantic engine for the language, with references available | Syntax-only, or no references API. UNKNOWN whenever no measurement exists |
| A6 Licence | Permissive (policy section 6) | Proprietary, copyleft runtime, or paid or CDN-only runtime |
| A7 Maintenance | A release or commit within about 6 months and not archived | Archived or abandoned |

Each language gets a **Jira verdict** (CIB-119 AC): **GO** (start the next step now), **DEFER** (a named prerequisite or trigger), or **REJECT** (for this delivery mode, with a reason).

## 2. Analyzer records

### 2.0 Reused records and existing tests (CIB-119 names CIB-4, 12, 13, 28, 29)

| Ticket (Jira status read 2026-12-08) | What it establishes for this survey | Source |
|---|---|---|
| CIB-4 (In Progress): semantic engine protocol, snapshot identity, TypeScript and Python analyzers | The provider protocol and identity reused unchanged by ADR-0018; only summary and status were read here | Jira; ADR-0018 section 1.1 |
| CIB-12 (In Progress): TypeScript LS spike | A live TypeScript LS cannot meet 30 MiB idle or a 100 ms cold click, so queries are served from a persisted index built by a released worker (prelim, Node, tiny project) | Jira; RESULTS.md "CIB-12 prelim" |
| CIB-13 (In Progress): pyright, ty and pyrefly in the browser | Pyright browser build about 0.83 MB gzip JS plus 0.5 MB stubs, about 220 ms worker ready; ty_wasm 8.76 MB WASM; pyrefly_wasm 8.3 MB, no references; all need our own file and config resolution; tiny-corpus accuracy "NOT usable for selection" | Jira; RESULTS.md CIB-13 sections |
| CIB-28 (In Progress): TypeScript indexer to Gate B | Acceptance requires Gate B on the TypeScript corpus and unresolved, external and ambiguous rates; Gate B is NOT_VERIFIED | Jira; v3 protocol |
| CIB-29 (In Progress): Python indexer to Gate B | Same thresholds; import roots and config owned by us; missing dependencies reported, not fetched; Gate B NOT_RUN | Jira; ADR-0010 |

Existing language tests (SRC; listed, not run):
- Python routing under a fake engine: `apps/extension/src/sw/pyRouting.test.ts`. This is routing evidence only (ADR-0010 amendment).
- `unsupported-language` refusals:
  - `swHandler.test.ts`;
  - `sw/indexJobs.test.ts`, `sw/shardQuery.test.ts`, `sw/usagesQuery.test.ts`;
  - `sw/indexMessages.test.ts`, `messages.test.ts`, `usagesMessages.test.ts`;
  - `lazy/usagesView.test.ts`.
- Python engine identity pinned to the lock: `analyzer/pyEngineIdentity.test.ts`.
- Build flag: `analyzer/pyFlag.test.ts`.
- The registry contract tests of ADR-0018 section 7 do not exist yet. They are DEFERRED to M1.

### 2.1 TypeScript and JavaScript (existing engine)

| Analyzer | Facts (source) | A1 | A2 | A3 | A4 | A5 | A6 | A7 |
|---|---|---|---|---|---|---|---|---|
| TypeScript compiler 5.9.3 (shipped as `codebax-ts`) | Pinned in `apps/extension/package.json` (SRC). JS compiler; offscreen bundle measured 3,986,456 B raw and 1,326,964 B gzip against a 1,600,000 B gzip budget (`size-gate.ts`, SRC). JavaScript is indexed through `allowJs: true`, `checkJs: false` (`indexer/ts/projects.ts:62-63`, SRC) | GO | GO | GO (snapshot only; `node_modules` absent, so externals abstain; ADR-0016) | GO (budgeted) | UNKNOWN (Gate B NOT_VERIFIED) | GO (Apache-2.0) | see N1 |
| TypeScript 6.0.x | `typescript@6.0.3`, 2026-04-16 (API, npm). `@typescript/typescript6@6.0.2` re-exports the 6.0 API (API, S2) | GO | UNKNOWN (no scan) | GO | UNKNOWN | UNKNOWN | GO (Apache-2.0) | GO |
| TypeScript 7 (native) | `typescript@7.0.2`, 2026-07-08. Depends on 20 per-platform native packages; exports only `unstable/*` API entry points (API, npm). "TypeScript 7.0 ... does not ship with an API" (S2). `microsoft/typescript-go` is archived (API: `archived` true, last push 2026-08-31; S3) | NO-GO (native; no browser build found) | n/a | n/a | n/a | n/a | GO (Apache-2.0) | GO |
| scip-typescript | v0.6.2, 2026-11-10, Apache-2.0 (API). Node CLI producing SCIP | NO-GO in the extension | n/a | n/a | n/a | n/a | GO | GO |

**scip-typescript: REJECT** under the CIB-119 rule "no duplication of existing analyzers". It wraps the same TypeScript checker that the extension already runs.

**JavaScript: GO, for evidence only.** No new engine is needed. The gap is accuracy evidence (ADR-0018 G1). The TypeScript corpus keeps only `.ts`, `.tsx`, `.mts` and `.cts` files (`tools/scorer/corpus_fetch.py:35`, SRC). Next step: decide F2. Then, after N5, build a JavaScript corpus under its own protocol. JavaScript under `checkJs: false` resolves CommonJS `require` and dynamic patterns less completely than TypeScript resolves typed code. Expected precision is therefore UNKNOWN, and abstention is likely higher.

### 2.2 Python (existing experimental engine; repo audit)

What exists in the repository (SRC):
- **Engine.** Pyright 1.1.415 browser build, built in CI from tag `1.1.415`, commit `1205312a`, through an overlay (`apps/extension/py-engine.lock.json`).
  - `codebaxEngine.js` is 3,278,197 B and `typeshed-stdlib.js` is 3,016,626 B. Both are sha256-pinned.
  - `THIRD-PARTY-NOTICES.txt` is hash-pinned.
- **Worker.** One `new Worker("/pyWorker.js")` site in the offscreen document (ADR-0010, accepted 2026-12-04).
- **Indexer.** `indexer/py/*` (driver, VFS, navigation adapter with named abstain reasons, worker runner, port).
- **Routing.** The build-derived switch `PYTHON_ANALYSIS_ENABLED` routes Python only in designated development and E2E builds (ADR-0010 amendment, 2026-12-06).
- **Licence inventory.** MIT for Pyright, Apache-2.0 with MIT portions for typeshed, and an 11-package closure under MIT and BSD-3-Clause (`PY-ENGINE-LICENCE-INVENTORY.md`). This is not legal clearance.
- **Not established:** real-browser items 1 to 8 of the ADR-0010 amendment (NOT_VERIFIED); Gate B for Python (NOT_RUN); no size gate on the engine bytes (policy N2).

| Analyzer | Facts (source) | A1 | A2 | A3 | A4 | A5 | A6 | A7 |
|---|---|---|---|---|---|---|---|---|
| Pyright browser build (current) | npm `pyright` latest is still 1.1.414 (2026-09-09), with no browser build on npm (API). The repository builds 1.1.415 from source (SRC). The bundle has 0 hits for `eval(`, `new Function` or `WebAssembly`, and one enumerated `Function("return this")` fallback (ADR-0010 section 6, SRC) | GO (pinned source build) | GO (static; real-browser NOT_VERIFIED) | GO (VFS adapter; no network) | UNKNOWN (about 6.3 MB raw, no budget) | UNKNOWN (dev fixtures only; Gate B NOT_RUN) | GO (MIT; GitHub reports NOASSERTION, pinned `LICENSE.txt` read as MIT, SRC) | GO (repository active 2026-12-08, API) |
| ty (Astral), fallback per ADR-0003 addendum | Latest 1.3.0, 2026-12-07, MIT (API). `crates/ty_wasm/Cargo.toml` still has `publish = false` (API). The only npm `ty_wasm` is 0.0.0, published by a third party (API), and stays rejected (ADR-0003 addendum). An earlier dev build measured 8.76 MB of WASM (RESULTS.md, SRC) | UNKNOWN (source build only) | N3 | UNKNOWN | UNKNOWN | UNKNOWN (has goto references, RESULTS.md) | GO (MIT) | GO |
| Pyrefly | Repository moved to `pyrefly-org/pyrefly`; 1.5.2, 2026-12-03, MIT (API). `pyrefly_wasm/` targets `wasm32-wasip1` for the sandbox; not published to npm (API). The stock WASM API had no find-references in a build of commit `d9d921f` on 2026-12-02 (RESULTS.md, SRC); not re-checked for 1.5.2 | UNKNOWN | N3 | UNKNOWN | UNKNOWN (8.3 MB unoptimised at `d9d921f`, SRC) | UNKNOWN for 1.5.2 (no references API at `d9d921f`) | GO (MIT) | GO |

**Python: GO, continue the existing engine.** No re-selection without new evidence (founder decision 2026-12-08b, `browsers_python`). The next steps are the ADR-0010 amendment items and Gate B under v3. ty stays the named fallback. Its upstream has gone 1.x, but it still has no official WASM artifact, and it would need N3.

### 2.3 Candidate new languages

| Language | Analyzer | Facts (source) | A1 | A2 | A3 | A4 | A5 | A6 | A7 |
|---|---|---|---|---|---|---|---|---|---|
| Go | gopls | `gopls/v0.24.0` (tag commit 2026-10-14), BSD-3-Clause (API, S4). Metadata comes "from go/packages, which takes care of invoking `go list`" (S5). No official JS or WASM artifact found (S4) | NO-GO (as shipped) | n/a | NO-GO (needs the `go` command) | n/a | GO (engine-grade) | GO | GO |
| Go | `go/types` stdlib compiled with `GOOS=js GOARCH=wasm` or `wasip1` (a custom indexer, as for TypeScript) | Go documents js/wasm builds with `wasm_exec.js` (S6). `lib/wasm/wasm_exec.js` at `golang/go` master is 16,992 B and contains no `eval(` or `new Function` (API, read 2026-12-08). Whether `go/types` plus an in-snapshot importer works under WASM: NOT_VERIFIED | UNKNOWN | N3 (`wasm_exec.js` itself needs no eval) | UNKNOWN (likely: in-module packages resolvable from source; other modules external) | UNKNOWN | UNKNOWN | GO (BSD-3-Clause) | GO |
| Go | scip-go | v0.2.10, 2026-11-20, Apache-2.0; native; runs `go` commands (API, S7) | NO-GO | n/a | NO-GO | n/a | GO | GO | GO |
| Rust | rust-analyzer | Weekly releases; latest `2026-12-07`; MIT OR Apache-2.0 (API, S8). Build scripts and proc macros run by default; `cargo.noDeps` gives offline analysis without dependency metadata (S9). `rust-project.json` alternative (S10) | NO-GO (native) | n/a | UNKNOWN (with build scripts and proc macros off; degradation NOT_VERIFIED) | n/a | GO (engine-grade) | GO | GO |
| Rust | rust-analyzer compiled to WASM by us from a pinned source revision (the DEFER route) | No upstream-maintained WASM build exists (next row). Would be a self-maintained build (policy N4). Build scripts and proc macros off. Whether it compiles to `wasm32` without threads: NOT_VERIFIED | UNKNOWN (self-built; N4) | N3 | UNKNOWN | UNKNOWN | UNKNOWN | GO (MIT OR Apache-2.0) | UNKNOWN (we would own it) |
| Rust | rust-analyzer WASM demo (`rust-analyzer/rust-analyzer-wasm`) | Archived; last push 2022-06-14; no licence detected (API, S11) | NO-GO (archived) | N3 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | NO-GO |
| C, C++ | clangd | LLVM 23.1.7 (2026-12-02); clangd binaries 100 to 118 MB on Linux and macOS (S12, S13). Apache-2.0 WITH LLVM-exception (S12). Without `compile_commands.json` it falls back to a default command that "works for toy examples" (S14) | NO-GO (native) | n/a | NO-GO (needs a build-derived compile database and system headers) | n/a | GO with a compile database, UNKNOWN without | GO | GO |
| C, C++ | clangd WASM (third-party, `guyutongxue/clangd-in-browser`) | MIT; last push 2025-12-31; needs `SharedArrayBuffer` and cross-origin isolation (S15, API) | NO-GO (third-party) | NO-GO (cross-origin isolation) | NO-GO | UNKNOWN | UNKNOWN | GO | UNKNOWN |
| C, C++ | scip-clang | v0.4.3, 2026-11-24, Apache-2.0; native; requires `compile_commands.json` and building first (S16) | NO-GO | n/a | NO-GO | n/a | GO | GO | GO |
| Java | Eclipse JDT LS | Tags to `v1.64.0`; EPL-2.0 (API). Needs a JVM; Maven or Gradle for the classpath | NO-GO | n/a | NO-GO | n/a | GO | NO-GO (EPL-2.0 runtime, policy 6) | GO |
| Java | scip-java | v0.14.2, 2026-11-12, Apache-2.0 (API; repository now `scip-code/scip-java`). JVM; runs the build | NO-GO | n/a | NO-GO | n/a | GO | GO | GO |
| Java | Browser JVM routes: TeaVM (Apache-2.0, active, API) or CheerpJ | CheerpJ: "Bundling or self-hosting the runtime counts as redistribution"; community tier served from the CheerpJ CDN (S17). Whether TeaVM can compile javac or JDT for analysis: NOT_VERIFIED | NO-GO (CheerpJ); UNKNOWN (TeaVM) | NO-GO (CheerpJ remote code) | NO-GO (classpath) | UNKNOWN | UNKNOWN | NO-GO (CheerpJ); GO (TeaVM itself; JDT is EPL-2.0) | GO |
| Kotlin | kotlin-lsp (JetBrains) | `kotlin-lsp/v271.3588.0`, 2026-11-28, Apache-2.0 (API). JVM | NO-GO | n/a | NO-GO (Gradle) | n/a | GO | GO | GO |
| Kotlin | fwcd kotlin-language-server | 1.3.13, 2025-01-18; last push 2025-06-02 (API) | NO-GO | n/a | NO-GO | n/a | UNKNOWN | GO (MIT) | NO-GO (stale) |
| C# | Roslyn | NuGet `Microsoft.CodeAnalysis.CSharp` 5.12.0 (API); MIT. GitHub Releases is unused (latest there v4.0.1, 2021). Runs on .NET; a browser route would be .NET on WebAssembly (`dotnet/runtime`, MIT). Download size and CSP needs: NOT_VERIFIED | UNKNOWN (.NET WASM route) | N3 (further needs NOT_VERIFIED) | UNKNOWN (in-snapshot sources plus bundled reference assemblies; NuGet packages would be external) | UNKNOWN (expected large) | GO (engine-grade) | GO | GO |
| C# | scip-dotnet | v0.2.14, 2026-05-05, Apache-2.0; .NET; runs MSBuild (API) | NO-GO | n/a | NO-GO | n/a | GO | GO | GO |
| Swift | SourceKit-LSP | `swift-6.4.3-RELEASE`, 2026-11-20, Apache-2.0 (API). Native toolchain; SwiftPM; index store | NO-GO | n/a | NO-GO | n/a | GO | GO | GO |
| Swift | SwiftWasm compiler plus SourceKit | `swiftwasm/swift` active, no licence detected by the API. Whether SourceKit runs under WASM: NOT_VERIFIED | UNKNOWN | N3 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | GO |
| PHP | Intelephense | 1.18.5, 2026-06-21. Server licence "Intelephense Licence": "personal, non-transferable, non-exclusive licence"; premium features keyed (npm tarball `LICENSE.txt`) | NO-GO (Node) | n/a | UNKNOWN | n/a | GO | NO-GO (proprietary) | GO |
| PHP | Phpactor | 2026.11.22.0, MIT (API). Needs a PHP runtime and Composer autoload | NO-GO | n/a | UNKNOWN | n/a | GO | GO | GO |
| PHP | Phpactor on a PHP-to-WASM runtime (for example `@php-wasm/web` 3.1.68, 2026-12-07, from WordPress Playground; npm) | Runtime licence GPL-2.0-or-later (npm). Whether Phpactor runs on it: NOT_VERIFIED | UNKNOWN | N3 | UNKNOWN | UNKNOWN | GO (Phpactor) | NO-GO (GPL runtime, policy 6) | GO |
| PHP | mago (`mago-wasm`) | 1.65.1, 2026-12-06, Apache-2.0 (API). The WASM crate exports `run`, `lint`, `analyze`, `format`, `getRules`, `getPlugins`, `getIntegrations` over a single code string (API, `crates/wasm/src/lib.rs`). No definition or references API | GO (official crate) | N3 | UNKNOWN (single file) | UNKNOWN | NO-GO (no definition or references API) | GO | GO |
| PHP | scip-php (`davidrjenni`) | No releases; MIT; last push 2026-07-09 (API). PHP CLI | NO-GO | n/a | NO-GO (Composer) | n/a | UNKNOWN | GO | UNKNOWN |
| Ruby | Sorbet (`sorbet.run`) | Sorbet `0.6.13744...` 2026-12-07, Apache-2.0 (API). `sorbet.run` commits "the Sorbet WASM payload" on each master build (S18) | GO (official WASM payload) | N3 | UNKNOWN (gems absent: RBI or abstain) | UNKNOWN | UNKNOWN (strong on `# typed:` code; untyped Ruby method calls likely abstain) | GO | GO |
| Ruby | scip-ruby | v0.5.1, 2026-10-22, Apache-2.0 (API); native (Sorbet-based) | NO-GO | n/a | UNKNOWN | n/a | UNKNOWN | GO | GO |
| Ruby | ruby-lsp, Prism | ruby-lsp MIT (VS Code extension release 2026-10-21); Prism v2.1.0, MIT (API). ruby-lsp needs a Ruby runtime; Prism is a parser (syntax only) | NO-GO | n/a | UNKNOWN | n/a | NO-GO (Prism syntax only) | GO | GO |
| Dart | Dart analyzer (DartPad) | DartPad: "analysis and compilation running locally in a WebWorker" (S19); BSD-3-Clause (API). Artifact form (JS or WASM), size and `eval` use: NOT_VERIFIED | GO (upstream browser use) | UNKNOWN | UNKNOWN (pub packages absent) | UNKNOWN | GO (engine-grade) | GO | GO |
| Any language (syntax class) | tree-sitter, `web-tree-sitter` | v0.27.2, 2026-11-07, MIT; WASM (API, npm) | GO | N3 | GO | UNKNOWN | **NO-GO** (syntax only; policy section 2, F3) | GO | GO |
| Any language (scope graphs) | `github/stack-graphs` | Archived 2025-09-09; "no longer supported or updated by GitHub" (S20) | n/a | n/a | n/a | n/a | NO-GO (heuristic; F3) | GO | NO-GO (archived) |

### 2.4 Gate B corpus feasibility per language (estimate)

The v3 draft sizes TypeScript at about 43,000 candidate sites and Python at about 45,200 per language (v3 section 4.5). Under F1(b) each new language starts at the same order of magnitude. It also needs:
- at least 8 heldout repositories with servable sites (20 planned per language);
- an agent-labelling pipeline for its syntax;
- a pinned corpus fetch.

The ratings below are judgments from the ecosystem's dependency structure, not sizings. Nothing here ran `power_analysis.py`, because inventing frame profiles is not allowed.

| Language | Corpus feasibility within v3 cost | Main risk |
|---|---|---|
| JavaScript | Feasible: repositories plentiful; reuses the TypeScript pipeline (CIB-23/58 tooling) | High abstention on dynamic CommonJS lowers served sites |
| Python | In progress (v3 draft); feasible | v3 freeze and validation; labelling cost (N5) |
| Go | Feasible in principle: many self-contained modules | Cross-module calls are external, so served share per repository is UNKNOWN |
| Dart | Doubtful: fewer repositories outside Flutter apps; `pub` dependencies absent | Classifiable-complete count UNKNOWN |
| Ruby (Sorbet) | Doubtful: few typed repositories; the claim would be limited to `# typed:` files | Frame selection bias |
| Rust | Doubtful: macros and build scripts are common and cannot run | Low served share |
| C, C++ | Infeasible without a compile database | Repository floor fails (same class as the TypeScript partial-bucket finding) |
| Java, Kotlin, C#, Swift, PHP | Infeasible until an in-browser engine exists | No engine (A1 NO-GO) |

## 3. Popularity input (GitHub Octoverse)

Octoverse 2026 (S21; metric: "distinct accounts each month that took part through pushes, pull requests, issues, reviews, or comments", each attributed to a repository's primary language; period October 1, 2025 to September 30, 2026) says: "TypeScript first, Python second, and JavaScript third". It also says "Rust grew fastest by percentage among the top languages, doubling in the past year". The 2026 page gives no full ordered top 10.

Octoverse 2025 (S22) lists, after TypeScript, Python and JavaScript: "Java, C#, PHP, Shell, C++, HCL, and Go". That ranking is by the number of distinct monthly contributors who committed code in that language.

Popularity orders demand. It never overrides the A1 to A7 verdicts. Dart and Ruby are not in that top 10.

## 4. Ranking and roadmap

The ranking is by "can it reach SUPPORTED under the policy at the lowest new trust surface", then by demand. **Jira verdict** follows CIB-119 (GO, DEFER, REJECT). Release versions stay evidence-gated.

| Rank | Language | Jira verdict | Delivery path | Prerequisites (all) | Decisions needed |
|---|---|---|---|---|---|
| 1 | Python | **GO** (continue) | Existing Pyright browser build | ADR-0010 amendment items 1 to 8; v3 frozen and validated; Gate B run; licence audit before external distribution | F1; N2 (budget for the existing engine); release approval (separate) |
| 2 | JavaScript | **GO** (evidence). What starts now: the F2 decision packet, and ADR-0018 M1 to M5, which include the honest-unsupported UX (M3) and the claim record (M5). The JavaScript corpus itself waits for N5 | Existing TypeScript engine | F2 decided; ADR-0018 M1 to M5; a JavaScript corpus and protocol after the TypeScript and Python v3 protocol runs (N5(a)) | F2; F1; N5 |
| 3 | Go | **DEFER → SPIKE once N7 is decided** (policy section 8.1; GO follows a spike PASS) | Custom indexer on `go/types` compiled to WASM (preferred over gopls: no `go list`, no module download) | Spike (needs no N3 or F4): `go/types` under WASM in a standalone Worker, in-snapshot importer, no network, abstention on other modules, size, memory, licence. After PASS: GO, then the F4 packet with N3 and N2; CIB-121 lazy loading before EXPERIMENTAL | Spike: N7 only. After GO: F4, N3, N2; corpus: N5 |
| 4 | Rust | **DEFER, past MVP 1.x** (N4 recommendation (a) excludes a self-maintained build in MVP 1.x) | rust-analyzer compiled to WASM by us from a pinned source revision, without build scripts or proc macros | N3; N4 changed to (b); evidence that analysis without macros keeps precision with honest abstention | N3, N4, F4, N2 |
| 5 | Dart | **DEFER** | Dart analyzer as DartPad uses it | Establish the artifact form (JS or WASM, `eval`), size and licence of the bundled SDK summaries | F4, possibly N3, N2 |
| 6 | Ruby | **DEFER** | Sorbet WASM (as `sorbet.run`) | N3; a claim scope limited to typed files must be acceptable (product decision) | N3, F4, N2; claim-scope decision |
| 7 | C# | **DEFER** | Roslyn on .NET WebAssembly | Size and CSP measurement of the .NET WASM runtime; a licence audit of the bundled reference assemblies; NuGet references would be external | N3, F4, N2 |
| 8 | Java, Kotlin | **REJECT** (in-browser, MVP 1.x) | Prebuilt SCIP import only (N6) | No permissive browser-runnable engine; classpath needs a build | N6 (deferred) |
| 8 | C, C++ | **REJECT** (in-browser, MVP 1.x) | Prebuilt SCIP import only (N6) | Precision needs `compile_commands.json` and a build | N6 (deferred) |
| 8 | Swift | **REJECT** (in-browser, MVP 1.x) | Prebuilt SCIP import only (N6) | Native toolchain; SwiftWasm SourceKit unknown | N6 (deferred) |
| 8 | PHP | **REJECT** (in-browser, MVP 1.x) | none today | Intelephense proprietary; Phpactor needs PHP, and the PHP-on-WASM runtime surveyed is GPL-2.0-or-later; mago has no definition or references API | Revisit if mago or another permissive engine adds definition and references to its WASM API |
| n/a | scip-typescript | **REJECT** | n/a | Duplicates the existing TypeScript engine | none |
| n/a | tree-sitter, stack-graphs | **REJECT** as a navigation engine | n/a | Syntax only (F3); stack-graphs archived | F3 |

Rank 1 and 2 add no new runtime surface. Every rank from 3 down needs WebAssembly (N3) or a new delivery mode (N6). That is why the recommended order completes evidence on what already ships before the first new engine. It is not a reason to serialise unrelated work. The Go spike may start once N7 is decided (recommended (a), Level 1 routine), in parallel with Gate B, because a spike needs neither N3 nor F4 (policy section 8.1). N3 and F4 are raised only after the spike passes, which is when ADR-0018 F4 expects a GO (proposed amendment A-2).

## 5. What this survey does not establish

- No precision number for any analyzer. A5 GO means "an engine-grade semantic analyzer exists", not "meets 99%".
- The following are all NOT_VERIFIED, and each is a spike acceptance item:
  - whether `go/types`, rust-analyzer, Sorbet, the Dart analyzer or Roslyn run in the offscreen Worker;
  - their memory and size;
  - whether they need `eval`;
  - whether they abstain rather than guess.
- "Total ownership cost" (CIB-119) is stated only qualitatively, as the prerequisites and decisions columns. No effort estimate is given.
- The CIB-119 ticket names "user demand". The only demand input is Octoverse. There is no product research or user data.

## 6. Sources (all accessed 2026-12-08)

| Id | Source | Used for |
|---|---|---|
| S1 | [Chrome: Manifest content security policy](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy) | Default policy disables WebAssembly; minimum `script-src 'self' 'wasm-unsafe-eval'`; `'unsafe-eval'` rejected |
| S2 | [Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) (2026-07-08) | No API in 7.0; 7.1 to add a new API; `@typescript/typescript6` |
| S3 | [microsoft/typescript-go](https://github.com/microsoft/typescript-go) | Staging repo, native port complete; now archived (API) |
| S4 | [golang/tools](https://github.com/golang/tools) (tags `gopls/*`) | gopls version, licence |
| S5 | [gopls implementation design](https://go.dev/gopls/design/implementation) | go/packages invokes `go list` |
| S6 | [Go wiki: WebAssembly](https://go.dev/wiki/WebAssembly) | js/wasm builds, `wasm_exec.js` |
| S7 | [scip-code/scip-go](https://github.com/scip-code/scip-go) (formerly `sourcegraph/scip-go`) | Version, licence, `go` command dependence |
| S8 | [rust-lang/rust-analyzer releases](https://github.com/rust-lang/rust-analyzer/releases) | Release cadence, licence |
| S9 | [rust-analyzer configuration](https://rust-analyzer.github.io/book/configuration.html) | Build scripts, proc macros, `cargo.noDeps` |
| S10 | [rust-analyzer non-Cargo projects](https://rust-analyzer.github.io/book/non_cargo_based_projects.html) | `rust-project.json` |
| S11 | [rust-analyzer/rust-analyzer-wasm](https://github.com/rust-analyzer/rust-analyzer-wasm) | Archived WASM demo |
| S12 | [llvm/llvm-project releases](https://github.com/llvm/llvm-project/releases) | LLVM version; licence |
| S13 | [clangd/clangd releases](https://github.com/clangd/clangd/releases) | clangd binary sizes |
| S14 | [clangd compile commands design](https://clangd.llvm.org/design/compile-commands) | Fallback command |
| S15 | [guyutongxue/clangd-in-browser](https://github.com/guyutongxue/clangd-in-browser) | Third-party WASM; `SharedArrayBuffer` requirement |
| S16 | [sourcegraph/scip-clang](https://github.com/sourcegraph/scip-clang) | Version; `compile_commands.json`; native only |
| S17 | [CheerpJ licensing](https://cheerpj.com/licensing/) | CDN or paid self-hosting |
| S18 | [sorbet/sorbet.run](https://github.com/sorbet/sorbet.run) | Sorbet WASM payload |
| S19 | [dart-lang/dart-pad](https://github.com/dart-lang/dart-pad) | Analysis in a WebWorker |
| S20 | [github/stack-graphs](https://github.com/github/stack-graphs) | Archived 2025-09-09 |
| S21 | [Octoverse 2026](https://github.blog/news-insights/octoverse/octoverse-commits-pushes-reach-new-highs-in-2026-as-developers-build-with-agents/) (redirects to blog.github.com) | Top 3 languages; Rust growth; metric |
| S22 | [Octoverse 2025](https://github.blog/news-insights/octoverse/octoverse-a-new-developer-joins-github-every-second-as-ai-leads-typescript-to-1/) | Top 10 order and metric |

API rows were queried directly. The repository endpoints were `repos/{owner}/{repo}` (licence, archived, `pushed_at`), `.../releases/latest` and `.../contents/...`. The registries were `registry.npmjs.org/{package}` and `api.nuget.org/v3-flatcontainer/microsoft.codeanalysis.csharp/index.json`. The Go, Rust and C or C++ rows were gathered by a delegated research agent. Their releases, licences and archived states were spot-checked again through the API on the same day: scip-go, scip-clang, golang/tools, rust-analyzer-wasm and clangd-in-browser. S21 was re-read directly.
