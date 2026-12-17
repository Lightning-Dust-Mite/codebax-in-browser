# ADR-0008: Browser capability and interaction adapters, and the index-provider seam (status: PROPOSED, CIB-66; an independent review precedes ACCEPTED; Level 1 routine architecture, no product guarantee changes; Firefox desktop and Playwright WebKit desktop probe results exist since 2026-12-08 (sections 13, 15, 16) but nothing is measured on Safari, a phone or Firefox Android [amended 2026-12-10, section 16]; re-based to `origin/mvp-1.0` on 2026-12-08, see section 12)

> **Re-base notice (2026-12-08, CIB-66).** Sections 1 to 11 below are the original text at `origin/main` `d42bfd2` and are kept for history, with four in-place amendments marked `[amended 2026-12-08]` (section 8, "Required amendments"). **Section 12 supersedes them where they differ:** it refreshes the section 3 evidence table against `origin/mvp-1.0` `1db9c09c`, applies the scope cut (the six-interface layer is reduced to a target profile plus analyzer-host selection), records the Firefox host choice, and records the live Jira acceptance criteria. Status stays PROPOSED.
>
> **Follow-up 2026-12-08 (CIB-66, after the first independent review said ACCEPT-READY: no).** Section 12 was not strictly append-only: this follow-up also edited the header notice, the section 5 and section 8 line citations (each refreshed to `1db9c09c` and marked `[refreshed 2026-12-08]`), amendment 1 (literal marker added), the trailing "Status and review" and "Reference" sections, and a few slips inside section 12 (listed in 12.11). Section 3 and the rest of sections 1 to 11 keep their `d42bfd2` references; section 12.2 supersedes the section 3 rows. Section 4 carries no line citations. The CIB-106 DEFER is recorded on Jira CIB-106 comment 32060. Status stays PROPOSED; acceptance is a separate independent decision.

Base: `origin/main` `d42bfd2`. All `file:line` references below were re-read at that commit, paths under `apps/extension/` unless stated. Evidence classes: DOC (documentation read by the CIB-61/62/64/65 authors, not independently re-verified here), SRC (read from this repository), NOT_RUN (nothing executed). **No Firefox, Safari, simulator, emulator or device run has happened** (see "NOT_VERIFIED").

Authority: founder mobile amendment of 2026-12-03 (epic CIB-59), `FOUNDER-DECISIONS-2026-12-03.md` rows 2, 4, 9, 10 (routine architecture delegated to engineering; permissions narrow; budgets unchanged), ADR-0001/0002/0006/0007. Inputs: `docs/discovery/mobile/{safari,firefox-android,oss-reuse,measurement-plan}.md` and `mobile/data/*`.

## 1. Context

The product is a public OSS monorepo (ADR-0001) that today builds only for Chromium. The topology (ADR-0002) is: dormant content-script bootstrap, stateless MV3 service worker, analyzer in a Chrome `offscreen` document, immutable snapshot-keyed shards in IndexedDB (ADR-0007). The founder amendment asks that the same product be able to reach Safari (iOS/iPadOS/macOS) and Firefox for Android without a second product and without a rewrite of working components.

What the evidence says about the platforms (all DOC or NOT_RUN):

- **Firefox**: no `offscreen` API and Mozilla closed the request WONTFIX (Bugzilla 1807830, cited via an independent review in `firefox-android.md` D10); MV3 uses event pages, `background.service_worker` is unsupported (D4); Navigation API from Firefox 147 (D9); Android kills idle processes (D3); permissions are auto-granted on Android (D2). Whether a Worker for the Python engine can live in an event page is UNTESTED and called the central feasibility question.
- **Safari**: `offscreen` is UNKNOWN (WebKit bug 321513 implements it behind the `WK_WEB_EXTENSIONS_OFFSCREEN` flag, shipping status unknown); Worker, WASM CSP, IndexedDB/OPFS in extension context UNKNOWN; `runtime.getContexts` NOT_FEASIBLE (webkit.org/b/294456); host access always needs a user action; no Xcode on the build machine (`safari.md` findings 1-5).
- **Touch**: no hover; the intent trigger and hit test assume pointer/keyboard modifiers (SRC below). No studied OSS project has a touch navigation model (`oss-reuse.md` T17: NO PRECEDENT).
- **Resources**: every performance number in the repo is from one Intel Mac, mostly headless Chromium 143; none transfers to a phone (`measurement-plan.md` section 1). B1..B10 are candidate mobile budgets, unmeasured.

## 2. Decision drivers

1. Keep one public monorepo and one semantic engine per language. No per-platform copies of analyzers or of the query contract.
2. Reuse what already works: the semantic query contract (ADR-0004 conventions, `src/lazy/lookup.ts`), snapshot identity (`src/snapshot.ts`), language adapters (`src/indexer/ts`, `src/indexer/py/port.ts`), index formats (CBXS `src/defShard.ts`, shard store `src/store/`).
3. Introduce an adapter ONLY where a platform difference is evidenced (a row in section 3 backed by DOC or SRC). An adapter without a recorded difference is rejected.
4. Initial content runtime stays tiny: no React per page, no analyzer per mobile tab; the 5 KB bootstrap gate and the candidate B2 (initial content JS <= 30 KiB gz) stay. **Caveat (SRC):** the lazy chunk is not lazy in bytes today: `entrypoints/content.ts:19` inlines it into the bootstrap, `entrypoints/lazy.ts:1-5` documents that the chunk file is never loaded at runtime, and `src/gates/size-gate.ts:50-58` measures it as a separate artifact. A content script can load another extension file only through `web_accessible_resources`, which the manifest lint forbids (`src/gates/manifest-lint.ts:12-22`). Any byte-budget claim that depends on the touch source or other late code being lazy therefore needs a true lazy-delivery mechanism first; adding `web_accessible_resources` needs founder authorization (permissions rule), so it is listed as an open decision. Until then every capability-dependent code path counts against the initial bytes.
5. Never assume Chromium APIs on Safari/Firefox: capability detection first, browser-specific implementation only where detection cannot express the difference.
6. Do not rewrite a working component without a concrete limitation recorded in section 3.
7. Fail closed: an unavailable capability yields an explicit typed refusal or `unavailable`, never a silent fallback to a weaker or remote path.
8. Local-first and no-telemetry (founder decision 2) are not weakened; the free local path remains complete on its own.
9. Every result is bound to the immutable repository snapshot (host, repo id, commit SHA, config fingerprint, analyzer id/version, schema version).

## 3. Current Chromium-specific decisions (the evidence table)

Reversibility: EASY (config or small isolated change), MEDIUM (touches a boundary or gate, needs tests), HARD (changes topology; needs measurement and an ADR amendment). "Adapter?" says whether an adapter is justified; a row marked NONE is portable as it stands.

| # | Chromium-specific decision | file:line (d42bfd2) | Evidence of difference | Reversibility | Adapter needed (evidence-backed) |
|---|---|---|---|---|---|
| C1 | Analyzer host is a Chrome `offscreen` document; manifest requires exactly `permissions: ["offscreen"]` | `wxt.config.ts:13`; `src/gates/manifest-lint.ts:28,73-76`; `entrypoints/offscreen/index.html`; `entrypoints/offscreen/main.ts:6` | Firefox: no API, WONTFIX (DOC, `firefox-android.md` D10); Safari: UNKNOWN (WebKit 321513; `safari.md` finding 2) | HARD | **AnalyzerHost** (section 5.2): `offscreen` on Chromium, event-page host on Firefox, Safari host UNKNOWN until probed (candidates: offscreen if shipped, hidden extension page, Worker in background page: all unevaluated) |
| C2 | Lint forbids `WebAssembly`, `Worker`, `SharedWorker` constructs in the offscreen bundle and `eval`/`Function` (`:176`) | `src/gates/manifest-lint.ts:160-170` (list incl. `WebAssembly` at 166; Worker at 169-170) | Not platform-specific, but any analyzer host (any browser) that runs a Worker or wasm engine needs these gates re-scoped to "the analyzer zone", and the Safari wasm CSP is UNKNOWN (WebKit 290153) | MEDIUM | None for the lint itself; the gate must be target-aware and zone-aware (task N1/N3) |
| C3 | Manifest lint and build check are Chrome-only: `manifest_version === 3`; permission and host lists compared exactly; top-level key allowlist lacks `browser_specific_settings`; `background.service_worker` is the only key read, so a Firefox `background.scripts` bundle is silently skipped (fails open) | `src/gates/manifest-lint.ts:12-22` (allowlist), `:28-29` (lists), `:72-80`, `:126-136` (service_worker only); `scripts/check-built.ts:1,9` (hard-coded `.output/chrome-mv3`), `:16-24` (offscreen.html mandatory) | Firefox: `scripts` key, `gecko.id` required (DOC D4, D6); WXT defaults Firefox to MV2 (D11); Safari drops keys (oss-reuse Gitako) | EASY | None at runtime. **Target-aware gate** (build tooling): a `TargetProfile` table consumed by lint and check-built, with negative controls. A weaker gate for any target is forbidden |
| C4 | Background is an MV3 service worker via `defineBackground`, stateless, listener registered synchronously, answers with `return true` | `entrypoints/background.ts:7-18` (listener `:8`) | Firefox event page: same WXT entry compiles to `scripts` (DOC D4/D11, how WXT emits it NOT_RUN); Safari nonpersistent background wake latency UNKNOWN; Android kills idle processes (D3) | EASY (design already tolerates cold start) | NONE for lifecycle (the stateless design is the portable choice). Cold-wake cost is a measurement (CIB-72), not an adapter |
| C5 | Browser API surface: `browser.runtime.onMessage`, `browser.runtime.id`, `sender.{id,frameId,tab,url}` validation | `entrypoints/background.ts:8,10`; `src/messages.ts:41-45` | WXT `browser` namespace is portable; sender fields present on Firefox per DOC but NOT_VERIFIED; Safari NOT_VERIFIED | EASY | **Transport** (section 5.4) as a thin typed wrapper so the sender checks are one tested function with per-browser notes; no new behavior |
| C6 | Shard transport from the service worker/offscreen to the content script is unimplemented; ADR-0007 section 5 assumes JSON-serialised `runtime` messages (base64 or number array, or a port) | `src/store/shardStore.ts` (store only); `src/lazy/lookup.ts:18-21` (`LookupClient`); `src/lazy/boot.ts:19` (`unavailableClient` placeholder); `docs/discovery/adr/0007-shard-store.md` section 5 | Message serialisation differs by browser (Chromium JSON; Firefox structured clone per DOC, not verified here); Safari NOT_VERIFIED | MEDIUM (nothing wired yet, so no rewrite cost) | **Transport** (5.4), chosen by measurement (ADR-0002 V3), not by assumption |
| C7 | Store owner and placement: IndexedDB in the extension origin, owned by SW or offscreen; no OPFS; `navigator.storage.persist()` unused; eviction unknown | `src/store/shardStore.ts:134-137` (`indexedDB` default factory; injectable via `options.factory`), `src/store/idb.ts`; ADR-0007 sections 3-4 and open question 3-4 | Safari: IndexedDB/OPFS in extension context UNKNOWN; 7-day cap scope for extension storage not addressed (`safari.md` matrix); Firefox Android: process kills (D3); none measured | MEDIUM (store is already a seam via `factory`) | **SnapshotStore** (5.3) as an interface over the EXISTING store (no rewrite); a second backend (OPFS) only if IndexedDB is shown to fail on a target |
| C8 | Soft-navigation detection uses only `window.navigation` and stays dormant without it | `entrypoints/content.ts:22-27`; `src/routeWatch.ts:22-33` (dormancy `:30,32`) | Navigation API: Firefox 147, Chrome 102, Safari 26.2 (DOC D9). Older Firefox: permanently dormant (silent feature loss) | EASY | NONE now (set `strict_min_version >= 147`; Safari >= 26.2). A fallback (Turbo events, oss-reuse T5) is deferred: needs a spike, not adopted here |
| C9 | Interaction is pointer/keyboard: modifier keys (`Control`, `Meta`, `Alt`) and `pointerover` over code lines are the intent signal | `src/intent.ts:26,43-48,62-63`; `entrypoints/content.ts:16-20` | Touch has no hover or modifier key; no precedent exists (oss-reuse T17) | MEDIUM | **InteractionSource** (5.5): pointer/keyboard source (existing behavior) plus a touch source (tap) selected by capability detection (`matchMedia('(pointer: coarse)')`, `navigator.maxTouchPoints`; oss-reuse T12), UA sniffing only as last resort |
| C10 | Hit testing uses `document.caretPositionFromPoint` | `src/lazy/boot.ts:8-13` (call at `:10`); `src/lazy/domHit.ts:22` (`CaretResolver` seam already exists) | DOC: browser-compat-data 8.1.11 lists `caretPositionFromPoint` at Chrome 128, Firefox and Firefox for Android 20, Safari and Safari iOS 26.2 (documentation evidence only; runtime and layout behavior NOT_VERIFIED, `firefox-android.md` A12) | EASY (seam exists) | NONE new: `CaretResolver` already is the adapter. Add a capability probe and an `unsupported-dom`-style typed refusal if absent; no `caretRangeFromPoint` fallback until evidence shows it is needed |
| C11 | Network: snapshot fetch from an extension context to `codeload.github.com` (allow-listed host, `credentials: "omit"`); GitHub API from the same context | `src/fetcher.ts:13,91-93`; `src/githubApi.ts:28,40-42`; `wxt.config.ts:14` | Firefox desktop MV3: users may revoke host permissions; no `permissions.contains` check (A14, DOC D5); Safari never grants host access without a user action (finding 4) | MEDIUM | **HostCapabilities** (5.1) reports `hostAccess: granted\|needs-user-action\|denied`; the fetch path refuses with a typed reason instead of a silent no-op. No new permission (founder decision 2) |
| C12 | Build/runtime flag: modulepreload polyfill disabled because the offscreen document must have no network API | `wxt.config.ts:4-7` | Firefox supports `modulepreload` from 115 per DOC (A8, not verified) | EASY | NONE |
| C13 | Evidence base: all memory, cold-click and reclaim numbers are Chromium-only | `docs/discovery/RESULTS.md`, `benchmarks/mvp1/*`; `mobile/measurement-plan.md` section 1 | Not transferable to Gecko/WebKit/phone | n/a | NONE (measurement, CIB-72) |

Rows C1, C5, C6, C7, C9, C11 justify runtime adapters (C3 justifies a build-time gate change, not an interface). C4, C8, C10, C12 are explicitly NOT adapters: the existing design is already portable or a seam exists. Because the Python engine decision (ADR-0003) and its host are still open, C1 and C2 cannot be finalised for Python (see section 9).

## 4. Decision

1. Introduce a small set of **narrow, typed seams** as six interfaces (section 5): HostCapabilities, AnalyzerHost, SnapshotStore, Transport and InteractionSource each justified by the evidence rows (C1, C5-C6, C7, C9, C11), and IndexProvider by the founder requirement (section 6). Each seam has exactly one default implementation that wraps the code that exists today (Chromium), and a second implementation is written only when a spike on that browser shows the default cannot work.
2. **Select by capability detection at startup** (`HostCapabilities`); use build-target-specific code (WXT per-entrypoint `include`/`exclude`, DOC D11) only where a capability cannot be probed at runtime (for example the manifest and the analyzer host entrypoint, which are fixed at build time).
3. **No duplicate semantic engines**: the TypeScript indexer and the Python engine port are used as they are; adapters change where and how they run, not what they compute. Shard bytes (CBXS) and snapshot keys are identical across platforms.
4. **Make the gates target-aware before any non-Chromium artifact exists** (task N1). A build for any target must not pass a weaker gate than Chromium (the permission list, residue checks, network lint).
5. **Index-provider seam** (section 6): one `IndexProvider` interface; provider A (mobile-local bounded on-demand) and B (prebuilt import) are in scope for design; C is future OSS; D is PARKED and unauthorized (constraints only).
6. Where the platform answer is UNKNOWN (Safari `offscreen`, Worker, WASM, IndexedDB), the ADR does not choose; it names the probe and the fail-closed default (the analyzer host reports `unavailable`, no index is built, the UI abstains).

### Diagram: seams and default implementations (Level 2 visual; text is canonical; Proposed, nothing here is measured)

```mermaid
flowchart TB
  CORE["browser-neutral core<br/>TypeScript indexer, Python engine port, CBXS shards"]
  CORE --> HC["HostCapabilities<br/>capability detection at startup"]
  CORE --> AH["AnalyzerHost"]
  CORE --> SS["SnapshotStore"]
  CORE --> TR["Transport"]
  CORE --> IS["InteractionSource"]
  CORE --> IP["IndexProvider"]
  AH --> CHR["default: Chromium offscreen document"]
  IP --> PA["local-ondemand (A)"]
  IP --> PB["prebuilt-import (B)"]
  IP --> PC["personal-remote (disabled-by-policy until configured)"]
```

Text description. The core computes the same thing everywhere; six narrow seams decide where and how it runs. Each seam has one default implementation that wraps today's Chromium code, and a second implementation is added only after a spike shows the default cannot work. The index-provider seam admits local on-demand (A), prebuilt import (B) and a personal remote provider; managed cloud (D) is parked and cannot be named by the type. Where a platform answer is unknown the analyzer host reports `unavailable` and the UI abstains.

## 5. Adapter interfaces (specification; TypeScript signatures only, no code is added by this ADR)

Shared result vocabulary (used by every seam that answers a semantic question):

```ts
/**
 * Typed, VERDICT-ONLY outcome of a semantic query, as seen by the content script. Nothing returns a bare null or a guess.
 * The service worker is the SOLE authority for snapshot identity (coordinator decision, Level 1): the page never receives a
 * SnapshotBinding or key (a page-held key can be forged, threat model T2/T3). `display` is NON-AUTHORITATIVE: a short label for
 * UI chips only; no decision may be made from it.
 */
type QueryOutcome<T> =
  | { kind: "resolved"; value: T; display: DisplayLabel }
  | { kind: "ambiguous"; candidates: readonly T[]; display: DisplayLabel } // ADR-0004: several genuine declarations
  | { kind: "partial"; value: T; missing: readonly PartialReason[]; display: DisplayLabel } // coverage gaps made explicit
  | { kind: "stale" } // produced by the service worker on identity mismatch; wanted/have keys stay SW-internal (logged, never sent)
  | { kind: "unresolved"; reason: "import-unresolved" | "dynamic" | "no-symbol" | "external" | "no-index" | "not-covered" } // abstain, ADR-0004; `no-index`/`not-covered` added `[amended 2026-12-08, amendment 1]`, distinct from the four ADR-0004 abstain reasons
  | { kind: "unavailable"; reason: UnavailableReason } // [amended 2026-12-08, amendment 2] a capability or host is missing or died: no answer is possible, a retry may help
  | { kind: "refused"; reason: RefusalReason }; // policy, identity, integrity, bound or consent violation: a retry cannot help

/**
 * [amended 2026-12-08, amendment 2] Machine reason for `unavailable`; the shipped wire pattern is `/^[a-z][a-z0-9-]{0,39}$/`
 * (`src/sw/indexJobs.ts:44`, `src/lazy/indexClient.ts:130`). Closed union defined with the implementing task; it starts from the
 * existing `AnalysisUnavailableReason` (`src/analyzer/swAnalysis.ts:20` at `97fb177a`, which now includes `no-host`; section 12.4).
 */
type UnavailableReason = string;

/** Non-authoritative, for UI chips only (short sha + repo/ref label). Never an input to any decision. */
type DisplayLabel = { shortSha: string; repoLabel: string; refLabel?: string };

/**
 * SERVICE-WORKER-INTERNAL. Every answer is computed from, and checked against, exactly this identity (src/snapshot.ts SnapshotKey).
 * It is attached to provider results and store reads inside the service worker/analyzer host and is stripped before a reply
 * is sent to the content script (which receives only the verdict plus `display`).
 */
type SnapshotBinding = {
  key: SnapshotKeyLike; // host, repoId, sha, configFingerprint, analyzer{id,version}, schemaVersion
  provider: ProviderId; // which provider produced it (section 6)
};
```

`SnapshotKeyLike` is the existing `SnapshotKey` (`src/snapshot.ts:19-28` at `1db9c09c` `[refreshed 2026-12-08]`, was 11-21); this ADR does not change it. `RefusalReason` is a closed string union defined with the implementing task; it extends the existing `Refused` (`src/swHandler.ts:36` at `1db9c09c` `[refreshed 2026-12-08]`, was 22) and `UnsupportedReason` (`src/lazy/domHit.ts:7`) sets, which stay authoritative. `PartialReason` is the set of **coverage gaps**: the existing file-skip reasons (`PyFileSkip`, `src/indexer/py/port.ts:115-129`) plus the bounds hit in `coverage.limits`. **[amended 2026-12-08, amendment 3, enumerated at `1db9c09c`]** Python bounds: `filesDropped`, `totalStepsExhausted`, `aborted` (`src/indexer/py/port.ts:151`). TypeScript bounds: `configsDropped`, `programsDropped`, `programsFailed`, `aborted`, `timedOut` (`src/indexer/ts/indexSnapshot.ts:120-127`); the TypeScript path has no per-file skip enum, its per-config partial reasons are free strings (`configs[].partialReasons`, `:118`), so the implementing task must close that set before it becomes a wire union. `PyAbstainReason` is explicitly NOT a partial reason: an abstained occurrence is a per-token `unresolved`, not a coverage gap.

**Build outcomes are a different vocabulary from query outcomes.** An analyzer job returns the EXISTING `IndexOutcome` (TypeScript: `src/indexer/ts/indexSnapshot.ts:157` at `1db9c09c` `[refreshed 2026-12-08]`, was 66-70) or `PyIndexOutcome` (`src/indexer/py/port.ts:155-159`), unchanged:

```ts
type BuildOutcome = IndexOutcome | PyIndexOutcome;
// { status: "complete"; shards: Map<string, Uint8Array>; coverage }
// { status: "partial";  shards: Map<string, Uint8Array>; coverage }  // never published as complete
// { status: "cancelled"; coverage }
```

`QueryOutcome` applies only to answering a lookup from shards (the Transport and IndexProvider seams). A `partial` build is stored and served as `partial` queries only if the shard store marks it so; a partial build is stored with an explicit flag and is never served or published as complete, and under the default policy the reply is `incomplete` (ADR-0007 addendum of 2026-12-07; implemented: a partial build is stored with its flag and a partial entry answers `incomplete` by default, and only a tagged Tier A shard answers `partial`, behind a build switch that is off in release builds; it is still never published as complete).

### 5.1 HostCapabilities

```ts
type CapabilityState = "supported" | "unsupported" | "unknown";

interface HostCapabilities {
  readonly browser: "chromium" | "firefox" | "safari" | "unknown"; // informational; never a branch condition by itself
  readonly analyzerHost: { offscreen: CapabilityState; backgroundDocument: CapabilityState; worker: CapabilityState; wasm: CapabilityState };
  readonly storage: { indexedDb: CapabilityState; opfs: CapabilityState; persist: CapabilityState };
  readonly navigationApi: CapabilityState;      // window.navigation (Firefox >= 147, Safari >= 26.2, Chrome >= 102)
  readonly hostAccess: "granted" | "needs-user-action" | "denied" | "unknown"; // for codeload.github.com only
  readonly input: { finePointer: CapabilityState; coarsePointer: CapabilityState; hover: CapabilityState };
  readonly caretFromPoint: CapabilityState;
  /** Resolved once per context start; never polled; no network. */
  probe(): Promise<void>;
}
```

Invariants: (1) `unknown` is treated as `unsupported` by every consumer (fail closed). (2) Probing makes no network request and starts no analyzer. (3) A capability the build target does not declare is never reported `supported`. (4) The probe code lives in the background/offscreen/lazy contexts, not in the 5 KB bootstrap, except the two cheap synchronous checks the bootstrap already needs.

### 5.2 AnalyzerHost

```ts
interface AnalyzerHost {
  readonly id: "chromium-offscreen" | "background-document" | string; // string reserved for a Safari host once probed
  /** Resolves `unavailable` rather than throwing when the host cannot be created; never falls back to the page. */
  open(job: AnalysisJob, signal: AbortSignal): Promise<
    | { kind: "opened"; session: AnalyzerSession }
    | { kind: "unavailable"; reason: "no-host" | "no-worker" | "no-wasm" | "resource-admission" | "user-not-consented" }
  >;
}

interface AnalyzerSession {
  /** Snapshot files are handed in; the host never fetches. */
  run(files: SnapshotFiles): Promise<BuildOutcome>; // the existing IndexOutcome / PyIndexOutcome, see section 5
  cancel(): Promise<void>;    // acknowledgement <= 250 ms (founder row 4); hard termination is permitted
  close(): Promise<void>;     // release: nothing resident outside a consented job (candidate B10)
}

type AnalysisJob = { key: SnapshotKeyLike; analyzer: { id: string; version: string }; limits: Readonly<Record<string, number>> };
```

Invariants:

- **No network in the analyzer host.** The host has no `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, remote `importScripts` or dynamic remote `import()`; the existing build lint (`lintOffscreen`, `src/gates/manifest-lint.ts:456-483` at `1db9c09c` `[refreshed 2026-12-08]`, was 160-176; the build itself uses the syntax-aware lint, section 12.2 row C2) is the model and must be applied to EVERY host implementation (target-aware), plus a network-capture test per target. Snapshot bytes arrive by message from the fetcher context only.
- **Consent and bounds first.** A job starts only on user intent, within `PyLimits`/TypeScript limits (`src/indexer/py/port.ts:30-54`) and under the resource admission check; one heavy job per machine, deduped by snapshot key; the host is closed immediately after the job.
- **One engine.** `AnalyzerHost` runs the same `src/indexer/ts` and `PyEngine` code on every browser; a host that cannot run it returns `unavailable`, it does not substitute another engine.
- **Fail closed.** No host available means no index and an `unavailable`/abstain UI. It never means "run the analyzer in the page" (ADR-0002 decision 4) and never means "upload to a server".
- Default implementation `chromium-offscreen` wraps the existing offscreen document; `background-document` (Firefox event page) is written ONLY after the spike in task N2 shows it meets the idle/reclaim objectives or the shortfall is recorded for the founder.

### 5.3 SnapshotStore

```ts
// Mirrors the REAL ShardStore (src/store/shardStore.ts:91-116 at 1db9c09c [refreshed 2026-12-08], was 65-91; the shipped putSnapshot, getShard and list now take optional completeness/serving/acceptPartial/includePartial options that this sketch omits, so it is a shape sketch, not a conformance spec; the extraction is deferred, section 12.3). A type extraction, not a new design.
interface SnapshotStore {
  putSnapshot(key: SnapshotKey, shards: ReadonlyMap<string, Uint8Array>): Promise<PutResult>;
  getShard(key: SnapshotKey, name: string): Promise<GetResult>; // { ok: true; bytes } | { ok: false; reason: "missing" | "refused" | "bad-key" }
  list(): Promise<StoreEntry[]>;
  totalBytes(): Promise<number>;
  evictTo(budgetBytes?: number): Promise<string[]>;
  markInUse(key: SnapshotKey): () => void;
  deleteSnapshot(key: SnapshotKey): Promise<void>;
  deleteRepository(repoId: number): Promise<number>;
  deleteAll(): Promise<void>;
  close(): void;
}
```

Additions beyond the real store: **none in the interface**. A `has()` convenience and a `volatility` flag were considered and dropped: `has` is `getShard` plus `list`, and volatility is an environment fact belonging to `HostCapabilities.storage.persist`, not to the store. Whether the store may report `partial` snapshots (section 5) is a separate store change, not part of N6.

Invariants: shards are immutable and keyed by the full snapshot key; `getShard` serves only a shard whose stored key equals the wanted key (`checkShard`, `src/snapshot.ts:91` `[refreshed 2026-12-08]`, was 83); a half-written snapshot is invisible; quota failure degrades by serving from the network or abstaining; a schema bump deletes rather than misreads. The default implementation IS the existing IndexedDB store (no rewrite: `options.factory` is already the seam, `src/store/shardStore.ts:86,210` `[refreshed 2026-12-08]`, was 137); an OPFS-backed implementation is justified only by a recorded IndexedDB failure on a target (Safari is the only candidate today, UNKNOWN).

### 5.4 Transport

```ts
interface Transport {
  /* SUPERSEDED in part by ADR-0013: the request may also carry one optional untrusted `observed` commit hint that can only make the worker refuse. */
  /** Content script to background: request carries href and token position only (threat model T2/T3); never a SHA or page text. */
  lookup(req: LookupRequest): Promise<QueryOutcome<DefinitionTarget>>; // verdict + display only; never a binding or key. [amended 2026-12-08, amendments 2 and 4] `unavailable` is now its own `QueryOutcome` kind (it is no longer folded into `refused`); the page-facing reply carries a verdict plus `display`, never a `binding` or key. Shipped state at `1db9c09c`: the live reply is `ShardReply` (`src/messages.ts:122-127`, `sha` and `path` echoed for the page to compare with its own hint, no key) and `LookupReply` (`src/lazy/lookup.ts:28-37`, `reason: "unavailable" | "refused" | "stale"`)
  /** Current file's definition shard, delivered before the click (ADR-0002 decision 2). Mechanism chosen by measurement (V3). */
  fetchShard(href: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: "unavailable" | "refused" | "stale" }>; // identity verified by the service worker, not the page
}
```

Invariants: the sender is validated by one function (`validateSender`, `src/messages.ts:228-234` today `[refreshed 2026-12-08]`, was 41-45) on every browser; a closed port or killed worker maps to `unavailable`, never to an answer (`src/lazy/lookup.ts:40` `[refreshed 2026-12-08]`, was 19); the `stale` decision is made in the service worker (or analyzer host), never in the page: the page never holds a snapshot key (`src/messages.ts:9` `[refreshed 2026-12-08]`, was 7-8: `DefShardRequest` carries only `href`, and `parseRequest`, `:36`, accepts only `{kind: "defShard", href}`; the shipped lookup message is `{kind: "shard", href, observed?}`, section 12.2 row C6), so the service worker compares the stored key against the key it resolved itself and returns `stale` or nothing. Returning a `binding` to the content script and comparing there is rejected (it would give the page a key to forge). Consequence: a new `lookup` message kind and a route-key change (ADR-0004 rule 4, `routeKey` in `src/routeWatch.ts:16-18` `[refreshed 2026-12-08]`, was 14-16, ignores the commit) need an amendment of `parseRequest` (task N5; **superseded 2026-12-08**: the shipped message kind is `{kind: "shard", href, observed?}`, `parseShardRequest` at `src/messages.ts:138`, and no `lookup` kind exists, so this amendment is deferred with the Transport rewrite, section 12.3), with its own negative tests; the mechanism (JSON-safe encoding, port with transfer, `storage.local` read) is one per target and is chosen by measurement, not assumption; a keep-alive hack is never an implementation.

### 5.5 InteractionSource

```ts
type InteractionEvent =
  | { kind: "intent"; via: "pointer-hover" | "modifier-key" | "touch-start" }   // only warms the lazy chunk; never navigates
  | { kind: "activate"; via: "modifier-click" | "tap"; x: number; y: number };   // asks for a lookup at a point

interface InteractionSource {
  /** Attach only on a supported blob route; detach on navigation or after the first intent. No timers or polling for route or intent detection (the idle budget). */
  attach(root: EventTarget, isCodeRegion: (t: EventTarget | null) => boolean, on: (e: InteractionEvent) => void): () => void;
}
```

Invariants: non-hijacking (a tap or click on a link, selection or ordinary scroll is never consumed unless the action sheet was explicitly requested); the source is selected from `HostCapabilities.input` at attach time; the bootstrap carries only the cheap capability check; the touch source counts against the initial bytes until a true lazy-delivery mechanism exists (section 2 caveat; open decision 8); no per-page React; an unsupported input mode means the page is left untouched. `InteractionEvent` deliberately avoids the name `IntentEvent`, which already exists as a DOM-event shape at `src/intent.ts:9` `[refreshed 2026-12-08]`, was 8. UX timers (for example a long-press delay or a tooltip delay) are allowed only as armed-by-gesture timers that are cleared on release or navigation; they are not idle timers. **Known gap:** this interface cannot yet express Navigate mode, the chip, tooltips or chords; it covers only intent and activation, and it must be reconciled with the interaction design in #93 before CIB-69 builds on it. The semantic action sheet and the bottom-sheet results belong to CIB-69/CIB-70 and consume `QueryOutcome`; this ADR fixes only the seam.

## 6. Index providers (seam and constraints)

```ts
// Provider D (managed cloud) is deliberately NOT a member: it is PARKED and UNAUTHORIZED, so the type cannot even name it.
// A founder decision would be needed to add it, together with its own ADR.
type ProviderId = "local-ondemand" | "prebuilt-import" | "personal-remote";

interface IndexProvider {
  readonly id: ProviderId;
  readonly status: "available" | "unavailable" | "disabled-by-policy"; // personal-remote is disabled-by-policy until configured
  /** Demand-driven: the provider is asked for what one lookup needs (one definition shard, later one references/hover shard). */
  shard(wanted: SnapshotKeyLike, shardName: string, signal: AbortSignal): Promise<
    | { kind: "resolved"; bytes: Uint8Array; provenance: Provenance; binding: SnapshotBinding }
    | { kind: "partial"; bytes: Uint8Array; provenance: Provenance; binding: SnapshotBinding; missing: readonly PartialReason[] }
    | { kind: "stale"; have: SnapshotKeyLike }
    | { kind: "unresolved"; reason: "no-index" | "not-covered" }
    | { kind: "refused"; reason: "identity" | "integrity" | "provenance" | "access" | "analyzer-incompatible" | "resource-bound" | "consent-required" | "policy" }
  >;
}

type Provenance = {
  producer: { id: string; version: string };   // the analyzer/tool that built the artifact
  builtFrom: SnapshotKeyLike;                  // must equal the wanted key
  digest: { alg: "sha-256"; hex: string };     // integrity of the bytes
  signature?: unknown;                         // required for B and C; format is a decision for the implementing task
  fetchedFrom?: string;                        // origin, for audit
};
```

| Provider | Scope in this ADR | Constraints |
|---|---|---|
| A. mobile-local bounded on-demand | In scope (design); the default local path | Built on the device by `AnalyzerHost` under consent and bounds (resource bounds per tier, partial results typed `partial`, cancel <= 250 ms). May index only the files a lookup needs where the engine supports it; whole-program engines (TypeScript checker, ADR-0006) cannot, so provider A may legitimately answer `unresolved: not-covered` on a large repo. Never weakened or removed by the existence of B/C/D. |
| B. prebuilt index import | In scope (design) | The artifact is data, never code. Before use verify: identity (`builtFrom` equals the wanted snapshot key, exact), integrity (digest over the shard bytes, checked before decode and again against `defShard` magic/version/bounds), provenance (producer id/version and signature or pinned-digest source, user-visible), access control (a private repo's artifact only from a source the user authorized for that repo; no credentials in the artifact URL or in logs), analyzer compatibility (producer/schema version supported by the installed decoder, else `refused: analyzer-incompatible`), resource bounds (artifact size, shard count and decoded size caps before allocation). **Retrieval channel (permission rule).** The manifest permits exactly one network host, `codeload.github.com`, which serves repository tarballs, not index artifacts (founder decision 2, `wxt.config.ts:13-14`, lint at `src/gates/manifest-lint.ts:28-29`). Therefore provider B has exactly one channel in this ADR: **user-initiated local file import** (the user selects a file; no network, no new permission). Any network retrieval of an artifact (a URL, a release asset, another host) needs a new host permission, which is a founder decision and is BLOCKED until made; this ADR does not assume it. Demand-driven per-shard retrieval therefore applies to reading shards out of an imported artifact, not to downloading them; a whole-artifact import is the only unit when the channel is a file. |
| C. personal remote engine (future, OSS) | Interface only; no implementation, no network permission granted by this ADR | A user-run engine the user addresses explicitly. Needs a new host permission and separate authorization (founder decision 2). Same verification list as B plus transport authentication. Never default, never discovered automatically. |
| D. managed cloud | **PARKED and UNAUTHORIZED. Constraints only; no interface, no type, no design, nothing built; it is not a `ProviderId`.** | Any future design requires a founder decision: explicit per-use opt-in, no silent upload of repository code or metadata, no silent switch to cloud when local fails, free local path unchanged, privacy/retention/IAM/payment review. Until then it cannot be named in code, so it cannot be constructed. |

Cross-cutting provider invariants:

1. **Never silent upload, never silent switch to cloud.** Data leaves the device only for a provider the user enabled for that repository, and every such request is visible in a user-readable record (what, to whom). A provider failure does not cause automatic selection of a more remote provider.
2. **Never weaken the free local path.** A and the shard store must keep working with every other provider disabled; features may not be gated behind B/C/D.
3. **Every result is bound to the immutable snapshot**: identity (host, repo id), sha, config fingerprint, analyzer id/version, schema version, checked with `checkShard`. A mismatch is `stale`, never served, never "close enough".
4. **Selection is explicit and ordered by user policy, not by availability alone**: default A (when `AnalyzerHost` is available) then abstain; B only if the user supplied a source for that repo; C only if configured.
5. **Demand-driven shard retrieval**: providers are asked for one shard per lookup need; background prefetch of unrelated shards is not allowed (no idle polling, B4 candidate).
6. Providers B/C return bytes into the same `SnapshotStore`; the content script cannot tell which provider produced a shard: `binding.provider` stays service-worker-internal (the page sees only `display`).

## 7. Explicit non-goals

- No decision to ship Safari or mobile; this ADR only prevents Chromium lock-in (feasibility is not support, `safari.md`).
- No Safari host design: UNKNOWN is preserved; no code, no Xcode work.
- No UI design: the touch action sheet, bottom sheet, accessibility and gestures are CIB-69/70/71.
- No new permissions, hosts, dependencies or telemetry (founder decisions 1 and 2). No `optional_host_permissions` (oss-reuse T13).
- No second semantic engine, no per-platform analyzer, no change to CBXS, `SnapshotKey` or ADR-0004 conventions.
- No rewrite of the shard store, the fetcher, the sender validation or the intent trigger beyond wrapping them behind the seams.
- No providers C or D implementation; D is not even designed.
- No GitHub-Enterprise or non-GitHub hosts.
- No Turbo-event fallback for route watching (deferred, oss-reuse T5).
- No vendoring of third-party source (oss-reuse T16).

## 8. Migration plan (small PRs; one ticket per PR; each independently mergeable and leaves Chromium behavior unchanged)

Existing Jira keys are reused only where the summary fits; those marked NEW must be created by the coordinator (this author cannot and did not create Jira issues).

| Step | Task | Key | Depends on | Output | Owner |
|---|---|---|---|---|---|
| 1 | ADR-0008 review and ACCEPT (independent reviewer, not the author) | CIB-66 | none | this document | reviewer + engineering lead |
| 2 | Target-aware gates: `TargetProfile` (permissions/hosts/background key/analyzer host entrypoint) consumed by `lintManifest`, `check-built` (`--target`), `boundaries`; read `background.scripts` as well as `service_worker`; allow `browser_specific_settings` only on Firefox targets; negative-control tests proving no target passes a weaker gate | **N1 NEW** | ADR accepted | gates + tests (no runtime change) | extension engineering |
| 3 | `HostCapabilities` probe module and typed refusals; wire `unknown` as unsupported; unit tests with injected globals | **N3 NEW** | N1 | capability module in the background/lazy contexts (not the 5 KB bootstrap) | extension engineering |
| 4 | Firefox event-page analyzer-host spike on desktop Firefox then Android (can a Worker + engine run in a persistent `scripts` page; idle memory, reclaim, kill behavior) and early Safari packaging/probe (offscreen, Worker, WASM CSP, IndexedDB on macOS Safari and simulator) | **N2 NEW** (Firefox) and **CIB-68** (Safari) | N1 (target-aware gate) | spike results labelled DESKTOP_PROXY/SIMULATOR/REAL_DEVICE; fill `HostCapabilities` unknowns | extension engineering; founder owns Xcode install authorization |
| 5 | Introduce `AnalyzerHost` with the existing offscreen document as the only implementation; add the network-capture lint to the host interface (not just Chromium) | **N4 NEW** | N3 | wrapper, no behavior change | extension engineering |
| 6 | `Transport` + the V3 measurement (JSON-safe vs port vs `storage.local`); replace `unavailableClient` | **N5 NEW** (ties to ADR-0002 V3 and ADR-0007 section 5) | N3; additionally N4 where the transport reaches the analyzer host | typed transport, `stale` handling | extension engineering |
| 7 | `SnapshotStore` interface over the existing store (extract the type; no behavior change); store-owner decision (SW vs analyzer host) from measurement | **N6 NEW** (type extraction only, no behaviour change) | N3 | interface + conformance tests runnable against any backend | extension engineering |
| 8 | `InteractionSource`: extract pointer/keyboard source from `intent.ts`; add touch source behind capability detection; non-hijacking tests | **CIB-69** | N3 | seam + tap activation | UI engineering |
| 9 | Results presentation and accessibility on `QueryOutcome` | CIB-70, CIB-71 | step 8 | bottom sheet, a11y | UI engineering |
| 10 | Mobile budgets as release gates and device validation (B1..B10, cold wake, kill/eviction, 7-day storage) | **CIB-72** | steps 4-7 | measured verdicts replacing NOT_RUN | measurement owner |
| 11 | `IndexProvider` interface and provider A; B design (artifact format, signing, source authorization) as its own ADR; C interface-only; D constraints recorded | **CIB-73** (A, B, C design; D stays PARKED) | steps 5-7, ADR-0003 resolved | provider seam + ADR-0009 for B/C | extension engineering |

| 12 | Captured real-GitHub DOM fixtures and a scheduled live-DOM canary (oss-reuse T10); needed before any mobile layout claim (C10) | **N7 NEW** | none (before step 8 claims) | fixtures + canary | extension engineering |

Dependencies note: steps 2-3 are the only ones that must precede any non-Chromium artifact. N4, N5 and N6 each depend on N3; N5 additionally depends on N4 where the transport reaches the analyzer host. N4 and N6 may proceed in parallel after N3 (disjoint files); N5 may start after N3 for the content-to-service-worker path and waits for N4 only for the analyzer-host path. Everything after step 4 can pause if the spike shows a platform cannot host the analyzer; the fail-closed default (no index, abstain) then ships.

### Tasks proposed for the coordinator to create

- **N1**: Target-aware manifest lint, check-built and boundary gates with negative controls (config/test).
- **N2**: Spike: Firefox event-page analyzer host on desktop Firefox then Android (memory, lifetime, reclaim, process kill).
- **N3**: `HostCapabilities` probe and typed refusal vocabulary.
- **N4**: `AnalyzerHost` interface wrapping the existing offscreen document.
- **N5**: `Transport` interface, V3 measurement and `unavailableClient` replacement.
- **N6**: `SnapshotStore` interface extraction and store-owner decision.
- **N7**: captured real-GitHub DOM fixtures and a scheduled live-DOM canary (oss-reuse T10), needed for any mobile layout claim (C10).

### Required amendments before ACCEPTED (tracked for the #93 mapping table)

> Applied 2026-12-08: see section 12.9. The four items below are kept as originally written.

1. `[amended 2026-12-08]` `QueryOutcome` and `IndexProvider.shard` reasons: add `no-index` and `not-covered` (provider A on a large repository) as `unresolved` reasons visible to the UI mapping, distinct from the ADR-0004 abstain reasons (`import-unresolved`, `dynamic`, `no-symbol`, `external`).
2. `[amended 2026-12-08]` Split `unavailable` from `refused`: `unavailable` = a capability or host is missing or died (no answer is possible; retry may help); `refused` = policy, identity, integrity, bound or consent violation (a retry cannot help). Today `Transport.lookup` and `LookupReply` (`src/lazy/lookup.ts:36-37` at `1db9c09c` `[refreshed 2026-12-08]`; the d42bfd2 text cited 14-16) already separate them; `QueryOutcome` must expose the split instead of folding `unavailable` into `refused`.
3. `[amended 2026-12-08]` Fix the `PartialReason` set: the existing file-skip reasons plus `coverage.limits` bounds (section 5), explicitly excluding `PyAbstainReason`; enumerate the TypeScript equivalents when N3 lands.
4. `[amended 2026-12-08]` Record that the page-facing reply carries `display`, never `binding` (section 5 and Transport invariants), and amend `parseRequest`/the message kinds accordingly (N5).

## 9. Risks

1. **No viable analyzer host on Safari** (offscreen absent, Worker/WASM UNKNOWN): Safari may only ever get provider B (prebuilt import) or nothing. Mitigation: B is in the seam from the start; fail closed otherwise.
2. **Firefox event page cannot meet the idle/reclaim objectives** (idle <= 30 MiB incremental, reclaim <= 30 s, objectives not yet demonstrated even on Chromium): then the Firefox analyzer host is a founder budget question (never silent), or Firefox is B-only.
3. **Mobile resources**: the 512 MiB provisional 25k-LOC build peak (founder row 4) is likely infeasible on a phone; provider A will then be bounded to small repositories or per-file work, with typed `partial`/`unresolved: not-covered`. The tier thresholds are unknown until CIB-72.
4. **Adapter bloat**: six interfaces could outgrow their evidence. Control: each interface exists only for its section 3 row; a second implementation requires a recorded failure of the default; the review of every adapter PR checks this.
5. **Gate weakening by target**: the highest-impact failure is a Firefox/Safari build that passes a weaker lint (C3). Control: N1 precedes every other non-Chromium step, with negative controls.
6. **Prebuilt/remote artifact attacks** (poisoned shard, wrong snapshot, decompression bomb, private-repo leak): control by the section 6 verification list; B is not implemented until its own ADR defines the signature scheme.
7. **Silent privacy regression** through convenience (auto-selecting a remote provider on local failure): control by provider invariant 1 and a test that fails if any non-local provider is constructible without a user setting.
8. **Platform lifecycle**: Android process kill and Safari background eviction can drop in-memory shards and the whole store (C7); the store already treats a missing snapshot as a miss; real-device behavior is UNKNOWN.
9. **Evidence staleness**: the mobile docs record pins as of 2026-12-03 (WebKit 321513 status, Firefox bug citation via review not re-fetched, Apple membership pages in conflict); decisions that depend on them must be re-verified when a spike runs.

## 10. NOT_VERIFIED

- Everything about Firefox, Android, Safari, iOS and iPadOS behavior: no Firefox, Safari, simulator, emulator or device run has occurred (`firefox-android.md` section 3, `safari.md` E1/E6, `measurement-plan.md`). Every platform fact above is DOC.
- That a persistent Firefox event page can host the analyzer Worker/engine; that the Safari offscreen (WebKit 321513) is shipped and complete; Worker, WASM CSP and IndexedDB/OPFS in a Safari extension context.
- Runtime behavior of `caretPositionFromPoint` (`src/lazy/boot.ts:10`; support versions are DOC only), `pointerover` and the sender fields behave as on Chromium on Gecko/WebKit.
- How WXT emits the Firefox MV3 background key and whether its output satisfies the stateless design (`firefox-android.md` D11 doc gap).
- The cost of each transport mechanism (ADR-0002 V3), the cold-wake latency on Safari/Firefox, and every candidate budget B1..B10 on any device.
- That the proposed interface set is sufficient or minimal: it is a specification reviewed by reading, with no prototype and no compile check (the TypeScript above is illustrative signatures; it has not been type-checked).
- The pre-existing line references in `firefox-android.md` Section 2 were at `dd15aee`; this ADR's references were re-read at `d42bfd2`, and the table in section 3 supersedes them. The Firefox WONTFIX citation is second-hand.
- Whether Jira summaries of CIB-68..73 carry acceptance criteria that differ from the fit asserted in section 8 (only the summaries were read).

## 11. Open decisions (flagged for the founder; none is decided or assumed by this ADR)

1. **Python engine dependency** (ADR-0003 PROVISIONAL, `src/indexer/py/port.ts:1-5`): pyright browser build vs ty_wasm vs hand-written resolver needs a dependency approval that is not granted. The choice determines whether `AnalyzerHost` needs `WebAssembly`/Worker on each target (C2, `manifest-lint.ts:166-170` forbid both today) and whether Python can run on a phone at all. Needs the founder's dependency decision.
2. **Xcode installation** (needs explicit owner authorization: licence acceptance, multi-GB download, simulator runtimes, admission) to run CIB-68 and answer the Safari unknowns. Real-device Safari testing needs a decision on the Apple Developer Program (paid; free Personal Team path conflicting in Apple docs, `safari.md` finding 5).
3. **Firefox desktop/Android test environment** (Firefox, `web-ext`, `adb`, an AVD system image) for N2: a download and storage authorization.
4. **Budget scope on mobile**: whether the 512 MiB build-peak and 30/15 MiB idle numbers apply unchanged to a phone, or whether mobile defaults to provider B or a reduced tier (founder row 4 is PROVISIONAL; this ADR does not weaken it).
5. **Provider B/C**: whether the product wants a prebuilt-index path at all, and who is the trusted producer; **provider D** stays PARKED and needs its own founder decision if ever raised.
6. **Minimum supported versions** (`strict_min_version` Firefox >= 147, Safari >= 26.2 from the Navigation API) as a product decision.
7. **Store persistence** (`navigator.storage.persist()`) and eviction visibility (ADR-0007 open questions 2 and 4), now with a mobile eviction risk attached.
8. **[Resolved 2026-12-08, section 12.2 row C15: ADR-0009 and the 2026-12-06 founder choice.]** **Lazy delivery of late code**: a true lazy mechanism needs `web_accessible_resources` or an equivalent that the manifest lint forbids today; this is a permissions-surface decision (founder decision 2). Until decided, byte budgets are measured with all code inline.

None of these is a Level 2 product change that this ADR makes; they are listed because the migration plan depends on their answers.

## 12. Re-base to `origin/mvp-1.0` (2026-12-08, CIB-66; PROPOSED, docs only, nothing executed)

Base: `origin/mvp-1.0` `1db9c09c9ad1532d860bd2ed5762bb13d4ba9db4`. Every `file:line` below was read at that commit by this author (paths under `apps/extension/` unless stated); none is copied from the earlier text. Evidence classes: SRC (read in this repository), DOC (public documentation fetched 2026-12-08), JIRA (read live from Jira on 2026-12-08), NOT_RUN (no execution), NOT_VERIFIED. **No Firefox or Safari run has happened. The development host has no Firefox, `web-ext`, `geckodriver` or Xcode (only Command Line Tools) (observed).** Apart from the small corrections listed in 12.11, this section is an append-only record, and it does not edit sections 1 to 11 except for the four marked amendments and the `[refreshed 2026-12-08]` citations (12.11).

### 12.1 What the live Jira tickets require (JIRA, read 2026-12-08)

| Ticket | State | Acceptance, verbatim in substance | Consequence for this ADR |
|---|---|---|---|
| CIB-66 | In Progress | "ADR merged; list of current Chromium-specific decisions with reversibility rating; no rewrite of working components without a recorded concrete limitation; initial content runtime stays tiny (no React on every page, no analyzer per mobile tab)." Depends on CIB-61, CIB-62, CIB-63. Blocks CIB-106. Comment 2026-12-07 (amendment): extend the ADR scope to Chromium-family desktop, Firefox desktop, Safari macOS and mobile; record runtime capability boundaries and reversibility; CIB-106 implements shared build and manifest contracts, CIB-53 and CIB-108 deliver the desktop ports; preserve existing AC; "no speculative per-brand adapters or rewrite"; include the Tier 1/2/3 policy of CIB-105 | The section 3 table (with the section 12.2 refresh) is the required reversibility list. The scope cut in 12.3 is the "no speculative adapters" rule applied. The live acceptance has **no** simulator, device or Xcode criterion: the line "executable simulator/real-device results... Xcode" that the 2026-12-08 Jira reconciliation record shows for CIB-61..66 is not in CIB-66's live text (it is not present in CIB-66's live description or comments). The ADR must reach ACCEPTED independently of any Safari run. |
| CIB-106 | To Do, label `mvp-1-0` | Outcome: one source tree and a reproducible per-family build pipeline with isolated runtime differences; reuse ADR CIB-66; evaluate actual WXT targets, manifest background entries, CSP and wasm, permissions, store metadata, browser-specific compilation and bundle isolation; "Build Chromium baseline and feasible Firefox/Safari artifacts without assuming build success equals support". **AC:** pinned tools; deterministic build commands and manifest contract tests; no Chromium-specific API in shared core; no unused foreign adapter or eager analyzer in the initial bundle; unchanged existing Chrome gates; no duplicated engine; "Report unsupported build targets and package/signing prerequisites". Depends on CIB-34 and CIB-66 (live link: blocked by CIB-66). Non-goal: full runtime ports or store submissions. Blocks CIB-107, CIB-53, CIB-108 | **Open conflict with the written acceptance (item for the coordinator or founder; this ADR does not settle it).** CIB-106 literally asks to "Build Chromium baseline and feasible Firefox/Safari artifacts", while CIB-152 says "Version-gated: do not implement on mvp-1.0". Two options: **(a)** the profile mechanism throws for any WXT browser other than `chrome` and `edge`, so no Firefox or Safari artifact exists on 1.0; CIB-106's Firefox and Safari artifact item is then reported DEFERRED (not PASS) to CIB-152, CIB-108 and CIB-53 on mvp-1.1, with the "report unsupported build targets and package/signing prerequisites" part satisfied by 12.2 and 12.7; **(b)** a lint-gated Firefox build profile on 1.0 that emits a Firefox artifact whose runtime host is `none` (`no-host`, fail closed). **This ADR recommends (a):** (b) builds a browser that cannot run its analyzer, needs protected-gate profile values that belong to CIB-152's version-gated scope, and invites a "build success equals support" misreading that CIB-106 itself forbids. Choosing (a) is a DEFER of a written criterion: it must be recorded on CIB-106 with owner (CIB-152, CIB-108 and CIB-53) and trigger (the owner creates `mvp-1.1` from a reviewed `mvp-1.0` commit), and CIB-106 must not be closed as fully passing. **CIB-53 is the live Firefox production-runtime ticket that CIB-106 blocks; it and CIB-152 appear to describe the same Firefox runtime work, and reconciling CIB-53 versus CIB-152 (one owner or a split) is a coordinator action, not decided here.** Under the contract that is a coordinator record, and a WAIVE or REMOVE of the criterion would be a founder decision. **The DEFER is recorded on Jira CIB-106 comment 32060** (written by the coordinator, not by this change; this follow-up did not re-read it). |
| CIB-152 | To Do, label `mvp-1-1` | Firefox desktop MV3 event-page runtime, per-target manifest and full semantic navigation. Scope: per-target manifest profile (no offscreen, no `background.service_worker`, `background.scripts` event pages, no `use_dynamic_url`, the object-form `web_accessible_resources` "must be verified"), capability adapter per ADR-0008 and CIB-106, full feature parity (Go to Definition, Find Usages, indexing, cancel, stale handling) with real-browser Golden Journey verification (CIB-109). "No browser may be called supported until full-feature parity and real-browser verification pass; smoke tests do not replace them." Depends on CIB-106. "Version-gated: do not implement on mvp-1.0" | The Firefox profile values and the Worker host land on mvp-1.1, after spike E1. |

**Split recorded (CIB-106 versus CIB-152).** The ADR-0008 mechanism (target profile, analyzer-host selection, `no-host`) is CIB-106 on mvp-1.0 and is Chromium-only in behaviour. The Firefox values (`background.scripts`, `gecko` settings, WAR without `use_dynamic_url`, Worker host, `hostAccess`) are CIB-152 on mvp-1.1. CIB-152's "per-target manifest" in the title is the Firefox side of the same profile table, not a second mechanism. Jira N1 to N7 (section 8): a summary search on 2026-12-08 for those task names found no issue; **NOT_VERIFIED** that none exists (the search was not exhaustive). Mapping: N1 and N4 (reduced) to CIB-106, N2 to CIB-152 as spike E1, N3 reduced to the probe in 12.4, N5, N6 and N7 deferred (12.3).

### 12.2 Section 3 evidence table, refreshed at `1db9c09c` (supersedes the `d42bfd2` line references)

| # | Change since `d42bfd2` | Now (SRC at `1db9c09c`) | Reversibility | Adapter |
|---|---|---|---|---|
| C1 | Unchanged in substance, now wired | `wxt.config.ts:58` (`permissions: ["offscreen"]`); `src/gates/manifest-lint.ts:89,169-172` (exact list); `entrypoints/offscreen/main.ts:19-46`; the host is created through `LeaseSource` (`src/analyzer/offscreenLifecycle.ts:9-12`) behind `OffscreenApi` (`:13-18`), `createSwAnalyzer` takes `offscreenApi` (`src/analyzer/swWiring.ts:37,50` at `1db9c09c`; after #320 it takes `host: HostChoice`, `swWiring.ts:39`, chosen by `selectAnalyzerHost`, `entrypoints/background.ts:29`), and `entrypoints/background.ts:27-31` builds `chromeOffscreenApi(browser)` (at `1db9c09c`; now inside `src/analyzer/hostSelect.ts:15-18`), whose `hasDocument` calls `runtime.getContexts` (`offscreenLifecycle.ts:117-128`). The seam the old ADR proposed to add is mostly present | HARD to change topology, EASY to select a host | **Host selection over the existing seam** (12.4). No new `AnalyzerHost` interface |
| C2 | **Changed: Worker is no longer forbidden everywhere; exactly one exempt site.** | The substring lint `lintOffscreen` still rejects `WebAssembly` and `SharedWorker` (`manifest-lint.ts:456-477`, `:473`, `:476-477`), but the build uses the syntax-aware lint, whose offscreen profile honours exactly one identity-bound `new Worker("/pyWorker.js")` (`scripts/offscreenAstLint.ts:48-51,74-77,91-97`, count 1), and that site is `entrypoints/offscreen/main.ts:34`, accepted only when the built `pyWorker.js` passes its own profile. `entrypoints/pyWorker.ts` is the worker entry. Real-browser execution of this site is NOT_VERIFIED (`main.ts:25-28`: never executed in a browser) | MEDIUM | None for the lint itself. A second analyzer host (a Firefox Worker host) would be a second construction site, which is a protected-gate change (12.5, owner ASK) |
| C3 | **Corrected: the lint is NOT fail-open on mvp-1.0.** The old row said a `background.scripts` bundle is silently skipped | The background-bundle lint inside `lintManifest` (`manifest-lint.ts:165-259`, called from `src/gates/built-gate.ts:56`) reads only `background.service_worker` (`:226-238`). But `uncoveredScriptFiles` counts only `service_worker` as covered (`:526-552`, `covered` set at `:535-546`), so a `scripts` file is reported "not covered by any bundle lint"; `scripts/check-built.ts:103-110` pushes that report into the error list and `:232` sets `process.exitCode = 1` when it is non-empty, so the build fails closed. Also fail-closed: `permissions` must equal `["offscreen"]` exactly (`:169-172`), `browser_specific_settings` is not on the top-level allowlist (`:19-32`, error at `:180`), and `warErrors` requires `use_dynamic_url === true` (`:47-64`, line 63). **Caveat:** this is by side effect, not by design, and it is a source reading with NOT_RUN on any Firefox build: `check-built.ts` hard-codes `.output/chrome-mv3` (`scripts/check-built.ts:33`), so no non-Chromium output is ever built or linted today. The real work is to make the profile explicit, not to close a hole | EASY | **Target profile** (build tooling, 12.5) |
| C4 | Unchanged | `entrypoints/background.ts:23` (`defineBackground`), listener `:44` | EASY | NONE |
| C5 | Unchanged | `entrypoints/background.ts:44` (the `onMessage` listener) and `:53` (`runtimeId: browser.runtime.id`); `validateSender` `src/messages.ts:228-234` (`id`, `frameId === 0`, `tab`, `url` and origin). Sender fields on Firefox NOT_VERIFIED | EASY | NONE now (the Transport wrapper is deferred, 12.3) |
| C6 | **Changed: the transport now exists.** The old row said it was unimplemented | Content script to service worker: `src/lazy/transport.ts` (one `{kind: "shard", href, observed?}` message, strict reply validation), `RuntimePort` over bare `chrome.runtime.sendMessage` at `src/lazy/boot.ts:41-43` (pinned by the protected chunk lint, commit `11b05552`), service-worker side `src/sw/shardQuery.ts`. Service worker to analyzer: `AnalyzerPort` (`src/analyzer/protocol.ts:403-406`) with `gatedPort.ts`, `offscreenPort.ts`, `runtimePort.ts`, `swPort.ts`. The reply carries the shard as base64 text (`ShardReply`, `src/messages.ts:122-127`). Whether Firefox accepts that unchanged is NOT_VERIFIED (structured clone there, DOC; the payload is plain strings and numbers) | MEDIUM | NONE new. Transport rewrite deferred (12.3) |
| C7 | Line references only | `src/store/shardStore.ts:85-86` (`factory` option) and `:207-210` (`options.factory ?? indexedDB`); no OPFS and no `navigator.storage.persist()` anywhere in `src/` or `entrypoints/` (grep, no hit). IndexedDB inside a Firefox or Safari background context: NOT_VERIFIED | MEDIUM | NONE (the seam is `openShardStore({factory})`) |
| C8 | Line references only | `entrypoints/content.ts:26-27`, `src/routeWatch.ts:2-4`. Navigation API in Firefox from 147 is carried from the earlier text, not re-read | EASY | NONE |
| C9 | Line references only | `src/intent.ts:32` (`MODIFIER_KEYS`), `:63,72` (`pointerover`) | MEDIUM | Deferred to CIB-69 (12.3) |
| C10 | Line references only | `src/lazy/boot.ts:35` (`document.caretPositionFromPoint`), seam `CaretResolver` at `src/lazy/domHit.ts:23`, `hitTestPoint` `:147` | EASY | NONE |
| C11 | Line references only | `src/fetcher.ts:11` (`ALLOWED_HOSTS`), `src/githubApi.ts:14`, `wxt.config.ts:59` (host permission). Still no `permissions.contains` check | MEDIUM | **`hostAccess` typed refusal** for Firefox, CIB-152 (12.3) |
| C12 | Line reference only | `wxt.config.ts:24` (`modulePreload: { polyfill: false }`) | EASY | NONE |
| C13 | Unchanged | Chromium-only evidence base | n/a | NONE |
| C14 | **New: CSP row.** | `EXTENSION_PAGES_CSP` = `default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com` (`src/gates/extensionPagesCsp.ts:12-13`, founder directive 2026-12-04 D2). It is emitted at `wxt.config.ts:64` and required by exact string equality in the lint. The policy declares no `frame-src`, `child-src` or `worker-src`, so the fetch-directive fallback lands on `default-src 'none'` for `frame-src` (a frame to an extension page is blocked) and **an iframe analyzer host is rejected** unless the founder changes the CSP. A Worker is governed differently (CSP3 uses the first of `worker-src`, `child-src`, `script-src` that the policy actually declares, and only `script-src 'self'` is declared); that is a spec inference, see 12.6 | HARD (a Level 2 founder decision to change) | Constrains the Firefox host choice (12.6) |
| C15 | **New: lazy chunk is now a web-accessible resource.** The old section 2 driver 4 said the chunk is inlined and has no WAR. Superseded by ADR-0009 | `wxt.config.ts:69` (`web_accessible_resources: [{resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true}]`), loaded by `import(browser.runtime.getURL("/lazy.js"))` (`entrypoints/content.ts:24`); the lint requires exactly that entry (`manifest-lint.ts:38,47-64`). Budgets: bootstrap 5 KiB gzip (`src/gates/size-gate.ts:7`), lazy chunk 20480 B gzip (`:55`). **Open decision 8 of section 11 is resolved** by ADR-0009 and the 2026-12-06 founder choice. Dynamic `import()` of `lazy.js` from a Firefox content script: NOT_VERIFIED | EASY | NONE |

Section 2 driver 4 is superseded by row C15: byte budgets for late code may now rely on the lazy chunk.

### 12.3 Scope cut (Level 1, applying CIB-66's "no rewrite without a recorded limitation" and the 2026-12-07 "no speculative per-brand adapters")

**Kept (desktop, 1.0 mechanism):**

1. The manifest and target profile (build time): a table keyed by WXT browser (12.5).
2. `AnalyzerHost`, **realised as host selection over the existing `LeaseSource` and `AnalyzerPort`** (12.4), not as a new interface layer.
3. The `no-host` fail-closed reason (the old section 4 decision 6, concretised).
4. `hostAccess` for Firefox's revocable host permission, delivered with CIB-152.

**Deferred.** None is built by this ADR, and each has an owner and a trigger:

| Deferred item | Owner (Jira) | Trigger to reopen |
|---|---|---|
| `InteractionSource` (section 5.5, row C9) | CIB-69 (touch, MVP 1.2) | The touch design starts. Desktop needs no second source. |
| `IndexProvider` and provider A/B/C (section 6) | CIB-73 (MVP 2.0) | ADR-0003 resolved and a funded mobile index path. Provider D stays PARKED and unauthorized. Section 6 invariants stay binding as design constraints. |
| Full `HostCapabilities` record (section 5.1) | CIB-106 for the first field, then each consumer's ticket | One field is added per real consumer (a probe `selectAnalyzerHost`, then `hostAccess` in CIB-152). A field with no consumer is rejected. |
| `SnapshotStore` type extraction (section 5.3, N6) | Extension engineering, store owner | A recorded IndexedDB failure on a target (Firefox E1 check 4, or the Safari spike E2). `openShardStore({factory})` is the seam until then. |
| `Transport` interface and rewrite (section 5.4, N5) | CIB-152 and CIB-108 | A measured failure of the shipped transport on Firefox or Safari. The transport exists and is pinned by protected gates. |
| N7 DOM fixtures and live canary | CIB-70 and CIB-71 (UI) | Before any mobile layout claim. |

**Hard constraints that stay (unchanged from the earlier text, restated for the reviewer):** the wrong-commit and identity path is untouched (`src/snapshot.ts`, `src/snapshot/identity.ts`, `src/messages.ts`, `src/lazy/transport.ts`, `src/sw/shardQuery.ts`, `src/sw/routeBound.ts`, `senderIsOffscreen` and `senderIsServiceWorker` in `src/analyzer/protocol.ts:393,398`); the content script and lazy chunk gain zero bytes; no target passes a weaker gate than Chromium; no new permission, host, dependency or telemetry; the CSP string is unchanged; one engine, the same shards and the same `SnapshotKey` everywhere.

### 12.4 Analyzer-host selection over the existing seam (designed here at `1db9c09c`; implemented by CIB-106 in #320, `97fb177a`, before this ADR is ACCEPTED)

`SwAnalyzerEnv.offscreenApi` (`swWiring.ts:37` at `1db9c09c`) became a host choice `{ kind: "offscreen"; api } | { kind: "none" }`, chosen by one pure probe (`typeof offscreen.createDocument === "function"` and `typeof runtime.getContexts === "function"`; no network, no side effect) in `src/analyzer/hostSelect.ts:15-18`, called at `entrypoints/background.ts:29`. With `none`, `analyze` returns `{status: "unavailable", reason: "no-host"}` without creating a client or a port. `"no-host"` joined `AnalysisUnavailableReason` (`src/analyzer/swAnalysis.ts:20` at `97fb177a`) and crosses to the page with no parser edit: `reasonOf` in `src/sw/indexJobs.ts:44,93` and the status regex at `src/lazy/indexClient.ts:130` already accept any `[a-z][a-z0-9-]{0,39}`. On mvp-1.1 an index request is refused before the snapshot download when the host is `none` (the same reason as the Python flag, `swWiring.ts:17-22` at `97fb177a`; NOT implemented). Chromium behaviour is unchanged. Implemented by CIB-106 in #320 (`src/analyzer/hostSelect.ts`, `swWiring.ts:36-57`, `swAnalysis.ts:20`, `entrypoints/background.ts:29`) at `97fb177a`, ahead of this ADR's ACCEPTED, with no gate edit; the mvp-1.1 refusal before the snapshot download is not implemented.

### 12.5 Target profile (build time; protected paths, owner ASK required)

The target profile (12.5 only; 12.4 is already merged) is implemented by CIB-106 after ACCEPTED, and **every edit under `src/gates/**` needs an owner ASK with a patch, an independent review and hosted CI** (as the earlier lazy-chunk gate change did, `11b05552`).

- `wxt.config.ts`: `manifest` becomes a function of `env.browser` (WXT 0.21.5 accepts `UserManifestFn`, `types.d.mts:180,1071`). `chrome` and `edge` return today's object byte for byte; any other browser **throws** until it has a profile, so no Firefox artifact can appear on 1.0 by accident.
- `src/gates/manifest-lint.ts`: a `TARGET_PROFILES` table `{permissions, hostPermissions, backgroundKey, war, allowBrowserSpecificSettings}`; only `chromium` exists on 1.0, holding today's constants (`:89-90`). An explicit WXT-browser to profile map (`chrome` and `edge` to `chromium`; Brave and Arc have no WXT target and consume the `chrome` build output, 12.8); the output directory comes from the WXT browser name (`.output/chrome-mv3`, `edge-mv3`), never from the profile id. The Chromium profile treats `background.scripts` as a shape error and `service_worker` as the only linted key (as today). The background-bundle lint becomes a shared helper so a later `scripts` profile reuses the same residue and eval rules, and `uncoveredScriptFiles` counts a `scripts` file as covered only when the profile allows `scripts`. Negative controls: chromium plus `scripts` is an error; `browser_specific_settings` on chromium is an error; an unknown browser is an error.
- `scripts/check-built.ts`: a `--browser` flag (default `chrome`).
- Acceptance: the Chromium `manifest.json`, content script and `lazy.js` are byte-identical to the pre-change build (golden test); all existing gate tests stay green.
- WXT 0.21.5 source facts (SRC, read in the installed `dist/`, **NOT_RUN on any Firefox or Safari build**):
  - Firefox and Safari default to MV2 (`internal/resolve-config.mjs:44`), so a `-b firefox` build is MV2 (`firefox-mv2`) unless `--mv3` is passed.
  - A Firefox MV3 build emits `background: {scripts: [...]}` only; every other MV3 browser, Safari included, gets `service_worker` (`internal/manifest.mjs:107-119`). A Safari Worker-host experiment therefore needs a manifest override.
  - WXT's own generated content-script CSS WARs omit `use_dynamic_url` on firefox and safari (`internal/manifest.mjs:287`). That does **not** touch our WAR, which is user-supplied and passed through unchanged (`wxt.config.ts:69`); the Firefox profile must drop `use_dynamic_url` itself, and `warErrors` (`manifest-lint.ts:63`) must accept that only under the Firefox profile.
  - WXT warns when `gecko.id` or `data_collection_permissions` is missing (`internal/manifest.mjs:58-59`).

### 12.6 Firefox analyzer host decision (PROPOSED; contingent on spike E1, which has not been run)

**Worker host preferred for Firefox, contingent on spike E1 (not yet run); iframe rejected (CSP).**

- **Iframe rejected.** The shipped CSP has `default-src 'none'` and no `frame-src` (C14), so an extension-page iframe is blocked unless the founder changes the CSP, a Level 2 decision. No reason to ask while a Worker may work.
- **Worker host preferred.** A dedicated Worker spawned by the event page, reusing the same engine and the same `new Worker("/pyWorker.js")`-style identity-bound construction pattern, no offscreen API needed. **That the production CSP admits a Worker is a SPEC INFERENCE, NOT_VERIFIED by any run:** CSP3 resolves a Worker's directive as the first of `worker-src`, `child-src`, `script-src` that the policy declares; this policy declares only `script-src 'self'`, which allows a same-extension script URL (`frame-src`, by contrast, has no declared fallback before `default-src 'none'`). Even the existing Chromium `new Worker("/pyWorker.js")` has never executed (`entrypoints/offscreen/main.ts:25-28`). If E1 shows the Worker is blocked under the exact production CSP, the Worker host also needs a CSP change (`worker-src 'self'`), which is Level 2.
- **Spike E1** (Firefox desktop, throwaway branch, never merged as product; needs a Firefox install and resource admission, an owner action): (1) the event page constructs the Worker under the exact production `EXTENSION_PAGES_CSP`; (2) the Worker survives in the event page through a job of at least 30 s (F3 below); (3) the nested `pyWorker`; (4) IndexedDB in the background context; (5) `chrome.runtime.sendMessage` returns a Promise; (6) the sender fields `validateSender` uses; (7) the `lazy.js` import without `use_dynamic_url`; (8) the MDN contradiction on event-page lifetime: MDN's introduction says a background page does not unload until all visible views and message ports are closed, while its "Background scripts" page says message ports cannot prevent an event page from shutting down, so E1 must measure whether an open port, a pending `sendMessage` reply and a running Worker each keep the event page alive. Results are labelled DESKTOP_REAL with the exact Firefox version.
- **If E1 fails** (no Worker host under the production CSP, or the event page cannot outlive a job): Firefox ships fail-closed with `no-host` and the UI abstains (decision 6, section 4). There is no silent fallback, and an iframe or CSP change goes to the founder as one Level 2 packet.
- The Worker host on 1.1 adds, when E1 passes: a `{kind: "worker"}` host choice probed by `typeof Worker === "function"` in the background context; a `LeaseSource` plus `recycle` with the semantics of `offscreenLifecycle.ts` (spawn on first acquire, terminate on zero leases or recycle, no timers); an `AnalyzerPort` over `postMessage` that accepts messages only from the Worker it owns; a Firefox-only entry mirroring `offscreen/main.ts`. A lint profile for that bundle equal to the offscreen profile, with exactly one literal nested Worker site.

### 12.7 Firefox and Safari facts (DOC fetched 2026-12-08 unless marked)

| # | Fact | Status | Source |
|---|---|---|---|
| F1 | Firefox does not support `background.service_worker` (bug 1573659). From Firefox 121, `scripts` starts even when `service_worker` is also present | KNOWN (DOC) | MDN `background` |
| F2 | `chrome.offscreen` on Firefox: Bugzilla 1807830 RESOLVED WONTFIX, last change 2025-05-27 | KNOWN (DOC) | Bugzilla REST |
| F3 | Event pages "unload after a few seconds of inactivity"; message ports cannot prevent shutdown; DOM timers do not survive idle; no number of seconds given. MDN is internally inconsistent here (its intro says a background page stays loaded while visible views and message ports are open; "Background scripts" says ports cannot prevent shutdown): spike E1 item (8). Whether a running Worker or a pending reply keeps the page alive through a long analysis | KNOWN as documented; the survival question is **NOT_VERIFIED** and is the central E1 question | MDN Background scripts |
| F4 | Background pages have `window` and the DOM APIs. Worker and IndexedDB support there is not stated | DOM KNOWN; Worker and IndexedDB NOT_VERIFIED | MDN Background scripts |
| F5 | `runtime.sendMessage` fires `onMessage` in every extension page except the sender's frame | KNOWN (DOC) | MDN sendMessage |
| F6 | Firefox messaging uses structured clone; Chrome and Safari use JSON by default | KNOWN (DOC) | MDN Chrome incompatibilities |
| F7 | Firefox WAR URLs are `moz-extension://<random UUID>`, changing per Firefox instance. `use_dynamic_url` is not supported. Whether that equals Chrome's per-session dynamic URL against fingerprinting | UUID behaviour KNOWN (DOC); equivalence NOT_VERIFIED, needs a security review (becomes Level 2 if weaker) | MDN |
| F8 | MV3 `gecko.id` is mandatory for signing; `data_collection_permissions` is required for new AMO submissions from 2025-11-03 | KNOWN (DOC) | MDN `browser_specific_settings` |
| F9 | Whether `chrome.runtime.sendMessage` returns a Promise in a Firefox content script (MDN promises Promises for `browser.*`; `chrome.*` is callback-based). The chunk uses the bare `chrome` form (`src/lazy/boot.ts:41-43`) | **NOT_VERIFIED.** If not, every Firefox lookup fails closed as `unavailable`; the fix is a protected-gate edit | MDN; SRC |
| F10 | Sender fields `validateSender` relies on (`frameId`, `tab`, `url`) on Firefox (`src/messages.ts:228-233`) | NOT_VERIFIED | SRC |
| F11 | Dynamic `import()` of `lazy.js` from a Firefox content script (`entrypoints/content.ts:24`) | NOT_VERIFIED | SRC |
| F12 | Navigation API in Firefox from 147 | carried from the earlier text, not re-read | section 3 C8 |
| S1 | Safari macOS can install an unpacked extension temporarily "without setting up an Xcode project"; it is removed after 24 h or on quit. Per Apple's text the menu path depends on the Safari version: **Develop > Allow Unsigned Extensions applies to Safari 16 and earlier; Settings > Developer (Add Temporary Extension, "Allow unsigned extensions") applies to Safari 17 and later.** Local Safari is 26.6.1 (observed), so the Settings > Developer path applies by Apple's text; the menu was not run. The Apple page was not re-fetched by the 2026-12-08 follow-up (the version split is taken from the independent review's reading of it) | KNOWN (DOC), version split carried from review | Apple "Running your Safari web extension" |
| S2 | An Xcode project is needed for iOS testing, app messaging and distribution; device testing needs the Apple Developer Program | KNOWN (DOC) | same |
| S3 | Safari supports `scripts` and `service_worker`; with both it uses `scripts` unless `preferred_environment` says otherwise | KNOWN (DOC) | MDN `background` |
| S4 | **WebKit bug 321513** (an offscreen web view for `browser.offscreen`): RESOLVED FIXED, commit 318996@main, modified 2026-08-11. This is a **trunk** fix; **which Safari release ships it is NOT_VERIFIED.** `runtime.getContexts` was NOT_FEASIBLE (webkit.org/b/294456, carried), so today's `hasDocument` (which calls `getContexts`, `offscreenLifecycle.ts:128`) would fail even if `offscreen` shipped | NOT_VERIFIED | WebKit bugzilla; section 3 |

A smoke or install result never makes a browser "supported". Support means a real installation plus the full CIB-104 gates and golden journeys on that exact browser, version and OS (CIB-152 acceptance; `docs/discovery/browser-support-tiers.md` D5, D6).

### 12.8 Scope and tier policy (CIB-66 amendment of 2026-12-07; capability boundaries per browser)

The amendment extends this ADR explicitly to Chromium-family desktop (Chrome, Edge, Brave, Arc), Firefox desktop, Safari macOS and mobile, and asks for the Tier 1/2/3 policy of CIB-105. **This ADR adopts that policy by reference** to `docs/discovery/browser-support-tiers.md` (section 2 tier table and its notes) and does not restate or change it. Its tier lines, quoted: "Tier 1, MVP1.0: Chromium desktop family: Chrome, Edge, Brave, Arc"; "Tier 1, MVP1.1: Safari macOS"; "Tier 1, MVP1.1: Firefox desktop"; "Tier 1, MVP1.2 candidate: Safari iOS/iPadOS, Firefox Android"; "Tier 2, MVP1.2 candidate: Edge Mobile, Vivaldi Android (experimental)"; "Tier 2, MVP3.0: Opera/GX, Vivaldi desktop, Zen"; "Tier 3, MVP3.0: Samsung Internet, Orion, future mobile extension ecosystems (experimental)"; Unsupported: "Chrome mobile, the native GitHub app". Tier is a quality bar, release slot is separate, and "a browser with only a smoke result is labelled "smoke-only, not supported"" (that document, note 2).

Runtime capability boundaries (what differs, evidence class, and the runtime consequence). Each row is a boundary this ADR records; a row with no recorded difference gets no adapter.

| Browser | Analyzer host | Background | Manifest and WAR | Status |
|---|---|---|---|---|
| Chrome, Edge | `offscreen` plus `runtime.getContexts` (shipped, `entrypoints/background.ts:27-31`) | `service_worker` | today's manifest; Edge is documented as code-compatible (tiers doc S10, DOC) | Chrome has prior evidence; Edge NOT_VERIFIED |
| Brave, Arc | Consume the `chrome` build and the `chromium` profile: no separate profile and no adapter. **How each installs the extension is NOT_VERIFIED** (no source read; the tiers doc records a 403 for Brave and no source for Arc); Chromium-based is common knowledge, not a cited fact | same | same | NOT_VERIFIED; per tiers doc D6, "smoke-only, not supported" until a real installation plus the CIB-104 gates |
| Firefox desktop | no `offscreen` (F2); Worker host preferred, contingent on E1 (12.6); else `no-host` | `background.scripts` event page (F1, F3) | no `use_dynamic_url` (F7); `gecko.id` and `data_collection_permissions` (F8) | Slot MVP1.1 (CIB-152); every runtime fact NOT_VERIFIED |
| Safari macOS | `offscreen` may ship (S4, NOT_VERIFIED); `getContexts` NOT_FEASIBLE (carried); else Worker from an event page, or `no-host`; unevaluated | `scripts` preferred (S3); WXT emits `service_worker` for Safari MV3 (12.5) | Xcode and a membership for packaging and distribution (S2), not purchased | Slot MVP1.1 (CIB-108); NOT_VERIFIED |
| Mobile (Safari iOS/iPadOS, Firefox Android) | Process kill and eviction risk (section 3 C7, risk 8); provider A bounded, B and C deferred (12.3) | event page or equivalent | permissions auto-granted on Android (carried) | Slot MVP1.2 candidate (CIB-60); NOT_VERIFIED; no touch source until CIB-69 |

Reversibility of each boundary is the section 3 and 12.2 column; "no speculative per-brand adapters or rewrite" is applied by 12.3.

### 12.9 Required amendments before ACCEPTED: applied 2026-12-08

1. **`no-index` and `not-covered`** are now `QueryOutcome.unresolved` reasons (section 5), distinct from the four ADR-0004 abstain reasons. Done in place.
2. **`unavailable` split from `refused`**: `QueryOutcome` has an `unavailable` kind with `UnavailableReason`; `refused` is policy, identity, integrity, bound or consent. Done in place; the shipped `LookupReply` already separated them (`src/lazy/lookup.ts:37`, the `ok: false` arm).
3. **`PartialReason`** is enumerated from the shipped code (section 5, with the file and line of each bound) and excludes `PyAbstainReason`. The TypeScript per-config partial reasons are free strings today: closing that set is the implementing task's work, not an unrecorded gap.
4. **`display`, never `binding`, reaches the page**: recorded in the Transport invariants. The `parseRequest` amendment (N5) is superseded and deferred: the shipped kind is `{kind: "shard", href, observed?}` and `ShardReply` carries `sha` and `path` for the page's own comparison, never a key (`src/messages.ts:122-127,138`).

### 12.10 Status

PROPOSED. This re-base is authored by the implementing agent and is **not an independent review and not self-accepted.** The Jira text of CIB-66, CIB-106 and CIB-152 was read live on 2026-12-08 (12.1). The reviewer should check: (a) each 12.2 reference against the cited line at `1db9c09c`; (b) the 12.3 scope cut against the live acceptance of CIB-66, CIB-106 and CIB-152; (c) the CIB-106 conflict in 12.1 (recommendation (a), a DEFER; the record now exists as Jira CIB-106 comment 32060, which is not an ADR choice and is not re-verified here), and 12.8 against the CIB-66 amendment of 2026-12-07; (d) the 12.6 claim labels. NOT_VERIFIED, unchanged from section 10 except as listed above: every Firefox, Safari and mobile runtime behaviour; the Worker admission by the production CSP; the Firefox event page lifetime; F9 to F11; the Safari release that ships WebKit 321513. NOT_RUN: no test, build, Firefox or Safari command was executed for this re-base (docs only).

### 12.11 Follow-up record (2026-12-08, CIB-66; docs only, after the first independent review said ACCEPT-READY: no)

Citations were re-read with `git show origin/mvp-1.0:<path>` at `49e20e75` (`git diff --stat 1db9c09c 49e20e75 -- apps/extension` is empty, so the `1db9c09c` references of section 12 hold at this head). Changes:

1. Section 5 and section 8 line citations refreshed in place and marked `[refreshed 2026-12-08]`: `IndexOutcome` `indexSnapshot.ts:157`; `SnapshotKey` `snapshot.ts:19-28`; `Refused` `swHandler.ts:36`; `ShardStore` `shardStore.ts:91-116` (shape now has optional options); `checkShard` `snapshot.ts:91`; store `factory` `shardStore.ts:86,210`; `lintOffscreen` `manifest-lint.ts:456-483`; `validateSender` `messages.ts:228-234`; `LookupReply` arms `lookup.ts:36-37`; closed-port comment `lookup.ts:40`; `DefShardRequest` `messages.ts:9`, `parseRequest` `:36`; `routeKey` `routeWatch.ts:16-18`; `IntentEvent` `intent.ts:9`. Section 4 has no line citations. Section 3 keeps its `d42bfd2` references and is superseded by 12.2.
2. Section 12 slips fixed: `OffscreenApi` is `offscreenLifecycle.ts:13-18`; the `ok: false` arm is `lookup.ts:37`; `background.ts:44` is the listener and `:53` is `runtimeId`; `validateSender` is `:228-234`.
3. CIB-106 DEFER owners now include CIB-53 (CIB-53 versus CIB-152 reconciliation flagged to the coordinator), and the DEFER is recorded on Jira CIB-106 comment 32060.
4. Amendments 1 to 4 in section 8 carry the literal `[amended 2026-12-08]` marker.
5. E1 gains item (8), the MDN event-page lifetime contradiction; S1 records Apple's Safari 16 versus 17 menu split.
6. The "append-only" claim for section 12 is corrected (see the notice and the first paragraph of section 12).

Status stays PROPOSED. This follow-up is authored by the implementing agent, is not an independent review, and does not accept the ADR.

## Status and review

PROPOSED (re-based 2026-12-08, section 12.10; follow-up 2026-12-08, section 12.11, after a first independent review said ACCEPT-READY: no; still not accepted, and the follow-up itself is not an independent review). Authored by the implementing agent; **not an independent review** and not self-accepted. ACCEPTED requires an independent review of: the section 3 evidence (each row checked against the cited line), the interface invariants, and that no adapter lacks an evidenced difference.

## Reference: founder packet B decisions (2026-12-03)
`../FOUNDER-DECISIONS-2026-12-03b.md` B2 approves true lazy byte delivery with conditions (relevant to adapter content delivery), B4 and B5 set the Firefox, Android, Safari and mobile scope, and B10 delegates adapter and index-provider abstraction choices to engineering with ADR records. This ADR's status is unchanged (PROPOSED); its content changed as recorded in section 12 and 12.11.

## 13. Spike E1 result: Firefox desktop event-page Worker host (2026-12-08, CIB-152; append-only; evidence, not an acceptance)

Evidence: `docs/engineering/evidence/CIB-152/firefox-e1-2026-12-08/` (README, harness, test extension source stored as `.txt`, trimmed logs). Disclosure (added after review): the (b) lifetime runs and the first (a) run used a Firefox pref that empties the base extension CSP; a paired quick re-run of (a), (c) to (g) with the DEFAULT base CSP gave the same PASS results (n = 1), while (b) was NOT re-run with the default base CSP (NOT_RUN). Checksum and MDN statements in the evidence README are author assertions, not re-verified by committed logs. Labels: DESKTOP_REAL = Firefox 161.0.1 (release, buildID 20261130185826) on macOS 15.7.9 x86_64, headless, throwaway profile, geckodriver 0.37.1, temporary add-on. A stand-in extension was used, not the product build and not the real engine. This section does not change the status of the ADR (PROPOSED) and does not edit sections 1 to 12.

**Results against the 12.6 spike E1 items**

| Item | Result |
|---|---|
| (1) Event page constructs a Worker under the exact production `EXTENSION_PAGES_CSP` | PASS, DESKTOP_REAL: `new Worker("/worker.js")` constructed and ran; 0 `securitypolicyviolation` events. The CSP3 inference in 12.6 (`script-src 'self'` admits a same-extension Worker) holds on Firefox 161. No `worker-src`, `child-src` or CSP change was needed, so the Worker host does not become a Level 2 decision on the CSP axis |
| (2) Worker survives a >= 30 s job | FAIL on its own: the event page is unloaded about 30 s after the last extension event or API call even with a running Worker (35 s and 65 s jobs). It survives only with a keep-alive, see below |
| (3) Nested Worker | PASS |
| (4) IndexedDB in the event page, Worker and nested Worker | PASS |
| (5) bare `chrome.runtime.sendMessage` returns a Promise in a content script | PASS (also inside an `import()`-ed module). F9 becomes KNOWN (Firefox 161); no B4 portability fix is indicated by this evidence |
| (6) Sender fields | PASS: `id`, `frameId` 0, `tab`, `url` (plus `origin`, `documentId`) are present for a content-script message. F10 becomes KNOWN for Firefox 161 |
| (7) `import()` of a web-accessible script without `use_dynamic_url` | PASS on an `http://127.0.0.1` fixture; NOT_RUN on github.com. F11 becomes KNOWN for the fixture case and stays NOT_VERIFIED for github.com |
| (8) MDN event-page lifetime contradiction | Measured. A pending `sendMessage` reply, an open `runtime.connect` port, a running Worker and Worker `postMessage` heartbeats each did NOT keep the event page alive (the reply rejected with "Could not establish connection. Receiving end does not exist." at about 30 s). A bounded extension API call from the event page every 10 s (`runtime.getPlatformInfo()`, no permission), a content-script `sendMessage` every 10 s and a content-script port message every 10 s each did (65 s job). This agrees with the MDN "Background scripts" page and contradicts the MDN introduction. F3 becomes KNOWN (single observations, n = 1 per scenario; intervals above 10 s not tried) |

**What this changes**

1. Worker host: viable on the CSP axis (no CSP change), conditionally viable on the lifetime axis. It is viable only if the host keeps the event page alive while a lease or job is active, with an event-page timer that makes an extension API call at an interval of at most 10 s (the only value tested) and stops at zero leases. This changes the 12.6 design ("no timers", `offscreenLifecycle.ts` semantics): the Firefox `workerLifecycle` needs a keep-alive that exists only while leases > 0. It must fail closed: if the event page is unloaded mid-job the Worker is destroyed, the in-flight request must resolve `unavailable`, and the next request re-spawns. The failure was observed for a pending reply (rejection); the product transport was NOT_RUN.
2. A page-side keep-alive (content-script ping) also works but ties analysis to an open tab; it is not recommended as the primary mechanism.
3. The iframe option stays rejected (CSP). The keep-alive is a Level 1 design input to B1/B2, not a new Level 2 item, unless it is judged to change a product guarantee.
4. Real-build gaps for the protected-gate edits (A3/B1) are listed in the evidence README: the documented `pnpm --filter @codebax/extension build -b firefox` builds Chromium and exits 0 (pnpm appends the flag to the last chained command); `chrome-mv3` is hard-coded in `check-built.ts`, `copyPyEngine.ts` and `thirdPartyNotices.ts`; WXT builds `firefox-mv2` unless `--mv3`; the MV3 Firefox manifest fails `uncoveredScriptFiles` for `background.js` (`background.scripts` is not linted); `permissions: ["offscreen"]`, the offscreen document and `use_dynamic_url: true` carry over; `browser_specific_settings` is not in `ALLOWED_TOP_LEVEL_KEYS`.

**Not established (NOT_RUN or NOT_VERIFIED)**: the real `pyWorker.js` and engine (WebAssembly, `importScripts`) in a Firefox Worker under this CSP; github.com page-CSP interaction with the content-script `import()`; ESR 153.8.0 and Firefox 121; a non-headless normal profile; intervals above 10 s and jobs above 65 s; memory and cold-start cost; the real extension's runtime on Firefox; F7 (`use_dynamic_url` security equivalence), F12 and the Safari rows are untouched. No "supported" claim for Firefox follows (tiers doc, section 2 note 2).

## 14. Firefox Worker analyzer host: design as implemented (2026-12-08, CIB-152 B2; append-only; not an acceptance)

This section records the implementation of the 12.6 Worker host after the section 13 evidence. It does not edit sections 1 to 13 and does not change the status of the ADR (PROPOSED).

**The "no timers" contradiction, recorded.** Section 12.6 specifies the Worker host's `LeaseSource` "with the semantics of `offscreenLifecycle.ts` (spawn on first acquire, terminate on zero leases or recycle, no timers)". Section 13 ("What this changes", item 1) states that this is not viable on Firefox 161: "It is viable only if the host keeps the event page alive while a lease or job is active, with an event-page timer that makes an extension API call at an interval of at most 10 s (the only value tested) and stops at zero leases. This changes the 12.6 design ("no timers", `offscreenLifecycle.ts` semantics): the Firefox `workerLifecycle` needs a keep-alive that exists only while leases > 0. It must fail closed: if the event page is unloaded mid-job the Worker is destroyed, the in-flight request must resolve `unavailable`, and the next request re-spawns." The implementation follows section 13, not the "no timers" clause of 12.6, for the Firefox host only; the Chromium offscreen lifecycle keeps "no timers" unchanged.

**Design (Level 1).**

- `src/analyzer/workerLifecycle.ts`: one dedicated Worker per event page, spawned by an injected `spawn` on the first `acquire`, terminated at zero leases, on `recycle` and on a Worker `error` or `messageerror`. A crash invalidates every lease and also stops the keep-alive, and both ways of ending the in-flight request fail closed: if the event page stays loaded, the client's timeout (default 120 s) and `forceRelease` answer `unavailable`; on Firefox the page is more likely unloaded first, because E1 measured an unload about 30 s after the last API call (section 13), which is shorter than that timeout, so the caller's pending reply rejects and the content script treats it as `unavailable`. Keep-alive: from the first lease to the last release, one interval timer calls `keepAlive.ping` (production: `runtime.getPlatformInfo()`, no permission) immediately and then every `KEEP_ALIVE_INTERVAL_MS` = 10 000 ms. The timer is created before that first ping, so a ping that ends the lifecycle stops it. A configured interval is normalised: absent, non-finite or below 1 ms means the default 10 s; otherwise it is clamped to [1 s, 10 s]. No timer exists while no lease is held. Messages are forwarded only from the Worker the lifecycle spawned most recently.
- `src/analyzer/workerPort.ts` (event page) and `src/analyzer/workerScopePort.ts` (Worker): an `AnalyzerPort` over `postMessage`. Same protocol, same parsers on both directions, only validated copies are posted, no `wire` framing (structured clone). Sender identity is structural (a dedicated Worker has one channel, to the page that constructed it): the event-page port attributes the owned Worker's messages to `{id: runtime.id, url: runtime.getURL("analyzerWorker.js")}`, the URL the client is given as its reply origin; the Worker-side port attributes the parent's messages to the fixed `PARENT_SENDER`, which the Worker entry passes to the handler as `runtimeId` and `swUrl` (a Firefox Worker has no `runtime` API).
- `src/analyzer/workerWiring.ts`: `createWorkerSwAnalyzer`, the same lazy composition as the offscreen branch of `swWiring.ts` (the same `createAnalyzerClient`, so the same single job slot, timeouts, verdict parsing and abstention; the same `createAnalysis`), in its own module so that the Chromium background bundle does not change.
- Selection by build target, not by run-time probing: the background entry chooses `createWorkerSwAnalyzer` under WXT's build-time `import.meta.env.FIREFOX` and the unchanged `selectAnalyzerHost` path otherwise; a Firefox-only (`include: ["firefox"]`) Worker entry `entrypoints/analyzerWorker.ts` mirrors `entrypoints/offscreen/main.ts` with the port swapped.

**Delivery split.** The modules above, with unit tests over fakes, need no protected edit. Wiring them into the build does: `src/gates/py-worker-site.test.ts` pins exactly one `Worker` reference in all shipped sources (the offscreen entry), `src/gates/boundaries.ts` must put the new Worker entry in the analyzer zone (it reaches `src/indexer/ts`), and `uncoveredScriptFiles` in `src/gates/manifest-lint.ts` must cover `analyzerWorker.js` for the firefox profile only, with the offscreen lint profile applied to it (replacing the `analyzer host bundle lint (firefox): NOT_RUN` line). The wiring therefore ships together with those gate additions, not before them.

**Not established here**: any Firefox runtime result for this code (the real-Firefox harness records its own labels); the keep-alive during the snapshot download, which runs before the analyzer lease is taken (NOT_VERIFIED); intervals above 10 s and jobs above 65 s (NOT_RUN in section 13). No "supported" claim for Firefox follows.

## 15. B2 real-Firefox result (2026-12-08, CIB-152; append-only; evidence, not an acceptance)

Evidence: `docs/engineering/evidence/CIB-152/firefox-b2-2026-12-08/` (harness `tools/firefox-e2e/`). DESKTOP_REAL, Firefox 161.0.1 headless on macOS, n = 1 per mode. The real built `analyzerWorker.js` was run from a harness event page that applies the section 14 keep-alive policy. In both modes, the DEFAULT base CSP and the emptied base CSP:
- real TypeScript analyses completed in the event-page Worker under the production CSP;
- there were no CSP violations;
- a 65 s job with the keep-alive finished in the same event page;
- the same job without it was unloaded (the control).

The product's own `background.js` flow (github.com, the snapshot download, storage), Python with the locked engine, longer jobs and other intervals are NOT_RUN. No "supported" claim follows.

Limit of the gate (recorded after the #338 review): `backgroundWorkerErrors` matches the one allowed `new Worker("/analyzerWorker.js")` site by a regular expression on minified text. A comment or string holding that text counts as the site, and an obfuscated construction (`new (self["Wor"+"ker"])(u)`) is not detected. It is a lint, not a security control; comment stripping was not added because it is not safe on minified output.

## 16. Evidence update and criteria status (2026-12-10, CIB-66; append-only; docs only; evidence, not an acceptance)

Base `origin/mvp-1.1` `c62b83e3`. Status stays **PROPOSED**. Acceptance of this ADR is open founder item 8 (owner decision record, 2026-12-08), and the founder's 2026-12-10 consolidated decision did not mention ADR-0008, so nothing here accepts it. This section records only facts verified at the cited artifact.

### 16.1 New evidence since section 15

| Item | Fact | Source | Label |
|---|---|---|---|
| Capability probe, stock Firefox 161.0.1 (macOS 15.7.9, geckodriver 0.37.1) | All four CSP variants produced schema-valid reports. `navigation.api` SUPPORTED (Playwright Firefox 144 reported UNSUPPORTED, consistent with C8 and the Firefox 147 floor); `opfs.root` and `opfs.sync_access_handle` SUPPORTED; `perf.longtask` and `perf.measure_memory` UNSUPPORTED. | PR #451; `docs/engineering/evidence/CIB-63/ff161-webkit-2026-12-10/` (`firefox-161.0.1-2026-12-09.json`, `provenance.json`, `README.md`) | DESKTOP_REAL, web page only |
| Capability probe, Playwright WebKit 26.0 | All four variants schema-valid. `opfs.root` and `opfs.sync_access_handle` ERROR in every variant (inconclusive for Safari, may be a Playwright context property); `idle.requestidlecallback` UNSUPPORTED. Not Safari, not iOS. | same directory, `webkit-2026-12-09.json` | DESKTOP_EMULATION |
| Product `background.js` on Firefox 161.0.1 against a synthetic index | Default 30 s timeout: 300 files over a 65 s download, completed, n = 3 PASS; hold survived a 15 s idle timeout (300 files over a 40 s download), n = 3 PASS; with a 5 s timeout (40 files over a 20 s download) the download was cut by the unload (FAIL by design, hold ping is 10 s) and a fresh `index` recovered, n = 3. The unload itself is inferred from `unknown`, NOT_VERIFIED. | PR #454; `docs/engineering/evidence/CIB-152/product-background-real-index-2026-12-10/README.md` | DESKTOP_REAL, headless, n = 1 browser version |

Effect on section 10 NOT_VERIFIED: the Firefox event-page lifetime claim now has scoped DESKTOP_REAL evidence at the default timeout (the CIB-152 README above); Worker admission by the production CSP is covered by section 15. Still NOT_RUN or NOT_VERIFIED: Safari (any), Firefox Android, any phone, simulator or emulator, extension-context storage, eviction and suspension, github.com, ESR and non-headless Firefox, Python with the locked engine in a Firefox Worker, longer jobs.

### 16.2 Jira acceptance of CIB-66 (read live 2026-12-10) against this ADR

| Criterion | Status |
|---|---|
| ADR merged | PASS as a PROPOSED document: #318 and #319 merged (`git log` at `c62b83e3`: `49e20e75`, `5c23caf9`); #320 (`97fb177a`) implemented the host selection. Not merged as ACCEPTED: NOT_VERIFIED, founder item 8 open |
| List of current Chromium-specific decisions with reversibility rating | PASS as content (section 3 and 12.2 tables with a reversibility column). Line references were verified at `d42bfd2` and `1db9c09c`; re-verification at `c62b83e3` is NOT_RUN |
| No rewrite of working components without a recorded concrete limitation | PASS as text (section 12.3 scope cut, 12.8) |
| Initial content runtime stays tiny (no React per page, no analyzer per mobile tab) | Stated as decision driver 4 (section 2); size gates are tested elsewhere, not re-run here: NOT_RUN |
| Depends on CIB-61, CIB-62, CIB-63 | CIB-63 desktop probe slices PASS (PRs #357, #451; Chrome 158 report, PR #674, `docs/engineering/evidence/CIB-63/chrome-158-2026-12-12/`, no new capability finding); device and lifecycle runs NOT_RUN. CIB-61 and CIB-62 owner GUI and device steps are NOT_RUN (BACKLOG-RECONCILIATION-2026-12-09 rows for those tickets: BLOCKED) |

The CIB-106 DEFER of Firefox and Safari artifacts (Jira CIB-106 comment 32060) is unchanged; it is not a decision of this section. Remaining before ACCEPTED: the founder item 8 decision (or delegated acceptance by the founder), an independent review of the section 3 and 12.2 line references at the then-current head, and the reviewer checks listed in 12.10.
