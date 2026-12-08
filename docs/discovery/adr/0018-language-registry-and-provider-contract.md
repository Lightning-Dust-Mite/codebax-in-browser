# ADR-0018: Language registry and language-analyzer contract (status: PROPOSED, CIB-120; docs only, no code; Level 1 routine architecture except the decisions listed in section 9, which are founder decisions and are NOT assumed here)

Status: PROPOSED. An independent review precedes ACCEPTED. Nothing in this ADR is implemented, built or run in a browser.

Base: `origin/mvp-1.1` at `8a0f0155` (equal to `mvp-1.0` at the mvp-1.1 checkpoint). Every `file:line` below was read at that commit. Paths are under `apps/extension/` unless stated otherwise. Evidence classes: SRC (read from this repository), BUILT (read from a locally built bundle whose source revision was not recorded, so it is indicative only), NOT_RUN (nothing executed). The audit with full evidence is Appendix A. The evidence note is `docs/engineering/evidence/CIB-120/README.md`.

Numbering: the brief named `0017`, but `0017-golden-journey-test-strategy.md` already exists on `mvp-1.0` and `mvp-1.1`. When this was written, no branch or open PR added `0018`, so this ADR is `0018`. **Reservation and collision rule.** `0018` exists only on `mvp-1.1`, and `mvp-1.0` keeps moving. A new ADR on `mvp-1.0` could therefore also take `0018`. If that happens before or during propagation between versions, the ADR that merged to its branch first keeps `0018`. Only if this ADR is the later one is it renumbered, to the next free number on every branch, and its in-repo references and its row in the ADR index are updated in the same PR. An ADR that merged first is never renumbered. This is the one exception to stable ADR ids (`docs/discovery/DOC-CONVENTIONS.md`, "Links and ids"), and it applies only to a proposed id that has not yet merged on every branch (the ADR index page says merged ids are never renumbered). The ADR index is `apps/website/site-content/docs/adr/index.md`, which lists this ADR as PROPOSED. The coordinator's decision registry lives outside the repository and is not edited here.

Authority and inputs:
- Jira CIB-120 (parent CIB-118; siblings CIB-119, the OSS analyzer survey, and CIB-121, lazy loading and resource lifecycle; downstream CIB-124, polyglot routing at MVP 2.0), read 2026-12-08.
- The founder dev-ahead decision of 2026-12-08 (`founder_decisions_2026_12_08b.dev_ahead`): versions are developed in parallel and version isolation is preserved.
- Release state `READY_FOR_RELEASE` = false, from the top-level `ready_for_release` field of the same file.
- Both come from `CAMPAIGN_STATE.json`, the coordinator's workspace file. It is outside this repository and was read, not edited.
- The founder navigation decision of 2026-12-03: unresolved means abstain, and there is no lexical guessing.
- ADR-0003, ADR-0004, ADR-0005, ADR-0006, ADR-0007, ADR-0008 (sections 6, 12 and 13), ADR-0010, ADR-0012, ADR-0016.
- `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md`.

## 1. Context

MVP 1.0 supports one semantic engine, the TypeScript checker, for TypeScript and JavaScript. A second engine, the Pyright browser build for Python, ships only in designated development and E2E builds (ADR-0010 amendment of 2026-12-06). CIB-118 adds further languages from MVP 1.1 onward. CIB-120 asks for four things:
- an audit of what is already language-neutral;
- a contract that a new language must satisfy;
- executable contract tests and a minimal migration plan;
- unknown languages handled with no analyzer initialization and an honest "unsupported" message.

The audit (Appendix A) finds that the persistent formats are already language-neutral: the CBXS and CBXR shards, the `SnapshotKey` and `keyString`, the store and `checkShard`. The language-specific parts are spread over the following places, each with Python hard-coded beside the TypeScript default:
- the `languageOfPath` regexes;
- four copies of the routing guard `language === null || (language === "python" && !pythonEnabled)`;
- four `language === "python" ? PY : TS` ternaries;
- the offscreen dispatch;
- the TypeScript language set inside `analyzerHost`.

Language enters the Gate B scorer twice. The scorer's language names differ from the extension's ids. The Holm family is built from whatever languages the caller passes in.

### 1.1 Reused records (CIB-120 says to reuse CIB-4, CIB-66, CIB-48 and CIB-104; read from Jira 2026-12-08)

| Ticket | What it establishes | How this ADR relies on it |
|---|---|---|
| CIB-4 (MVP 1.0 semantic engine, In Progress) | A versioned provider and query protocol; snapshot identity of repo, commit, config, dependency fingerprint and analyzer or schema; UTF-8 and UTF-16 mapping; explicit unresolved results; the 99/99/95 targets | Sections 3.3 and 3.4 reuse its protocol, identity and position rules unchanged. Its "dependency fingerprint" is only partly realised today (Python: the engine hash; TypeScript: the pinned version plus a hand-bumped options tag; no repository dependency inputs). Section 3.4 records this as an existing limitation (G7) |
| CIB-66 (ADR-0008) | Browser adapters, host selection and the deferred `IndexProvider` seam | Section 5: host selection is per browser; `IndexProvider` is orthogonal and deferred to CIB-73 |
| CIB-48 (MVP 2.0 SCIP import and export, WASM-versus-native benchmark) | A SCIP index is accepted only with an exact repository, commit and analyzer or schema match; Rust or WASM only where measured | A SCIP-imported or exported index is a producer identity (`AnalyzerIdentity`) and goes through the same key check. No SCIP or WASM work is designed here; WASM for any new engine is decision F4 |
| CIB-104 (cross-browser epic) | One codebase, shared analyzers and protocol, adapters only for demonstrated differences, no permanent keep-alive, no per-browser forks | The registry is browser-independent. Firefox reaches every language through the same ADR-0008 section 13 host |

## 2. Decision drivers

1. **Preserve MVP 1.0 behaviour exactly.** Keep the same `SnapshotKey` values, shard bytes, wire strings (`"typescript"`, `"javascript"`, `"python"`) and refusal order: commit resolution, then route, then snapshot download, identity before store. Leave the frozen scorer and gates unchanged.
2. **No speculative refactor and no duplicated registry** (CIB-120 acceptance). Replace the existing duplicated decisions with one table. Do not wrap the TypeScript or Python indexers in a new class hierarchy.
3. **Keep one semantic engine per language and the same shard formats everywhere** (ADR-0008 driver 1).
4. **Fail closed.** An unknown or disabled language is refused after commit resolution through the repository API (unchanged), but before the snapshot download, before the store is opened, and before any analyzer construction or engine load. The refusal is stated to the user as "not supported", never as a generic outage.
5. **Never pool accuracy across languages.** A Gate B claim attaches to one language, one feature and one analyzer identity.
6. **Do not grow any permission, host, CSP, dependency, storage-retention or budget surface by adding a language** (founder decisions of 2026-12-03 and CIB-121).

## 3. Decision

### 3.1 One pure language registry (the only new module)

Add one pure, service-worker-safe module, `src/analyzer/languages.ts`. The location is a proposal for the implementing ticket. It exports a frozen table of `LanguageDescriptor`. Every existing call site that branches on a language reads this table instead. The type below is a specification only. No code is added by this ADR.

```ts
/** Extension-side language id: the existing wire string, unchanged. Lower-case ASCII, at most 32 bytes (protocol.ts LIMITS.maxLanguage). */
type LanguageId = "typescript" | "javascript" | "python"; // grows only by adding a descriptor

/** The engine that produces shards. Several languages may share one (TypeScript and JavaScript share `codebax-ts`). */
type AnalyzerIdentity = {
  id: string;            // SnapshotKey.analyzer.id, e.g. "codebax-ts", "pyright-codebax"
  version: string;       // SnapshotKey.analyzer.version; MUST change when the engine build, its pinned dependency or its bundled stubs change
  optionsTag: string;    // first frame of configFingerprint; bumped when the indexer's options change
  /** Snapshot paths whose bytes enter configFingerprint (sorted, length-framed). `null` means only `optionsTag` is hashed (Python today). */
  configInputs: RegExp | null;
  /** Where it may run. Every value is an analyzer-zone context, never the service worker or a page. */
  host: "offscreen-document" | "offscreen-worker";
  /** Wall-clock bound of one job, enforced in the analyzer zone. A language never raises the global LIMITS or the one-job slot. */
  jobTimeoutMs: number | null; // null = bounded only by the client's forceRelease (TypeScript today)
};

type Tier =
  | "semantic"   // the engine resolves names semantically. Abstains when it cannot (FLAG_ABSTAIN), never guesses
  | "off";       // the feature is not produced: the reply is an explicit refusal, never an empty answer
// A "syntactic" or "lexical" tier is deliberately absent: the founder decision of 2026-12-03 forbids lexical guessing (section 9, F3).

type LanguageDescriptor = {
  id: LanguageId;
  /** Exact, case-sensitive path suffixes (today's regexes, unchanged). The first matching descriptor wins; the order is fixed. */
  suffixes: readonly string[];
  analyzer: AnalyzerIdentity;
  /** The build-derived switch that enables routing. `always` for TypeScript and JavaScript; Python is `py-engine` (PYTHON_ANALYSIS_ENABLED). */
  enabledBy: "always" | "py-engine";
  capabilities: { definition: Tier; references: Tier; hover: Tier };
  /** Name of this language in the Gate B corpus and scorer, or null when no corpus exists for it (section 3.6). */
  gateBLanguage: "TypeScript" | "Python" | null;
};
```

The registry provides three pure functions. Each one replaces existing duplicated code.

| Function | Replaces |
|---|---|
| `routeLanguage(path, flags) -> { ok: true; descriptor } \| { ok: false; reason: "unsupported-language" }` | `languageOfPath` (`analysisKey.ts:39-44`) together with the four copies of the routing guard (`swHandler.ts:102-103`, `sw/shardQuery.ts:185-186`, `sw/indexJobs.ts:128-129`, `sw/usagesQuery.ts:46-47`) |
| `analyzerOf(id)` | the two Python-or-TypeScript analyzer ternaries (`analysisKey.ts:92`, `sw/shardQuery.ts:81-83`), the options-tag ternary (`analysisKey.ts:76`) and the TypeScript-only config branch (`analysisKey.ts:77`) |
| `sourceFilter(id)` | the progress file-count ternary (`sw/indexJobs.ts:76`), the duplicated Python file patterns (`analysisKey.ts:33`, `sw/indexJobs.ts:46`, `indexer/py/vfs.ts:7`, `indexer/py/driver.ts:48`) and the snapshot allowlist source regex (`snapshot/allowlist.ts:6`), which becomes the union of all descriptors' suffixes |

**Equivalence requirement.** On every input, the registry reproduces today's constants and outputs byte for byte. This covers `TS_ANALYZER`, `PY_ANALYZER`, `TS_OPTIONS_TAG`, `PY_OPTIONS_TAG`, the `CONFIG` regex, `configFingerprint`, `snapshotKeyFor` and `languageOfPath`. Section 7 states this as executable tests. The registry changes where these decisions live. It changes no value.

### 3.2 Routing is by explicit path suffix, before the snapshot download

Language is decided from the file path alone. The decision is made before the snapshot download (`swHandler.ts:7-9`), but after commit resolution through the repository API. At all four guard sites, `api.github.com` resolution runs first:

| Site | Commit resolution | Language guard |
|---|---|---|
| `swHandler.ts` | `:84` (`resolveRoute`) | `:102-103` |
| `sw/shardQuery.ts` | `:182` | `:185-186` |
| `sw/indexJobs.ts` | `:125` | `:128-129` |
| `sw/usagesQuery.ts` | `:44` | `:46-47` |

The API adapter is `githubApi.ts:14`. This ADR keeps that order unchanged. The guard reads the path of the displayed identity at `swHandler.ts:102`, `sw/shardQuery.ts:185` and `sw/indexJobs.ts:128`, but at `sw/usagesQuery.ts:46` it reads `path` from the request, not a resolved path. The rules are:
- **Content sniffing is rejected.** Shebangs, linguist attributes and modelines would need bytes before the download decision (section 8, A5).
- **Mixed TypeScript and JavaScript** stays one analyzer and one snapshot key. `typescript` and `javascript` share `codebax-ts`, and both hash `TS_OPTIONS_TAG` (`analysisKey.ts:76-81`). So a `.js` page and a `.ts` page of the same commit resolve to the same snapshot.
- **Declaration and stub files** (`.d.ts`, `.pyi`) route to the language of their implementation family, as today.
- **Generated or vendored files** are not detected. They route by suffix like any other file (UNKNOWN impact, Appendix A, gap G9).
- **Header files of other languages** (`.h`, `.hpp`) have no descriptor today and are therefore `unsupported-language`. A future C-family descriptor must decide its own header rule (CIB-119).
- **Polyglot indexing of one repository is CIB-124.** That covers several analyzers per commit, collision regression and cross-language edges. This ADR only guarantees that two analyzers for the same commit never share a key, because `keyString` includes `analyzer.id` and `analyzer.version` (`snapshot.ts:109-121`; ADR-0010 decision 8).

### 3.3 Capability declaration and abstention semantics (one vocabulary for every language)

A provider (one descriptor plus its engine) must produce exactly the existing records:
- CBXS for definitions;
- CBXR plus `refCoverage` for references;
- CBXH for hover, which is not yet routed.

It reports outcomes only through the existing typed states:

| Situation | Required output (existing mechanism) |
|---|---|
| Name not resolvable, dynamic, or import unresolved | Occurrence carries `FLAG_ABSTAIN` (`defShard.ts:19`). Python's adapter already names the reasons: `import-unresolved`, `no-declaration`, `no-symbol`, `target-outside-snapshot` (`indexer/py/navAdapter.ts:27`) |
| Target outside the snapshot (library, stdlib) | `FLAG_EXTERNAL` (`defShard.ts:20`). Never navigates |
| Feature tier `off` | An explicit refusal. A missing `refCoverage` means "unknown", never "no usages" (`analyzer/protocol.ts:63-72`, ADR-0012 section 5a) |
| Snapshot not fully indexed | `partial` with typed reasons (`protocol.ts:46`). Served only under ADR-0016's tag and build switch |
| Language not routed (unknown, or disabled by build) | `unsupported-language` before the snapshot download and before the store is opened (`swHandler.ts:102-108`; commit resolution has already run, section 3.2) |
| Engine failure, libraries or stubs missing, no host | `unavailable` with `analyzer-error`, `libs-unavailable`, `files-unavailable` or `no-host` (`protocol.ts:47`, `swAnalysis.ts:19`) |

**Positions.** CBXS columns are UTF-16 code units and lines are 1-based (`defShard.ts:1-8`, ADR-0004). Paths are NFC UTF-8 (`defShard.ts:51-56`). A provider whose engine reports UTF-8 byte offsets or code points converts exactly once, inside its adapter, before encoding. This mirrors Python's adapter, which needs no conversion because Pyright positions are JavaScript string offsets (`indexer/py/navAdapter.ts:16`). The scorer converts to code points once, at its own boundary. Each descriptor's adapter test must include a non-BMP identifier and a non-BMP string before the identifier on the same line.

**Typed errors.** `UnavailableReason`, `AnalysisUnavailableReason` and `PartialReason` are closed unions. A new language may add a member only additively, with a parser test. The page-facing status regexes already accept any `[a-z][a-z0-9-]{0,39}` (ADR-0008 section 12.4).

### 3.4 Version and option fingerprint

`SnapshotKey.analyzer.version` is the only invalidation mechanism, so the contract requires it to change whenever any of these change:
- the engine build;
- its pinned dependency version;
- its bundled standard library or stubs.

Python already meets this: the version carries the first 12 hex digits of the engine sha256 (`analysisKey.ts:22-25`, `pyEngineIdentity.ts:14-16`, pinned by a test against `py-engine.lock.json`). TypeScript carries the pinned `typescript` version (`analysisKey.ts:13`). The bundled lib set is covered by bumping `TS_OPTIONS_TAG` by hand (`analysisKey.ts:15-16`), which is a convention, not a test (gap G7). `configInputs` declares exactly which snapshot files may change the key. Repository files that the snapshot allowlist drops can never enter the fingerprint. Toolchain and dependency fingerprints beyond these are not captured: `node_modules` and external configs are not in the snapshot (ADR-0016). The contract records this as an existing limitation, not as a new mechanism.

### 3.5 Resource limits and trust boundary

**Resources.** A language inherits the global bounds and may only narrow them:
- the protocol `LIMITS` (`protocol.ts:29-41`: 20,000 files and 64 MiB per request);
- the single index job slot (`sw/indexRegistry.ts:18`);
- the TypeScript single-run slot in the offscreen handler (`indexer/ts/offscreenHandler.ts:120-134`);
- the client's 30 s release.

A descriptor may declare a tighter `jobTimeoutMs`; Python's is 100 s (`indexer/py/pyWorkerFiles.ts:21`). The founder-approved budgets are unchanged: 512 MiB build peak, 30 MiB idle, reclaim within 30 s, cancel acknowledgement within 250 ms. A new language is never a reason to raise them (CIB-121). Lazy loading, "only the selected analyzer is instantiated" and per-language memory measurement are owned by CIB-121. This ADR records one input for it: the offscreen document decodes the TypeScript library blob once per document, at start-up (`entrypoints/offscreen/main.ts:20-23`). Every request, Python included, waits on that decode through the gated port (`:40`). See gap G5.

**Trust boundary.** Providers run only in the analyzer zone, meaning the offscreen document or its one identity-bound Worker:
- never in the service worker, which is guarded by the `typescriptResidue` and `bundleResidue` lints (`gates/manifest-lint.ts:230-234`, `gates/boundaries.ts:169-173`);
- never in a page.

Outputs are data only, validated by the decoders (`defShard.ts`, `refShard.ts`). Providers have no network access (ADR-0010 network isolation) and never execute repository code. The registry module itself is pure data plus functions and ships in the service worker. It must not import an engine. A new engine that needs any of the following is a founder decision (section 9, F4), not a registry change:
- a second `new Worker(...)` site;
- WebAssembly;
- a new CSP token;
- a new dependency;
- a new host.

### 3.6 How Gate B accuracy claims attach

A claim is a tuple: (extension `LanguageId`, feature, `analyzer.id@version`, corpus version, protocol version, verdict). It is recorded per language. A release message may cite a claim only for the language and feature it names. In detail:

- **Name mapping.** The scorer names languages `"TypeScript"` and `"Python"` (`tools/scorer/corpus_fetch.py:33-36`, `tools/scorer/corpus_labels_artifact.py:21`). The extension uses lower-case ids. The descriptor's `gateBLanguage` is the only mapping. `javascript` maps to `null`, because the TypeScript corpus keeps only `.ts`, `.tsx`, `.mts` and `.cts` source files (`corpus_fetch.py:35`). JavaScript therefore has no accuracy evidence of its own and may not borrow TypeScript's (gap G1, decision F2).
- **No cross-language pooling.** `corpus_stats.evaluate` already prepares each language separately (`tools/scorer/corpus_stats.py:463-475`). However, its Holm family is 3 metrics times however many languages the caller passes (`corpus_stats.py:476-477`). The frozen v3 protocol pre-registers exactly 6 tests, TypeScript and Python (`GATE-B-SAMPLING-PROTOCOL-V3.md` section 3). Passing a third language into that call would silently change the TypeScript and Python verdicts. **Contract rule: a new language never enters the frozen TypeScript and Python evaluation.** It gets its own pre-registered protocol and its own corpus version, frozen before any label or score is read, and its own call. The per-test stringency of that call is decision F1.
- **Precision tier.** The per-language, per-feature precision tier is the claim verdict (PASS, NOT_VERIFIED or NOT_RUN) read from this claim record. It is never declared in the descriptor. The descriptor's `Tier` only says whether a semantic engine produces the feature at all.
- **Two claims stay distinct.** Engine routing evidence (fake-engine tests, ADR-0010 amendment) and accuracy evidence (Gate B) are different claims. A descriptor's `capabilities` say what the engine produces, never how accurate it is.

## 4. What changes and what does not (for the implementing tickets)

| Changes (by later, separate PRs; section 6) | Does not change |
|---|---|
| New `src/analyzer/languages.ts` (pure table plus three functions) | `SnapshotKey`, `keyString`, `checkShard`, `SNAPSHOT_SCHEMA_VERSION`, CBXS, CBXR, CBXH bytes |
| The four routing guards and four ternaries call the registry | The wire `language` strings and the `analyzer` ids and versions in stored manifests |
| `languageOfPath` becomes a thin wrapper (kept for its callers and tests) | The refusal order: route, then download, then analyze; identity before store |
| Content-side mapping of `unsupported-language` to an honest string (M3, needs a measurement and an owner ASK) | `src/gates/**`, `tools/quality-gates/**`, `.github/workflows/**`, `lazy/containment.test.ts`, the frozen scorer and the Gate B v3 protocol |
| | Permissions, hosts, CSP, dependencies, storage retention, budgets |

## 5. Relationship to other records

- **ADR-0008 section 6 `IndexProvider`.** That interface answers where a shard comes from: local on-demand, prebuilt import or personal remote (deferred to CIB-73). This ADR answers which engine produces shards for a language. The two are orthogonal. An `IndexProvider` would carry `Provenance.producer`, which equals this ADR's `AnalyzerIdentity` `{id, version}`, and must refuse `analyzer-incompatible` when the producer is not a registered descriptor's analyzer. This ADR therefore does not use the word "IndexProvider" and adds no provider id. The name `sw/indexRegistry.ts` (the one-job registry) is unrelated, and the new module is deliberately not called a registry of jobs.
- **ADR-0008 section 12.4 host selection** is per browser, not per language. A descriptor's `host` field names which analyzer-zone context it needs. On a browser where `selectAnalyzerHost` returns `none`, every language is `unavailable: no-host`. On Firefox, the section 13 Worker host and keep-alive is the only path for any language, Python and TypeScript alike.
- **ADR-0010** (Python worker), **ADR-0012** (CBXR, coverage), **ADR-0016** (Tier A partial serving, TypeScript only today: by grep, no file under `indexer/py/` sets the serving tag; the wire parser accepts it generically, `analyzer/protocol.ts:327-330`).
- **CIB-119** chooses which languages to add, using this contract as the acceptance checklist. **CIB-121** owns lazy loading and lifecycle. **CIB-124** owns polyglot routing and collision regression.

## 6. Minimal migration plan (one ticket per PR; each keeps MVP 1.0 behaviour; base `mvp-1.1`)

| Step | Change | Level | Gate or ASK |
|---|---|---|---|
| M1 | Add `languages.ts` and the contract tests of section 7 (golden equivalence with today's constants). No caller changes. | 1 | None. Unit tests only. Verify the built service worker with `check-built` on hosted CI, because the residue lint is quote-sensitive (gap G8) |
| M2 | Point the four routing guards, four ternaries and four Python file-pattern copies at the registry. Existing tests unchanged and green. | 1 | Same as M1. The snapshot allowlist (`snapshot/allowlist.ts`) is not a protected path, but its output must stay identical (golden test) |
| M3 | Honest unsupported UX: carry `unsupported-language` to the page as its own status in `lazy/transport.ts:44` and `lazy/indexClient.ts:96`, with one short string ("Codebax doesn't support this language yet."). | 1 for the code, but the bytes count against the founder-approved lazy and content budgets | Needs measured lazy-chunk bytes before and after, and the size gate. If any `src/gates/**` constant must change, it needs an owner ASK with a patch, independent review and hosted CI (ADR-0008 section 12.5 procedure) |
| M4 | Offscreen fail-closed on an unregistered language before `getLibFiles()` and before any engine (`indexer/ts/offscreenHandler.ts:106-111`). Defence in depth: the service worker already refuses first. | 1 | None |
| M5 | Per-language Gate B claim record (a doc table keyed by the section 3.6 tuple). No scorer change. | 1 | None. The scorer stays frozen |
| Each new language | One descriptor, one adapter, its own engine PRs, its own Gate B protocol | 1 for the descriptor; Level 2 items per section 9 | CIB-119 GO, CIB-121 lifecycle, and F4 approvals before any engine lands |

## 7. Contract tests (specification; executable tests are DEFERRED to M1)

CIB-120 requires executable contract tests. This PR is docs only by instruction, so that criterion is **DEFERRED**. The owner is the M1 implementing ticket (a CIB-120 child or follow-up, to be created by the coordinator). The trigger is the merge of this ADR as PROPOSED. CIB-120 therefore cannot close as fully passing on this PR. The tests M1 must add:

1. **Golden equivalence.** For a fixed path table, `routeLanguage` equals today's `languageOfPath` plus the guard. The table covers every suffix in `analysisKey.ts:30-33`, upper-case variants (`FOO.PY`, which stays unsupported), `.d.ts`, `.d.mts`, `.pyi`, `.json`, `.md`, an empty string and paths with dots in directories, each with Python on and off. Also: `analyzerOf` equals `TS_ANALYZER` and `PY_ANALYZER`; `configFingerprint` and `snapshotKeyFor` produce identical hex and keys for a fixed snapshot of each language.
2. **Unknown language: no initialization.** An unknown suffix yields `unsupported-language` with zero snapshot loads (`deps.load`), zero `openStore`, zero analyzer client and zero offscreen document. A spy asserts each count is 0 (M2). Repository API calls for commit resolution stay as they are today, and the refusal order is unchanged (section 3.2). An offscreen request with an unregistered `language` string gets `unsupported-language` without calling `getLibFiles` or the Python factory (M4).
3. **Descriptor invariants.**
   - Ids are unique, lower-case and at most 32 bytes.
   - Suffix sets are pairwise disjoint.
   - `analyzer.id` is shared only when every option and `configInputs` agree.
   - No descriptor declares a tier outside `semantic | off`.
   - `gateBLanguage` is unique among non-null values.
   - The union of suffixes equals the allowlist's source regex.
4. **Key isolation.** For every pair of descriptors with different `analyzer.id`, a shard published under one key is never returned for the other (extends the existing fake-engine routing tests).
5. **Position units.** Adapter-level tests per language: a non-BMP identifier and a non-BMP prefix on the same line round-trip to the expected UTF-16 columns.
6. **Negative controls.** A descriptor with an overlapping suffix, a duplicate id or a `syntactic` tier fails test 3. A third language passed to a Gate B evaluation helper that wraps the frozen pair raises an error (implemented in a new wrapper, not in the frozen `corpus_stats.py`).

## 8. Alternatives considered and rejected

| Id | Alternative | Reason rejected |
|---|---|---|
| A1 | Build ADR-0008 section 6 `IndexProvider` now and fold languages into it | Different axis (where a shard comes from, versus which engine). It is deferred to CIB-73 with an explicit trigger. Building it now is speculative (CIB-66 rule) |
| A2 | Downloadable language packs or plugins | Remote executable code is forbidden in MV3 and by CIB-121. It needs a new host permission (founder decision 2). It breaks hash-pinned engine identity |
| A3 | A generic in-browser LSP adapter as the provider interface | Shards, not live LSP sessions, are the product contract (ADR-0002, ADR-0007). An LSP host per language multiplies resident memory against the 30 MiB idle budget. Each engine already needs a bespoke virtual file system (ADR-0006, ADR-0010) |
| A4 | A new record kind or schema version per language | CBXS, CBXR and CBXH are already language-neutral (Appendix A, N1 to N3). A per-language format would fork the decoders and the store |
| A5 | Language detection from content (shebang, linguist, modeline) | Needs file bytes before the route decision, so it would download for files the product then refuses. It also contradicts the route-before-download property (`swHandler.ts:7-9`) |
| A6 | A common base class or abstract indexer for the TypeScript and Python indexers | Speculative refactor (CIB-120 acceptance criterion). The two indexers deliberately share shapes without imports (`indexer/py/port.ts:1-5`) |
| A7 | One Gate B claim covering several languages, or adding languages to the frozen family | Pooling hides per-language failure. Changing the frozen family of 6 changes pre-registered verdicts (section 3.6) |
| A8 | A "syntactic" or lexical fallback tier for languages without a semantic engine | Contradicts the founder's 2026-12-03 "no lexical guessing" navigation decision. Recorded as decision F3, not designed |
| A9 | Per-language snapshot stores or quotas | Changes storage and retention behaviour (a Level 2 item). The shared LRU store and keying already isolate languages by analyzer id |

## 9. Ownership of decisions

**Level 1, decided by this ADR as routine architecture once it is ACCEPTED:**
- the registry module and its shape;
- routing by suffix;
- the capability and abstention vocabulary, which reuses existing states;
- the fingerprint rule;
- the resource-inheritance rule;
- the rule that a new language never joins the frozen Gate B evaluation;
- the migration steps M1, M2, M4 and M5.

None of these changes a product guarantee, trust boundary, permission, data or privacy property, public compatibility or an approved limit.

**Founder decisions needed (Level 2; none is assumed; each has a recommendation):**

| Id | Decision | Options | Recommendation |
|---|---|---|---|
| F1 | Statistical stringency for a new language's Gate B claim | (a) A family of 3 tests at FWER 0.05 per language. Easier per test than today, which the v3 protocol calls unjustified convenience. (b) Each new language's tests run at a per-test alpha no looser than the frozen family's strictest Bonferroni alpha (0.05/6). (c) Re-register one larger family across all languages at each release. This re-opens frozen TypeScript and Python verdicts | **(b)**. A new language never gets an easier bar than TypeScript and Python, and the frozen verdicts stay untouched |
| F2 | JavaScript claim scope | (a) Keep routing `.js`, `.jsx`, `.mjs` and `.cjs` to the TypeScript engine, and state JavaScript accuracy as NOT_VERIFIED in every release claim. (b) Commission a JavaScript Gate B corpus. (c) Stop routing JavaScript until it has evidence | **(a)** for MVP 1.x. It preserves MVP 1.0 behaviour and makes the claim honest. (b) follows CIB-119's ranking |
| F3 | Whether any non-semantic (syntax-only) tier may ever ship | (a) No, as decided on 2026-12-03. (b) Allow it as a separately labelled, opt-in feature with its own UX | **(a)** |
| F4 | Per-engine runtime surface for each new language | Each new dependency, WebAssembly use, `new Worker` site, CSP token or host is its own founder decision (ADR-0010 precedent) | One packet per engine, raised only after CIB-119 ranks it GO |
| F5 | Storage per language | (a) Keep the shared LRU store and the existing retention (DATA-RETENTION.md). (b) Per-language quotas | **(a)**. No change, so no decision is needed unless (b) is proposed |

Public compatibility: the extension is unreleased (`READY_FOR_RELEASE` false). The `language` wire strings and stored `analyzer` ids are internal formats. This ADR keeps them unchanged. Renaming them later would orphan stored snapshots, which then age out through LRU (`snapshot.ts:13-16`). That is not a public-compatibility promise, but it should be recorded if it is ever done.

## 10. NOT_VERIFIED and limits of this ADR

- Nothing here is built or executed. The registry, M1 to M5 and the contract tests do not exist.
- Gap G8 is based on a BUILT bundle of unrecorded source revision (`.output/chrome-mv3/background.js` in a local CIB-106 worktree). The language literal appears there in backticks, so the quote-sensitive `typescriptResidue` regex does not match it. Whether this holds for every future bundler version is NOT_VERIFIED.
- Generated and vendored file handling (G9): UNKNOWN impact on accuracy and on index size.
- The per-language memory and start-up cost of the TypeScript library decode for non-TypeScript jobs (G5) is NOT_RUN and owned by CIB-121.
- Independent review of this ADR: NOT_RUN. The Jira link from CIB-120 to this PR: NOT_RUN (Jira was read only).

---

## Appendix A. Audit of mvp-1.0 (at `8a0f0155`): what is language-neutral and what is language-specific

### A.1 Language-neutral today (N)

| Id | Component | Evidence (SRC) | Note |
|---|---|---|---|
| N1 | CBXS definition shard | `defShard.ts:1-8` (layout), `:19-20` (ABSTAIN and EXTERNAL flags), `:51-56` (path rules) | Positions in UTF-16 and lines 1-based. No language field. Any engine can emit it |
| N2 | CBXR references and `refCoverage` | `analyzer/protocol.ts:63-72`, `analyzer/refCoverage.ts` | Produced by Python (`indexer/py/driver.ts:168`) and TypeScript (ADR-0012 section 12) through the same shape |
| N3 | CBXH hover | `hoverShard.ts:1-14` | Language-free. Not routed yet |
| N4 | `SnapshotKey` and `keyString` | `snapshot.ts:19-28`, `:109-121` | Languages are separated only by `analyzer.{id,version}`. `configFingerprint` is opaque |
| N5 | Shard store and keys | `store/shardStore.ts:20`, `:342-350`, `:392-400` | Keyed by `keyString`. No language field |
| N6 | Exact-snapshot lookup | `sw/shardQuery.ts:152-170` | Matches `analyzer.id` and `version` plus the schema. Language enters only through `analyzerFor` |
| N7 | Wire protocol | `analyzer/protocol.ts:50-58`, `:186-197` | `language` is an opaque string of at most 32 bytes. The parser does not enumerate languages |
| N8 | Host selection | `analyzer/hostSelect.ts:15-18` | Per browser, not per language |
| N9 | Options page listing | `options/view.ts:206` | Shows `analyzer.id` and `version` generically |
| N10 | Page status parsing | ADR-0008 section 12.4 (`sw/indexJobs.ts:44`, `lazy/indexClient.ts:130`) | Accepts any reason token |

### A.2 Language-specific today (S): the seams a second language uses

| Id | Seam | Evidence (SRC) | What is hard-coded |
|---|---|---|---|
| S1 | Path to language | `analyzer/analysisKey.ts:10`, `:30-44` | A closed union of three ids. Three regexes. TypeScript beats JavaScript beats Python in that order |
| S2 | Routing guard, four copies | `swHandler.ts:102-103`, `sw/shardQuery.ts:185-186`, `sw/indexJobs.ts:128-129`, `sw/usagesQuery.ts:46-47` | `language === "python" && pythonEnabled !== true` |
| S3 | Python-or-TypeScript ternaries | Analyzer choice: `analysisKey.ts:92`, `sw/shardQuery.ts:81-83`. Options tag: `analysisKey.ts:76`. Progress file count: `sw/indexJobs.ts:76` | Python or else TypeScript. Any third id would silently become TypeScript |
| S4 | Config fingerprint inputs | `analysisKey.ts:47`, `:71-84`; duplicate regex at `snapshot/allowlist.ts:8` | TypeScript configs hashed, Python hashes the tag only. Two copies of the same regex |
| S5 | Snapshot allowlist | `snapshot/allowlist.ts:6` | The union of source suffixes, kept in step with S1 by hand |
| S6 | Python file pattern, four copies | `analyzer/analysisKey.ts:33` (`PY_FAMILY`), `sw/indexJobs.ts:46-51`, `indexer/py/vfs.ts:7`, `indexer/py/driver.ts:48` | `/\.pyi?$/` |
| S7 | Offscreen dispatch | `indexer/ts/offscreenHandler.ts:106-125` | `python` goes to the Python engine. Everything else goes to the TypeScript path, which needs the libraries first |
| S8 | TypeScript language guard | `indexer/ts/analyzerHost.ts:70`, `:119`, `:132` | Python, if it reaches the TypeScript path, is refused here |
| S9 | Python build switch | `analyzer/swWiring.ts:15-24`, `entrypoints/background.ts:58`, `:80`, `scripts/pyFlag.ts:10-15` | One boolean per language, build-derived |
| S10 | Python engine identity | `analyzer/pyEngineIdentity.ts:14-16`, `apps/extension/py-engine.lock.json` | Per-engine constants, test-pinned to the lock |
| S11 | Offscreen engine construction | `entrypoints/offscreen/main.ts:20-23` (TypeScript libraries decoded eagerly), `:32-36` (the one `new Worker("/pyWorker.js")`) | Per-engine wiring in the entry point |
| S12 | Progress UI | `lazy/indexProgressView.ts:101` | `"Indexing Python files"` string |
| S13 | Gates (protected) | `gates/boundaries.ts:169-173` (`typescriptResidue`), `gates/manifest-lint.ts:1`, `:220`, `:233`, `gates/py-engine-state.ts:1` | TypeScript compiler residue rules and the Python engine file list |
| S14 | Gate B corpus and scorer | `tools/scorer/corpus_fetch.py:33-36`, `corpus_eligibility.py:20`, `corpus_labels_artifact.py:21`, `power_analysis.py:406`, `corpus_stats.py:440-477`; seeds per language in `GATE-B-SAMPLING-PROTOCOL-V3.md` section 5.1 | Names are `"TypeScript"` and `"Python"`. The Holm family size depends on the number of languages passed |
| S15 | Tier A partial serving | `store/shardStore.ts:50`, `sw/shardQuery.ts:196-199`, ADR-0016 | The mechanism is generic (`analyzer/protocol.ts:327-330`). No file under `indexer/py/` sets the tag (grep) |

### A.3 Gaps (ranked by consequence)

| Id | Gap | Evidence | Status | Addressed by |
|---|---|---|---|---|
| G1 | JavaScript is routed to the TypeScript engine but has no Gate B evidence: the TypeScript corpus keeps no `.js`, `.jsx`, `.mjs` or `.cjs` source file | `analysisKey.ts:31`, `:41`; `tools/scorer/corpus_fetch.py:35` | SRC | F2 |
| G2 | The Gate B Holm family grows with every language passed to `evaluate`. Adding a language to the frozen call changes the TypeScript and Python verdicts | `tools/scorer/corpus_stats.py:463-477`; v3 protocol section 3 | SRC | Rule in 3.6, F1, test 6 |
| G3 | Unsupported language is not stated honestly on the definition or index paths. Every non-stale refusal becomes `unavailable` ("Indexing isn't available right now."). Only Find Usages says "Usages aren't available for this language." | `lazy/transport.ts:44`, `lazy/indexClient.ts:96`, `lazy/indexProgressView.ts:58`, `lazy/usagesView.ts:106` | SRC | M3 |
| G4 | A third language id would fall through to TypeScript in every ternary (S3) and in the offscreen dispatch (S7), instead of being refused | S3, S7 | SRC (by reading; not reachable today because S1 is closed) | M2, M4 |
| G5 | The offscreen document decodes the TypeScript library blob once per document, at start-up, whatever language caused the document to be created. Every request, Python included, waits on that decode, because the port is gated on `ready`. "Only the selected analyzer is instantiated" therefore does not hold for TypeScript libraries | `entrypoints/offscreen/main.ts:20-23` (decode), `:40` (`gatePort(..., ready)`) | SRC; cost NOT_RUN | CIB-121 |
| G6 | An unregistered `language` string that reached the offscreen handler would take the TypeScript path and wait for the libraries before `analyze()` refuses it | `indexer/ts/offscreenHandler.ts:106-111`, `analyzerHost.ts:119` | SRC; unreachable from the service worker today | M4 |
| G7 | The TypeScript bundled library set changes the key only through a manually bumped `TS_OPTIONS_TAG`, with no test tying it to `libSet.ts` or the library blob hash (unlike Python's lock test) | `analysisKey.ts:15-16`, `pyEngineIdentity.ts:10-12` | SRC | M1 test (follow-up) |
| G8 | The service-worker residue lint matches `"typescript"` and `'typescript'` only. The shipped language id survives because the bundler emits it in backticks. A registry spelled differently by a future bundler could trip a protected gate, or a real residue could slip through | `gates/boundaries.ts:171`; BUILT bundle shows `` `typescript` `` | BUILT (unrecorded revision) | Hosted `check-built` on M1 and M2 |
| G9 | Generated and vendored files are routed and indexed like hand-written source. There is no linguist or `.gitattributes` handling in the extension, although the corpus reads `.gitattributes` | `snapshot/allowlist.ts:1-11`; `tools/scorer/corpus_fetch.py:37` | UNKNOWN impact | CIB-119 or CIB-124 |
| G10 | Duplicated knowledge: two config regexes (S4), four Python file patterns (S6), and the allowlist kept in step with S1 by hand (S5) | S4 to S6 | SRC | M2 |
| G11 | Concurrent requests for a `.ts` page and a `.js` page of the same snapshot produce the same key, but the analyzer client compares the `language` string. The second request therefore gets `unavailable` (`conflicting-request`), a refusal the user can see, instead of sharing the first job | `analyzer/client.ts:243-247` | SRC; not reproduced in a browser | M2 (compare the analyzer identity, not the language id) |
| G12 | The Python key ignores `pyproject.toml` (the engine reads no config), while the corpus keeps it. If a future Python engine reads it, the key must include it | `analysisKey.ts:68-69`, `:77`; `corpus_fetch.py:37` | SRC | Fingerprint rule 3.4 |

### A.4 Not established

- Whether `.jsx` files on real repositories index with the same precision as `.tsx` files: NOT_VERIFIED (no corpus, G1).
- The real-browser behaviour of the Python path: NOT_VERIFIED (ADR-0010 amendment, items 1 to 8).
- Every Firefox and Safari row: see ADR-0008 sections 12 and 13.

## Corrections

2026-12-08 (CIB-153, review follow-ups; this ADR is still PROPOSED, so the text above was corrected in place and the changes are listed here):

- The header said the repository has no ADR index file. That was wrong: `apps/website/site-content/docs/adr/index.md` exists. This ADR is now listed there as PROPOSED.
- The collision rule contradicted itself (the ADR that merged first keeps `0018`, then this ADR is renumbered unconditionally). The renumbering now applies only if this ADR is the later one, and the wording is reconciled with the index page ("never renumbered") and `DOC-CONVENTIONS.md` ("stable").
- Section 3.2 said the resolved path is what the language guard reads. At `sw/usagesQuery.ts:46` the guard reads `path` from the request. The other three sites read the displayed identity path.
