# Language support policy (CIB-119; status: Proposed; docs only)

Status: **Proposed.** An independent review precedes Accepted (NOT_RUN). Nothing in this document is implemented, built or run in a browser. It adds no permission, host, CSP token, dependency, storage, budget or spend. Every such item is listed in section 9 as a founder decision with a recommendation. None is assumed.

Base: `origin/mvp-1.1` at `08f7bf89`, the merge of PR #332, which carries ADR-0018 as PROPOSED. Companion documents:
- `analyzer-survey-2026-12.md`: the survey, the ranking and the evidence.
- `docs/engineering/evidence/CIB-119/README.md`: the evidence note.

Authority and inputs:
- Jira CIB-119, with CIB-118 (parent), CIB-120, CIB-121, CIB-125 and CIB-142 for context. All were read 2026-12-08, read-only.
- ADR-0018, the language registry and provider contract. This policy adds no new contract. It uses ADR-0018 as the acceptance checklist. It proposes two amendments to ADR-0018, A-1 (section 1) and A-2 (section 8), and leaves the merged ADR unedited.
- ADR-0002, ADR-0005, ADR-0008, ADR-0010 (including the amendment of 2026-12-06), ADR-0016.
- `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md`, which is a DRAFT and not frozen.
- `docs/DEPENDENCY-LICENSES.md` and `docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md`.
- Founder decisions recorded in the coordinator's `CAMPAIGN_STATE.json`, read and not edited:
  - 2026-12-03, navigation: "unresolved import = abstain with explicit indication; no lexical guessing";
  - 2026-12-03, permissions: narrow, no analyzer-worker network;
  - 2026-12-03, budgets;
  - 2026-12-06, Python routing only in designated development and E2E builds;
  - 2026-12-08 and 2026-12-08b: Gate B, dev-ahead, `READY_FOR_RELEASE` false.

## 1. What "supported" means

A support statement is never made about a language as a whole. It is made about one claim. ADR-0018 section 3.6 defines a claim as the tuple:

> (extension `LanguageId`, feature, `analyzer.id@version`, corpus version, protocol version, verdict)

This policy uses that tuple **plus the browser host class** (for example "offscreen Worker on Chromium"), because ADR-0008 makes host selection per browser and a verdict measured on one host does not transfer to another. Adding the host class is **proposed amendment A-1 to ADR-0018 section 3.6**. It is not an edit of the merged ADR, and it should be recorded in ADR-0018 when that ADR is reviewed for ACCEPTED. Until then, a claim record carries the host class as an extra column. The **claim key** used below is the tuple without the verdict:

> (extension `LanguageId`, feature ∈ {definition, references, hover}, `analyzer.id@version`, browser host class, corpus version, protocol version)

"Python is supported" is not a valid sentence under this policy. "Python definition, `pyright-codebax@<hash>`, offscreen Worker on Chromium, corpus v3, `gateb-sampling/v3`: PASS" is.

A claim key is **SUPPORTED** only when all of the following hold:
- **S1, semantic.** The feature is produced by a semantic engine (section 2). The ADR-0018 tier is `semantic`.
- **S2, accuracy.** That feature has a Gate B **PASS** under a frozen, pre-registered protocol for that language (section 4), at that exact `analyzer.id@version`.
- **S3, abstention honesty.** Unresolvable, dynamic and external cases are reported as abstain, external or partial states, never as a guessed answer (section 3). Coverage and abstention are reported next to precision.
- **S4, runtime.** The trust-boundary, CSP, resource and lifecycle criteria in section 5 are verified in a real browser for that host class.
- **S5, licence.** The licence audit of the engine and everything it bundles (stubs, standard-library summaries, WASM, glue) is complete (section 6).
- **S6, identity.** Engine identity is pinned by hash, and `analyzer.version` changes with any engine, dependency or stub change (ADR-0018 section 3.4).
- **S7, release.** SUPPORTED is a technical-readiness state only. Shipping it to users needs the founder's separate release approval, and `READY_FOR_RELEASE` is false today.

"Supported" is never inferred from popularity, from upstream editor-grade reputation, from fake-engine routing tests, or from development-fixture results.

## 2. Semantic only (testable rule)

A feature is **semantic** when every answer it produces comes from name resolution performed by an analyzer that implements the language's binding and scoping rules over the snapshot's source files. That covers the language's module and import resolution and, where the language needs it for member access, its type system. When the engine cannot complete that resolution, it abstains.

Testable form. For each claim key, the adapter tests (ADR-0018 section 7) must include negative controls showing that:
- two same-named declarations in different scopes or modules are never confused;
- a member access whose receiver type is unknown yields `FLAG_ABSTAIN`, not the textually nearest declaration;
- a name defined outside the snapshot yields `FLAG_EXTERNAL` or abstain, never an in-snapshot declaration with the same spelling;
- text in comments, strings and docstrings is never a reference.

The following are **not semantic** and may not be shipped under this policy:
- text search;
- ctags or tree-sitter tag queries;
- scope-graph or heuristic "best guess" resolution that falls back to name matching.

This is the founder's 2026-12-03 "no lexical guessing" decision and ADR-0018 decision F3. A syntax-only tier is absent from the registry by design. Changing that is F3, a founder decision.

## 3. Abstention honesty

- Use only the existing typed states (ADR-0018 section 3.3): `FLAG_ABSTAIN`, `FLAG_EXTERNAL`, `partial` with typed reasons, `unavailable` with typed reasons, and `unsupported-language`.
- A missing `refCoverage` means "unknown", never "no usages".
- An unrouted language is told "not supported", never a generic outage. Today the definition and index paths fail this (ADR-0018 gap G3, fixed by migration step M3).
- Missing dependencies are never fetched (founder decision 2026-12-08, `external_packages`). Every language that depends on packages outside the snapshot therefore answers those names with external or abstain. Its coverage is reported per claim and is never hidden.
- Abstention and coverage are reported per claim key with precision and recall. A high-precision, low-coverage result is reported as such and is not rounded into "works".

## 4. Gate B per language (evidence before any accuracy claim)

1. **No accuracy claim without Gate B.** Before a PASS, the only permitted accuracy wording is "accuracy NOT_VERIFIED". This applies to TypeScript and Python as well: Gate B is NOT_VERIFIED for both, and the v3 protocol is a DRAFT with labelling and scoring disabled.
2. **One language, one protocol.** A new language never joins the frozen TypeScript and Python Holm family of 6. Adding it would change pre-registered verdicts (ADR-0018 section 3.6, gap G2). It gets its own pre-registered protocol, its own corpus version, and its own frame, draw, stopping rule and statistical method. All of these are frozen before any label or score is read. Its per-test stringency is ADR-0018 decision F1. The recommendation there is (b): no looser than the frozen family's strictest Bonferroni alpha, 0.05/6.
3. **Targets are fixed.** Definition precision ≥ 99%, reference precision ≥ 99%, reference recall ≥ 95%, zero wrong-commit (CIB-125). Floors per language are at least 8 repositories and at least 100 main-sample symbols (ADR-0005). Targets are never lowered to obtain a PASS.
4. **No borrowing.** JavaScript may not cite TypeScript's evidence, and no language may cite another's (ADR-0018 F2).
5. **Truth is independent of the engine under test.** Labels are agent-adjudicated, blind and double-labelled per the v3 protocol. They are disclosed as HUMAN-UNVERIFIED and never inferred from the same analyzer (CIB-125).
6. **Cost is a gating input, not an afterthought.** The v3 draft sizes TypeScript at 4,500 main-sample symbols and about 43,000 candidate sites to label, and Python at 4,000 symbols and about 45,200 sites. That is about 5 times the v1 labelling, and admitting it is a resource decision (v3 sections 4.5 and 9.3). Under F1(b), a new language should be planned at the same order of magnitude. Its own numbers must come from its own dev-frame aggregates, never from invented profiles. The survey's feasibility column is an estimate, not a sizing.
7. **Classifiability.** A language needs enough heldout repositories that its indexer can classify as complete. The TypeScript partial-bucket finding is that no draw rule can meet the 8-repository floor on the current frame (v3 section 6). Dependency-heavy ecosystems are expected to have the same problem, so this check runs on structural data before labelling.

## 5. Runtime, resource, size and privacy constraints (local-first)

- **Local-first; no network analysis.**
  - Analysis runs on the user's machine, in the analyzer zone only: the offscreen document or its identity-bound Worker (ADR-0018 section 3.5). It never runs in the service worker or a page.
  - Engines have no network access. Repository code, build scripts, macros, plugins and package-manager hooks are never executed.
  - Dependencies are never downloaded.
  - No source, index or symbol leaves the machine. A server-side or SaaS analyzer is out of scope; SaaS is deferred.
- **No remote code.** Engines ship inside the extension package, are pinned by hash, and are never downloaded at run time. This rules out language packs and CDN-hosted runtimes (MV3; ADR-0018 A2).
- **CSP.** The shipped `extension_pages` CSP is exactly `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com`, and the manifest lint checks it by exact string (`apps/extension/src/gates/extensionPagesCsp.ts`).
  - It carries no `'wasm-unsafe-eval'`. Chrome documents `'wasm-unsafe-eval'` as the token that allows WebAssembly in extension pages (survey S1).
  - `'unsafe-eval'` is not allowed in MV3 extension pages at all.
  - Consequences:
    - An engine that needs `eval` or `new Function` at run time is NO-GO.
    - An engine that needs WebAssembly is blocked until the founder decides decision N3 (section 9). That decision includes three protected-gate edits.
    - A pure-JS engine without `eval` fits the current CSP.
- **Threads.** An engine that requires `SharedArrayBuffer` and cross-origin isolation is NO-GO for now. The offscreen worker is not cross-origin isolated (ADR-0010 section 6, measured).
- **Budgets.** A language inherits the global bounds and may only narrow them (ADR-0018 section 3.5):
  - protocol `LIMITS` of 20,000 files and 64 MiB per request;
  - one job slot;
  - 512 MiB build peak, 30 MiB idle, reclaim within 30 s, cancel acknowledgement within 250 ms.

  More languages are never a reason to raise a founder-approved budget (CIB-121).
- **Size.** The bootstrap (5 KiB gzip) and the lazy chunk (20,480 B gzip) must not grow because of an engine. Engine code loads only in the analyzer zone, and lazily for the language that is actually requested (CIB-121).
  - The offscreen budget (1,600,000 B gzip, 4,800,000 B raw) was set from the TypeScript build.
  - No gate bounds a non-TypeScript engine's package bytes today. The Python engine is 3,278,197 B and the typeshed stdlib is 3,016,626 B raw (`py-engine.lock.json`); both are hash-gated but not size-gated.
  - A per-engine package budget is new decision N2. Until it is decided, "fits the size budget" cannot be answered for any new engine and is reported UNKNOWN.
- **Privacy and retention.** Indexes stay in the shared LRU store under the existing retention policy (ADR-0018 F5, `docs/engineering/DATA-RETENTION.md`). No per-language store and no new telemetry.

## 6. Licence

- **Acceptable** for code that ships in the extension (engine, WASM, glue, bundled stubs or summaries): permissive licences such as MIT, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, Apache-2.0, and Apache-2.0 WITH LLVM-exception or Swift-exception. The repository itself is Apache-2.0.
- **Not approved for shipped runtime code** without a founder decision: MPL runtime dependencies (ADR-0010 amendment), and GPL, LGPL, AGPL, EPL or other copyleft licences.
- **Rejected:** proprietary, per-seat or "personal, non-transferable" licences, and any runtime whose licence requires CDN loading or paid self-hosting.
- **Bundled data counts.** Standard-library stubs, summaries and type databases are licence-audited per file, as typeshed was (`PY-ENGINE-LICENCE-INVENTORY.md`). Every shipped build carries `THIRD-PARTY-NOTICES.txt`.
- An inventory is not legal clearance. External distribution of any new engine needs a completed audit first (ADR-0010 amendment, D6).

## 7. Maintenance and versioning

- **Exact pins.** Engine source is pinned to an exact upstream tag or commit and built reproducibly, preferably in CI. Engine identity (sha256 and size) is recorded in a committed lock file that a test checks, following the `py-engine.lock.json` precedent. `analyzer.version` carries the engine hash.
- **Upstream health is re-checked at each candidate promotion.** That means: last release, archived state, licence at the pinned tag, open security advisories, and whether a browser-capable artifact still exists upstream. An archived upstream (for example `github/stack-graphs`, archived 2025-09-09), or one whose browser build is an unmaintained demo, is NO-GO unless the project accepts ownership of a fork. Owning a fork is a founder decision (N4).
- **Upgrades are new claim keys.** Bumping the engine changes `analyzer.version`. Stored indexes age out through LRU, and the Gate B claim for the old version does not carry over. Re-validation follows the protocol's own rules for analyzer revisions (v3 R1).
- **Upstream platform shifts are tracked.** For example, `typescript@7.0.2` (2026-07-08) is a native Go build with per-platform binaries and no shipped API. The JS-based line ends at 6.0.x. The extension pins 5.9.3. This is decision N1.

## 8. Lifecycle: unsupported → spike → candidate → experimental → routed → supported

States apply per claim key (section 1). Every transition is recorded in a doc table keyed by claim key: ADR-0018 migration step M5, not yet created.

### 8.1 How a DEFER language reaches GO (breaking the decision cycle)

ADR-0018 section 9 says the F4 packet is raised "only after CIB-119 ranks it GO". N3 (section 9) is raised with the first WASM engine's F4 packet. So if GO itself required F4 or N3, no language could ever reach GO. This policy resolves that with an evidence step that needs neither:

1. **DEFER → SPIKE.** The highest-ranked DEFER language whose route has no NO-GO axis (UNKNOWN is allowed) may run an **out-of-extension spike** without F4 or N3.
   - The spike runs as a local or CI harness: Node, or a standalone local page with its own Worker. It never runs inside the shipped extension.
   - It changes no shipped file, manifest, CSP, `src/gates/**` or `tools/quality-gates/**` file, and no workflow.
   - It adds no dependency to any shipped package.
   - If it needs a committed development dependency or a toolchain pin, the spike ticket raises that item on its own before committing it (decision N7).
   - Other languages may spike in parallel when they meet the same rule. Ranking orders attention; it does not serialise unrelated work.
2. **Spike exit criteria (all measured, each recorded PASS, FAIL or NOT_RUN).** The spike passes only if every item is PASS:
   - the engine runs in a dedicated Worker with no network access (negative test);
   - it executes no repository code and downloads no dependencies;
   - a scan of the built artifact shows no `eval` or `new Function` needed at run time;
   - it needs no `SharedArrayBuffer` or cross-origin isolation;
   - definition and references are produced on pinned fixtures, and every section 2 negative control passes;
   - names outside the snapshot abstain or are marked external;
   - raw and gzip artifact size, cold start and peak memory are measured;
   - the licence of everything the artifact bundles is inventoried.
3. **SPIKE PASS → Jira GO.** The survey row is updated with the measured values. This is the "CIB-119 ranks it GO" that ADR-0018 F4 waits for.
4. **GO → CANDIDATE**, then the founder packets. The F4 packet for that engine is raised, with N3 if the engine is WASM and its N2 size budget. Approval of those packets is an entry criterion for EXPERIMENTAL, not for GO or CANDIDATE.
5. **SPIKE FAIL** returns the language to DEFER with the failing items recorded, or to REJECT if a failure is structural (for example threads are required).

Reading ADR-0018 F4 this way ("ranked GO" means GO after a spike, not before it) is **proposed amendment A-2 to ADR-0018 section 9**. The merged ADR is not edited here.

### 8.2 States

| State | Meaning | Entry criteria (all required) | User-facing wording |
|---|---|---|---|
| UNSUPPORTED | Initial state: no descriptor, not routed | none | "not supported" (`unsupported-language`, honest wording per M3) |
| SPIKE | Out-of-extension feasibility work; nothing shipped | Starts once N7 is decided. Section 8.1 step 1: Jira DEFER; highest-ranked DEFER language, or one meeting the same rule; no NO-GO axis on the chosen route | none (not routed) |
| CANDIDATE | Spike passed; Jira GO; no product code yet | Section 8.1 steps 2 and 3; the survey row updated with measured values | none (still not routed: "not supported") |
| EXPERIMENTAL | Engine and descriptor exist; routed **only** in designated development or E2E builds, by a build-derived switch | ADR-0018 descriptor and adapter with contract tests (section 7 there); F4 packet approved for every new runtime surface (dependency, WASM, `new Worker`, CSP, host); N3 approved if WASM; N2 size budget set; licence inventory done; engine hash lock; network-isolation negative tests; fake-engine routing and key-isolation tests | builds labelled "accuracy NOT_VERIFIED"; never in a default build |
| ROUTED | On in the default build; accuracy not yet established | Real-browser chain verification on the exact head; resource lifecycle measured (CIB-121); security review; honest unsupported and partial UX (M3); founder approval for enabling in the default build | "accuracy NOT_VERIFIED" wherever accuracy is implied |
| SUPPORTED | A per-feature accuracy claim exists | Section 1, S1 to S6; Gate B PASS under the language's frozen protocol; independent review | may cite the claim key exactly, and only that key |

Demotion is automatic when any of the following happens:
- an upgrade without re-validation;
- a FAIL on a re-run;
- a licence or security finding;
- an upstream archive without an owned fork.

The state falls back to the highest state whose criteria still hold. A language can be SUPPORTED for definitions and still EXPERIMENTAL for references.

**Current states (2026-12-08, by reading; nothing re-verified here):**

| Language | Analyzer | State | Note |
|---|---|---|---|
| TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`) | `codebax-ts@5.9.3` | ROUTED | Gate B NOT_VERIFIED; v3 draft unfrozen |
| JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`) | `codebax-ts@5.9.3` (`allowJs: true`, `checkJs: false`) | ROUTED | No corpus at all (ADR-0018 G1); F2 |
| Python (`.py`, `.pyi`) | `pyright-codebax` (Pyright 1.1.415 browser build, hash-pinned) | EXPERIMENTAL | Development and E2E builds only (ADR-0010 amendment); real-browser items 1 to 8 NOT_VERIFIED; Gate B NOT_RUN |
| Every other language | none | UNSUPPORTED | No new language has a Jira GO yet. Go is eligible for SPIKE once N7 is decided (section 8.1; recommended (a), Level 1 routine); see the survey ranking |

## 9. Decisions

The ADR-0018 founder decisions stand as written there: F1 Gate B stringency, F2 JavaScript claim scope, F3 no syntax tier, F4 per-engine runtime surface, F5 storage. This policy depends on F1, F2 and F3 being decided before any new language leaves CANDIDATE. It adds the following new Level 2 items. None is assumed, and each has a recommendation.

| Id | Decision | Options | Recommendation |
|---|---|---|---|
| N1 | Long-term TypeScript engine line. The JS-based compiler line ends at 6.0.x (`typescript@6.0.3`, 2026-04-16). `typescript@7.0.2` is native with no API ("does not ship with an API"; 7.1 expected to add "a new (and different) API"). | (a) Keep 5.9.3 for MVP 1.x and track the 7.1 API. (b) Move to 6.0.x, a major bump of an approved dependency, after evaluation. (c) Evaluate a future TS 7 browser or WASM build if one appears | **(a) now, with a tracking ticket for (b)**. Do not move to 7 without a browser-capable artifact |
| N2 | Per-engine package size budget. No gate bounds non-TypeScript engine bytes; the Python engine plus stubs is about 6.3 MB raw | (a) A per-engine raw and gzip budget, set from the first measured build plus headroom and recorded per engine (like the offscreen budget). (b) One total package budget. (c) No budget | **(a)**. Each budget is part of that engine's F4 packet |
| N3 | WebAssembly in extension pages. This needs three protected-gate edits under `apps/extension/src/gates/`: (1) the CSP string in `extensionPagesCsp.ts`, which `manifest-lint.ts` checks by exact equality, to add `'wasm-unsafe-eval'`; (2) the `WebAssembly` identifier ban in `lintOffscreen` (`manifest-lint.ts:464-473`); (3) the `.wasm` rejection in `uncoveredScriptFiles` (`manifest-lint.ts:523`, `:548-550`) | (a) Never. (b) Add the token. CSP cannot scope it: `extension_pages` is one policy for every extension page (offscreen, options and any other). The limit to analyzer-zone engines would therefore be enforced by edits (2) and (3): `WebAssembly` and `.wasm` allowed only for hash-locked engine files in offscreen or Worker chunks, plus a scan of every emitted chunk for `eval` and `new Function`. (c) Per engine, which CSP cannot express, so it reduces to (b) plus per-engine gate entries | **(b), raised together with the first WASM engine's F4 packet, which follows that engine's spike PASS (section 8.1)**. A spike does not need N3. Until N3 is approved, no WASM engine enters EXPERIMENTAL |
| N4 | Owning a fork or a self-maintained browser build when upstream has none, or only an unmaintained or archived one (for example the rust-analyzer WASM demo) | (a) Never. (b) Allowed, with a named owner, a pinned base and a security-update cadence | **(a) for MVP 1.x**. Routes that need a self-maintained build (Rust) therefore wait past MVP 1.x |
| N5 | Resource admission for a new language's Gate B corpus and labelling (on the order of 40k candidate sites per language) | (a) No new-language corpus until the TypeScript and Python v3 protocol is frozen and run. (b) Allow it in parallel | **(a)**. The v3 machinery and lessons are the prerequisite |
| N6 | A prebuilt-index delivery mode for languages with no browser-runnable engine (JVM, .NET, native): importing SCIP produced elsewhere (CIB-48, CIB-73) | Each option involves remote producers, hosts or a native companion | **Deferred**. Not an MVP 1.x item. It changes the trust and privacy model and needs its own packet |
| N7 | Authorization of an out-of-extension spike (section 8.1). It has no shipped change, but it may need a local toolchain, such as the Go toolchain, and possibly a committed development dependency or a CI toolchain pin | (a) Level 1 routine while nothing is committed beyond docs and harness code. Any committed dependency or toolchain pin, and any workflow edit, is raised as its own request. (b) Every spike needs founder approval | **(a)**. A spike changes no product guarantee, trust boundary or shipped surface |

**Level 0 and 1 (routine, decided here once Accepted):**
- the claim-key definition;
- the state machine, including the spike transition of section 8.1 (its reading of ADR-0018 F4 is proposed amendment A-2);
- the testable semantic rule;
- the licence screen used for survey verdicts;
- re-checking upstream health at promotion.

## 10. NOT_VERIFIED and limits

- Nothing is executed. No experiment from CIB-119's "pinned sources and experiments" acceptance criterion was run. All are DEFERRED to per-language spike tickets.
- Independent review: NOT_RUN. Jira traceability (a comment or link on CIB-119): NOT_RUN, because Jira was read only.
- The Chrome CSP statements are from Chrome's documentation (cited in the survey), not from a browser run.
