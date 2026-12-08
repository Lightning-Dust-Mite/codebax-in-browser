# ADR-0008: Browser capability and interaction adapters, and the index-provider seam (status: PROPOSED, CIB-66; an independent review precedes ACCEPTED; Level 1 routine architecture, no product guarantee changes; nothing here is measured on Firefox, Safari or a phone; re-based to `origin/mvp-1.0` on 2026-12-08, see section 12)

> **Re-base notice (2026-12-08, CIB-66).** Sections 1 to 11 below are the original text at `origin/main` `d42bfd2` and are kept for history, with four in-place amendments marked `[amended 2026-12-08]` (section 8, "Required amendments"). **Section 12 supersedes them where they differ:** it refreshes the section 3 evidence table against `origin/mvp-1.0` `1db9c09c`, applies the scope cut (the six-interface layer is reduced to a target profile plus analyzer-host selection), records the Firefox host choice, and records the live Jira acceptance criteria. Status stays PROPOSED.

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
  | { kind: "unresolved"; reason: "import-unresolved" | "dynamic" | "no-symbol" | "external" | "no-index" | "not-covered" } // abstain, ADR-0004; `no-index`/`not-covered` added 2026-12-08 (amendment 1), distinct from the four ADR-0004 abstain reasons
  | { kind: "unavailable"; reason: UnavailableReason } // [amended 2026-12-08, amendment 2] a capability or host is missing or died: no answer is possible, a retry may help
  | { kind: "refused"; reason: RefusalReason }; // policy, identity, integrity, bound or consent violation: a retry cannot help

/**
 * [amended 2026-12-08, amendment 2] Machine reason for `unavailable`; the shipped wire pattern is `/^[a-z][a-z0-9-]{0,39}$/`
 * (`src/sw/indexJobs.ts:44`, `src/lazy/indexClient.ts:130`). Closed union defined with the implementing task; it starts from the
 * existing `AnalysisUnavailableReason` (`src/analyzer/swAnalysis.ts:17`) plus `no-host` (section 12.4).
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

`SnapshotKeyLike` is the existing `SnapshotKey` (`src/snapshot.ts:11-21`); this ADR does not change it. `RefusalReason` is a closed string union defined with the implementing task; it extends the existing `Refused` (`src/swHandler.ts:22`) and `UnsupportedReason` (`src/lazy/domHit.ts:7`) sets, which stay authoritative. `PartialReason` is the set of **coverage gaps**: the existing file-skip reasons (`PyFileSkip`, `src/indexer/py/port.ts:115-129`) plus the bounds hit in `coverage.limits`. **[amended 2026-12-08, amendment 3, enumerated at `1db9c09c`]** Python bounds: `filesDropped`, `totalStepsExhausted`, `aborted` (`src/indexer/py/port.ts:151`). TypeScript bounds: `configsDropped`, `programsDropped`, `programsFailed`, `aborted`, `timedOut` (`src/indexer/ts/indexSnapshot.ts:120-127`); the TypeScript path has no per-file skip enum, its per-config partial reasons are free strings (`configs[].partialReasons`, `:118`), so the implementing task must close that set before it becomes a wire union. `PyAbstainReason` is explicitly NOT a partial reason: an abstained occurrence is a per-token `unresolved`, not a coverage gap.

**Build outcomes are a different vocabulary from query outcomes.** An analyzer job returns the EXISTING `IndexOutcome` (TypeScript: `src/indexer/ts/indexSnapshot.ts:66-70`) or `PyIndexOutcome` (`src/indexer/py/port.ts:155-159`), unchanged:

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

- **No network in the analyzer host.** The host has no `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, remote `importScripts` or dynamic remote `import()`; the existing build lint (`src/gates/manifest-lint.ts:160-176`) is the model and must be applied to EVERY host implementation (target-aware), plus a network-capture test per target. Snapshot bytes arrive by message from the fetcher context only.
- **Consent and bounds first.** A job starts only on user intent, within `PyLimits`/TypeScript limits (`src/indexer/py/port.ts:30-54`) and under the resource admission check; one heavy job per machine, deduped by snapshot key; the host is closed immediately after the job.
- **One engine.** `AnalyzerHost` runs the same `src/indexer/ts` and `PyEngine` code on every browser; a host that cannot run it returns `unavailable`, it does not substitute another engine.
- **Fail closed.** No host available means no index and an `unavailable`/abstain UI. It never means "run the analyzer in the page" (ADR-0002 decision 4) and never means "upload to a server".
- Default implementation `chromium-offscreen` wraps the existing offscreen document; `background-document` (Firefox event page) is written ONLY after the spike in task N2 shows it meets the idle/reclaim objectives or the shortfall is recorded for the founder.

### 5.3 SnapshotStore

```ts
// Mirrors the REAL ShardStore (src/store/shardStore.ts:65-91). This is a type extraction, not a new design.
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

Invariants: shards are immutable and keyed by the full snapshot key; `getShard` serves only a shard whose stored key equals the wanted key (`checkShard`, `src/snapshot.ts:83`); a half-written snapshot is invisible; quota failure degrades by serving from the network or abstaining; a schema bump deletes rather than misreads. The default implementation IS the existing IndexedDB store (no rewrite: `options.factory` is already the seam, `src/store/shardStore.ts:137`); an OPFS-backed implementation is justified only by a recorded IndexedDB failure on a target (Safari is the only candidate today, UNKNOWN).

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

Invariants: the sender is validated by one function (`src/messages.ts:41-45` today) on every browser; a closed port or killed worker maps to `unavailable`, never to an answer (`src/lazy/lookup.ts:19`); the `stale` decision is made in the service worker (or analyzer host), never in the page: the page never holds a snapshot key (`src/messages.ts:7-8` `DefShardRequest` carries only `href`, and `parseRequest` accepts only `{kind: "defShard", href}`), so the service worker compares the stored key against the key it resolved itself and returns `stale` or nothing. Returning a `binding` to the content script and comparing there is rejected (it would give the page a key to forge). Consequence: a new `lookup` message kind and a route-key change (ADR-0004 rule 4, `routeKey` in `src/routeWatch.ts:14-16` ignores the commit) need an amendment of `parseRequest` (task N5; **superseded 2026-12-08**: the shipped message kind is `{kind: "shard", href, observed?}`, `parseShardRequest` at `src/messages.ts:138`, and no `lookup` kind exists, so this amendment is deferred with the Transport rewrite, section 12.3), with its own negative tests; the mechanism (JSON-safe encoding, port with transfer, `storage.local` read) is one per target and is chosen by measurement, not assumption; a keep-alive hack is never an implementation.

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

Invariants: non-hijacking (a tap or click on a link, selection or ordinary scroll is never consumed unless the action sheet was explicitly requested); the source is selected from `HostCapabilities.input` at attach time; the bootstrap carries only the cheap capability check; the touch source counts against the initial bytes until a true lazy-delivery mechanism exists (section 2 caveat; open decision 8); no per-page React; an unsupported input mode means the page is left untouched. `InteractionEvent` deliberately avoids the name `IntentEvent`, which already exists as a DOM-event shape at `src/intent.ts:8`. UX timers (for example a long-press delay or a tooltip delay) are allowed only as armed-by-gesture timers that are cleared on release or navigation; they are not idle timers. **Known gap:** this interface cannot yet express Navigate mode, the chip, tooltips or chords; it covers only intent and activation, and it must be reconciled with the interaction design in #93 before CIB-69 builds on it. The semantic action sheet and the bottom-sheet results belong to CIB-69/CIB-70 and consume `QueryOutcome`; this ADR fixes only the seam.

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

> Applied 2026-12-08: see section 12.8. The four items below are kept as originally written.

1. `QueryOutcome` and `IndexProvider.shard` reasons: add `no-index` and `not-covered` (provider A on a large repository) as `unresolved` reasons visible to the UI mapping, distinct from the ADR-0004 abstain reasons (`import-unresolved`, `dynamic`, `no-symbol`, `external`).
2. Split `unavailable` from `refused`: `unavailable` = a capability or host is missing or died (no answer is possible; retry may help); `refused` = policy, identity, integrity, bound or consent violation (a retry cannot help). Today `Transport.lookup` and `LookupReply` (`src/lazy/lookup.ts:14-16`) already separate them; `QueryOutcome` must expose the split instead of folding `unavailable` into `refused`.
3. Fix the `PartialReason` set: the existing file-skip reasons plus `coverage.limits` bounds (section 5), explicitly excluding `PyAbstainReason`; enumerate the TypeScript equivalents when N3 lands.
4. Record that the page-facing reply carries `display`, never `binding` (section 5 and Transport invariants), and amend `parseRequest`/the message kinds accordingly (N5).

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

## Status and review

PROPOSED (re-based 2026-12-08, section 12.9: still not independently reviewed, still not accepted). Authored by the implementing agent; **not an independent review** and not self-accepted. ACCEPTED requires an independent review of: the section 3 evidence (each row checked against the cited line), the interface invariants, and that no adapter lacks an evidenced difference.

## Reference: founder packet B decisions (2026-12-03)
`../FOUNDER-DECISIONS-2026-12-03b.md` B2 approves true lazy byte delivery with conditions (relevant to adapter content delivery), B4 and B5 set the Firefox, Android, Safari and mobile scope, and B10 delegates adapter and index-provider abstraction choices to engineering with ADR records. This ADR's status and content are unchanged.
