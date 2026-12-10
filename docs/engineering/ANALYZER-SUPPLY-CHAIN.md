# Analyzer supply chain: threat model and licence audit for the portable index and native provider foundation (CIB-123)

Status: PROPOSED. Docs only. Independent review NOT_RUN. This is an engineering inventory, not legal clearance (same caveat as `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md`). No package was installed, built or run for this document.

Base: `mvp-2.0` at the time of writing (no commit SHA is recorded because the branch moves). Date of registry reads: 2026-12-10.
Evidence classes: SRC (read in this repository at the base), REG (npm registry metadata read with `npm view`, raw output committed in `docs/engineering/evidence/CIB-123/registry-metadata-2026-12-10.txt`), GH (GitHub repository metadata read with `gh api`, same file; this is GitHub's licence detection and release list, not package metadata), JIRA (read-only 2026-12-10), NOT_VERIFIED (not checked).

## 1. Scope and inputs

Ticket CIB-123 (JIRA, MVP 2.0, To Do, parent CIB-118): extend the CIB-32, CIB-46 and CIB-48 security models; audit analyzer licences and supply chain, pin toolchain versions and hashes, secure download and manifest policies, bounded file parsing, process isolation, read-only snapshots, restricted network and filesystem, cancellation. Do not run build scripts, package hooks, procedural macros, compiler plugins, Gradle, Maven, MSBuild tasks or arbitrary project code in ordinary indexing. Acceptance: a threat model and **executable negative tests** for exfiltration, filesystem traversal, malicious config, resource exhaustion and cross-repo data access; where accurate analysis needs unsafe behaviour, document a supported subset or mark the language unavailable; no security exceptions to support a language. Definition of done: reproducible evidence (versions, hashes, fixtures, raw measurements, exact PR head), independent review, explicit PASS/FAIL/BLOCKED/NOT_VERIFIED.

"Portable index and native provider foundation" is read here as the surfaces CIB-123 extends: SCIP import and export (CIB-48), the optional native companion and bridge (CIB-46, ADR-0022 PROPOSED, PR #479), and portable or prebuilt index providers (CIB-73, ADR-0008 section 6 providers B and C). This reading is an interpretation; the ticket does not define the phrase (NOT_VERIFIED).

Dependencies stated as PROPOSED, not accepted: ADR-0018 language registry (CIB-120), ADR-0008 provider seam, ADR-0022 native companion. CIB-32 is In Progress (JIRA). The executable negative tests cannot be written until the sandbox and bridge design of CIB-46 is accepted; they are listed as follow-ups (section 6), status BLOCKED.

## 2. What exists today (SRC)

- Lifecycle scripts are disabled for dependencies: `pnpm-workspace.yaml` sets `onlyBuiltDependencies: []`; CI installs with `--ignore-scripts` (`.github/workflows/ci.yml:81`) and the TypeScript compiler used by tests is installed with `--no-audit --no-fund --ignore-scripts` (`ci.yml:51`).
- The extension ships one runtime dependency, `typescript` pinned exactly to 5.9.3 (`apps/extension/package.json`, dependencies block). The lockfile records its integrity (`pnpm-lock.yaml:5806-5807`), which equals the registry value (section 3).
- The Python engine is built from a pinned Pyright commit and described by a committed lock (`apps/extension/py-engine.lock.json`: Pyright 1.1.415 at commit `1205312ab1ac970ac49b5e0f0cb1967a3e720e5e`, build lockfile sha256, overlay source hashes). Pyright 1.1.415 has no npm release (REG 404, section 3), so it is source-built, not installed from npm. Its bundled-package licence closure is in `PY-ENGINE-LICENCE-INVENTORY.md`.
- A built-output licence and scope check exists in CI (`ci.yml:98`); a `THIRD-PARTY-NOTICES.txt` is required for shipped builds (`docs/discovery/language-support-policy.md` section 6).
- Licence policy: permissive licences acceptable for shipped code (MIT, BSD-2/3, ISC, 0BSD, Apache-2.0, Apache-2.0 WITH LLVM or Swift exception); MPL and GPL, LGPL, AGPL, EPL need a founder decision; proprietary or CDN-only rejected (`language-support-policy.md:108-114`). That policy governs code shipped in the extension. Whether it governs a separately distributed native companion or a user-installed analyzer is NOT decided (open question Q2).
- Archive extraction caps and cancel bounds of the browser path: `docs/engineering/SNAPSHOT-CAPS.md` (all NOT_VERIFIED on real repositories).
- Existing model: `docs/discovery/threat-model-draft.md` T1 (analyzer on malicious content), T7, T8, T10 (supply chain: "pin versions + lockfiles, licence + vulnerability scan in CI, reproducible build, checksum of bundled WASM, no postinstall scripts").

## 3. Licence, pin and hash table (candidate analyzers and exchange libraries)

Every licence entry below is copied from a metadata read, not from memory. "Pin candidate" is the exact value read on 2026-12-10, not an approval and not a decision to use the tool. A hash is only given where the registry returned one; no tarball was downloaded or verified against it (hash verification NOT_RUN).

### 3.1 npm packages (REG)

| Package@version | Licence field | `dist.integrity` (sha512, from registry) | Lifecycle scripts in published metadata | Notes |
|---|---|---|---|---|
| `typescript@5.9.3` (shipped pin) | Apache-2.0 | `sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==` | none listed | Equals the lockfile integrity at `pnpm-lock.yaml:5807`. |
| `typescript@6.0.3` | Apache-2.0 | `sha512-y2TvuxSZPDyQakkFRPZHKFm+KKVqIisdg9/CZwm9ftvKXLP8NRWj38/ODjNbr43SsoXqNuAisEf1GdCxqWcdBw==` | none listed | Decision N1 (language-support-policy section 9) governs any move. |
| `pyright@1.1.414` | MIT | `sha512-FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==` | none; optional dependency `fsevents~2.3.3` | The repo uses 1.1.415 source-built; 1.1.415 is not on npm (REG 404). ADR-0003 names 1.1.414. |
| `fsevents@2.3.3` (optional dep of pyright) | MIT | not read | **`install: node-gyp rebuild`**, `build`, `prepublishOnly` | A native-compile install hook. Blocked in this repo by `onlyBuiltDependencies: []` and `--ignore-scripts`; any consumer that does not set that flag runs it. |
| `@sourcegraph/scip-typescript@0.6.2` | Apache-2.0 | `sha512-ABean4n8irltY8YAsaJXaJT2QnsM5ZwYjZXiL028HTrbUoAvw+BsIn3rN09lMhl8qH5EgZoq5is6Ux5odP8JMA==` | `prepare` (runs yarn and pnpm installs of its test snapshots) | Runtime dependencies include `typescript ^6.0.3`, `svelte ^5.57.3`, `svelte2tsx`, `@scip-code/scip ^0.10.0`, `@bufbuild/protobuf ^2.17.0`. It drives the TypeScript project loader over the target repository; it must not be run on untrusted repositories with their dependencies installed (section 5). Whether `prepare` runs on a registry install: NOT_VERIFIED. |
| `@sourcegraph/scip-python@0.6.8` | MIT (npm field) | `sha512-sSQASCJ022nX6tygIxxK4prCNjWBw/fhXkk8kc60BRdS37ECAFtTU3pGXTf7rOb6JCoc+bhB6EtLnrHR3wZfbw==` | none listed (`prepack` only) | GH licence detection of the repository says `NOASSERTION` (GitHub name "Other"); the head of its `LICENSE.txt` is the Pyright MIT text. The npm field and the repository detection disagree in form; the full licence file and any bundled third-party licences were not read: NOT_VERIFIED. Dependencies include `ts-node`, `glob ^7`, `diff ^5`, `google-protobuf`: age and advisory status NOT_VERIFIED. |
| `@scip-code/scip@0.10.0` | Apache-2.0 | `sha512-tAQfyCv/Kap1XS3Xw/30JVxUfhmWCvfuIa7SOVOiY7xuUQhCa5A7SfevKVWzzB+6wxVo0rC+jUYSjwSP1YnvKw==` | none (`build`, `typecheck`) | Candidate SCIP decoder for TypeScript. `@sourcegraph/scip` is not on npm (REG 404); the schema owner moved or renamed, provenance of the rename NOT_VERIFIED. |
| `@bufbuild/protobuf@2.17.0` | `(Apache-2.0 AND BSD-3-Clause)` | `sha512-hcPkSz6D7MiTU/5VBBhK+kxaYDoOdQ6yJRFJ3kS8Nydp+VZXfg1vrpABKPNod8bXMufsVCmiUJVIKFzCzta4uw==` | none listed | Compound SPDX expression; both are on the permissive list. |

None of these is a dependency of the extension today except `typescript@5.9.3`. Adding a SCIP decoder or protobuf library is a new-dependency request and is not made here.

### 3.2 Native analyzers and SCIP indexers (GH; not npm packages)

The behavioural statements in the Notes column (which tool runs a build tool, cargo or MSBuild) are recalled from general knowledge and NOT verified against upstream documentation; they must be confirmed before any per-language verdict (follow-up F2). GH licence detection is repository-level and not a statement about each release artifact. Release asset lists, checksums and signatures were not examined.

| Tool | Repository | GH licence | Archived | Last push (UTC) | Latest release read (tag, date, asset count) | Hash or signature | Status |
|---|---|---|---|---|---|---|---|
| rust-analyzer | `rust-lang/rust-analyzer` | Apache-2.0 | no | 2026-12-10 | `2026-12-07`, 2026-12-07, 18 assets | NOT_VERIFIED | Dual MIT or Apache is the usual statement; GH reports one: full licence file NOT_VERIFIED. Executes `cargo` and build scripts and proc-macros by default for accuracy: conflicts with the policy (section 5, P1). |
| gopls | `golang/tools` (module `golang.org/x/tools/gopls`) | BSD-3-Clause (repo root) | no | 2026-12-10 | latest `gopls/v0.24.0` tag, 2026-10-15, with 0 release assets (`evidence/CIB-123/registry-metadata-2026-12-10.txt`); no prebuilt binary to hash, NOT_VERIFIED beyond that | NOT_VERIFIED | Needs a Go toolchain and module resolution; may download modules: P1, P3. A separate `gopls` licence file was not found at `gopls/LICENSE` (404): NOT_VERIFIED. |
| scip-java | `sourcegraph/scip-java` | Apache-2.0 | no | 2026-12-09 | `v0.14.2`, 2026-11-12, 2 assets | NOT_VERIFIED | Runs the build tool (Gradle, Maven, sbt) to obtain the classpath: forbidden for ordinary indexing (P1). |
| scip-go | `sourcegraph/scip-go` | Apache-2.0 | no | 2026-12-09 | `v0.2.10`, 2026-11-20, 6 assets | NOT_VERIFIED | Go toolchain required. |
| scip-clang | `sourcegraph/scip-clang` | Apache-2.0 | no | 2026-12-09 | `v0.4.3`, 2026-11-24, 3 assets | NOT_VERIFIED | Needs `compile_commands.json` that a build produces: P1. |
| scip-dotnet | `sourcegraph/scip-dotnet` | Apache-2.0 | no | 2026-12-10 | `v0.2.14`, 2026-05-05, 0 assets | NOT_VERIFIED | MSBuild: forbidden (P1). Zero release assets read. |
| scip-ruby | `sourcegraph/scip-ruby` | Apache-2.0 | no | 2026-12-02 | `scip-ruby-v0.5.1`, 2026-10-22, 10 assets | NOT_VERIFIED | |
| clangd | `clangd/clangd` | Apache-2.0 | no | 2026-10-06 | `23.1.0`, 2026-09-02, 7 assets | NOT_VERIFIED | Part of `llvm/llvm-project`, whose GH licence detection is `NOASSERTION` (Apache-2.0 WITH LLVM-exception is the known form; not read here): NOT_VERIFIED. |
| SCIP schema and tools | `sourcegraph/scip` | Apache-2.0 | no | 2026-12-09 | not read | NOT_VERIFIED | |

NOT_VERIFIED across the table: transitive licence closure of every tool; vulnerability advisories (none queried); reproducible builds; whether release binaries are signed; whether any tool's documentation requires network access or code execution beyond what section 5 allows; the licence of any bundled data (for example type databases). Pinning means an exact release or commit plus the sha256 of the artifact recorded in a committed lock that a test checks, following `py-engine.lock.json` (`language-support-policy.md:118`). Producing those hashes requires downloading artifacts, which was deliberately not done in this docs slice.

## 4. Threat model

Status PROPOSED, unreviewed. Verification entries are future executable tests, all NOT_RUN. Ids use `SC-T` to avoid collision with `threat-model-draft.md` T1 to T11 and ADR-0022 `N-T1` to `N-T14`.

Assets: A1 user source in memory and on disk; A2 derived and imported indexes; A3 credentials (none held by analyzers; ADR-0021 is separate); A4 machine resources; A5 the integrity of the shipped extension and companion; A6 other repositories' data.

| Id | Threat | Surface | Mitigation (proposed policy) | Verification (NOT_RUN) |
|---|---|---|---|---|
| SC-T1 | Exfiltration: an analyzer or imported index sends source or paths to a remote | Native analyzers, SCIP importers, companion | Run with no network namespace or equivalent egress block; the extension offscreen document already has `connect-src` limited to two GitHub hosts (`apps/extension/src/gates/extensionPagesCsp.ts:13`); no telemetry. | Network-capture test while indexing a fixture; any connect attempt fails the test. |
| SC-T2 | Filesystem traversal: archive entries or config paths escape the snapshot (`..`, absolute, symlink, hardlink, case collision), or an analyzer reads files outside the snapshot | Extraction, analyzer file access | Read-only snapshot directory as the only readable root; extraction rejects links and escaping paths; analyzers receive a path to the snapshot only. | Fixture archives per class; canary file outside the root must not be read. |
| SC-T3 | Malicious config executes code or redirects resolution: `build.rs`, procedural macros, `compile_commands.json` commands, Gradle or Maven or MSBuild files, `tsconfig` `extends` and `plugins`, `pyrightconfig` `executionEnvironments`, `.cargo/config`, `go.work` and `replace` | Project loaders | Policy P1: never run a build tool or plugin; read config as data; unsafe keys ignored or the language marked unavailable; no config-directed network access. | Fixtures whose config would create a marker file or contact a listener if honoured; marker and connection must not occur. |
| SC-T4 | Resource exhaustion: decompression bomb, huge file, pathological parse, unbounded memory or disk, fork bomb | Everything that parses | CPU, memory, disk and wall time limits per job; typed `resource-bound` refusal; cancellation within the existing 250 ms acknowledgement bound for the browser (`ADR-0002`), native value NOT_VERIFIED. | Over-limit fixtures; kill at each phase. |
| SC-T5 | Cross-repo data access: one repository's index or source reaches another, or a cache entry is served for the wrong snapshot | Companion cache, imported SCIP | Cache key repository id plus commit SHA plus analyzer and schema version; imports accepted only with matching identity (CIB-48 acceptance 1) and rejected otherwise, never partially reused; per-job private working directory. | Two-repository fixture with overlapping paths; wrong-identity SCIP import rejected. |
| SC-T6 | Poisoned analyzer binary or toolchain download (typosquat, compromised release, tampered mirror) | Download and update of analyzers | Exact version pin and recorded sha256 verified before first execution; HTTPS from a fixed origin; no auto-update; signature verification where upstream provides one (NOT_VERIFIED which do). | Test with a tampered artifact: refused before execution. |
| SC-T7 | Install-time code execution (npm lifecycle scripts, `fsevents` `node-gyp rebuild`, `scip-typescript` `prepare`) | npm-delivered tools | Install with scripts disabled (as CI does) and `onlyBuiltDependencies: []`; prefer vendored, hashed artifacts over installing at the user's machine. | CI check that an install of the candidate under `--ignore-scripts` leaves no executed hook (NOT_RUN). |
| SC-T8 | Dependency installation during analysis (`npm install`, `pip`, `go mod download`, `cargo fetch`) to obtain externals | Analyzer behaviour | Forbidden in ordinary indexing; externals abstain (existing browser behaviour: `node_modules` absent so externals abstain, `analyzer-survey-2026-12.md` section 2.1). | Fixture with a manifest demanding downloads; network and file checks. |
| SC-T9 | Malformed or hostile SCIP file (oversized, truncated, recursive, forged document paths, mismatched identity) | SCIP import | Size and field bounds before decode; identity gate before use; paths normalised and confined to the snapshot; no partial acceptance. | Table-driven import tests (CIB-48 part A). |
| SC-T10 | Licence contamination: a copyleft or non-permissive component enters a shipped or distributed artifact | Build and distribution | Licence screen per `language-support-policy.md` section 6 on the full transitive closure of anything shipped; notices file; open question Q2 for the separately distributed companion. | Built-output licence check (`ci.yml:98`) extended to the companion once it exists. |
| SC-T11 | Analyzer or SCIP output trusted as proof of identity | Provider results | Result bound to the snapshot key and checked, as ADR-0008 section 6 invariant 3. | Contract tests. |
| SC-T12 | Cancellation not honoured, leaving a runaway analyzer or a half-written index served as complete | Native processes | Process group kill on cancel; atomic index publication (write then rename); no partial index served as complete (CIB-47 acceptance 2). | Kill-at-every-phase tests (BLOCKED on CIB-46/47). |

## 5. Proposed policy (for review; not a decision)

- P1. Ordinary indexing runs no build tool, package manager, test, script, procedural macro, compiler plugin or project code (verbatim from the ticket). If accurate results need it, the language is supported in a reduced subset or marked unavailable; no exception is made to support a language. Tools in section 3.2 that need a build (scip-java, scip-clang, scip-dotnet, default rust-analyzer behaviour) are therefore outside the default path; an explicit user-run opt-in mode, if ever wanted, is a separate threat model and a founder decision.
- P2. Analyzers see a read-only snapshot and nothing else; per-job private working directory; egress denied by default; resource limits per job.
- P3. Any download of an analyzer is an exact-version, hash-verified, fixed-origin fetch with no auto-update and no code run before verification.
- P4. Only permissive licences ship in the extension; the licence of anything distributed separately is a decision (Q2).

## 6. Acceptance status (ticket CIB-123)

| Item | Status | Basis |
|---|---|---|
| Threat model written | PASS for the document existing; independent review NOT_RUN | This file, section 4. |
| Licence audit of analyzers | PARTIAL | Section 3: licence fields read for 8 npm packages (REG) and repository-level detection for 9 native tools (GH); transitive closure, release-artifact licences and hashes NOT_VERIFIED. |
| Pin versions and hashes | PARTIAL | npm integrity values recorded as read; native artifact hashes NOT_VERIFIED; no artifact downloaded or verified. |
| Secure download and manifest policy | PROPOSED (P3) | Not implemented. |
| Executable negative tests for exfiltration, traversal, malicious config, exhaustion, cross-repo | BLOCKED | Need the CIB-46 bridge and sandbox design accepted (ADR-0022 PROPOSED) and the CIB-120 registry (ADR-0018 PROPOSED). NOT_RUN. |
| Process isolation, restricted network and filesystem, cancellation | PROPOSED | Requirements only. |
| Documented supported subset or unavailable | PARTIAL | Section 3.2 notes which tools conflict with P1; per-language verdicts are not final. |
| Reproducible evidence (versions, hashes, fixtures, raw measurements, exact PR head) | PARTIAL | Raw registry output committed; fixtures and measurements do not exist. |
| Independent review | NOT_RUN | |
| Jira traceability, release claim | No release claim is made; READY_FOR_RELEASE is false. | |

The ticket cannot be closed on this document.

## 7. Open questions for the founder or owner (not decided)

- Q1. Whether an opt-in user-run build-tool mode (accurate Java, .NET, C++ indexing) is ever acceptable. Recommendation: no for ordinary indexing; any such mode needs its own packet (Level 2, trust boundary).
- Q2. Whether the licence policy of `language-support-policy.md` section 6 governs a separately distributed native companion and user-installed analyzers, or whether copyleft tools may be invoked as separate user-installed programs. Level 2 if it changes an approved limit.
- Q3. New dependencies for SCIP decoding (`@scip-code/scip`, `@bufbuild/protobuf`) or Rust crates: approval at CIB-48 or CIB-47 start.
- Q4. Whether to produce and commit analyzer artifact hashes, which requires downloading binaries (a heavy-lane or owner-run step).

## 8. Follow-ups

F1 download each pinned artifact in an isolated lane and record sha256 and signature status (needs admission and owner approval). F2 read full licence files and the transitive closure for every tool before any shipment. F3 query advisories for pinned versions. F4 executable negative tests (SC-T1 to SC-T12) after the CIB-46 design is accepted. F5 re-check upstream health at each promotion (`language-support-policy.md` section 7).
