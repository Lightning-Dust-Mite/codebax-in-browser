# ADR-0007: Shard store (status: PROPOSED; implemented in `apps/extension/src/store/` for CIB-30, not wired to any entrypoint; numeric defaults are PROVISIONAL; nothing here is measured in Chromium)

Founder decision 2026-12-03: routine storage details (layout, IndexedDB, transport, eviction, serialization) are delegated; the non-negotiables are idle incremental memory <= 30 MiB per tab, no idle polling, no telemetry, local-first, immutable snapshot-keyed shards, cancellation and resource release, user delete (all and per repository), quota-aware LRU eviction with graceful degradation, documented limits, no unsolicited indexing.

## 1. Layout
One IndexedDB database `codebax-shards`, schema version `DB_VERSION` (1), two object stores:
- `manifests`, keyPath `id` = `keyString(SnapshotKey)` (snapshot.ts: host, repoId, sha, configFingerprint, analyzer id/version, schemaVersion, length-prefixed), index `byRepo` on `repoId`. One record per snapshot: `key`, `state` (`writing` | `complete`), total `bytes`, `shardCount`, `createdAt`, `lastUsed`, and `completeness` (`complete` | `partial`; a record without the field is `complete`; see the addendum of 2026-12-07).
- `shards`, keyPath `[id, name]`: raw bytes of one shard (`name` is the caller's shard name, e.g. a file path; CBXS bytes from defShard.ts are opaque to the store). Bytes are copied to an exactly sized buffer before storing.

A snapshot is the unit of storage, eviction and deletion. Shards are immutable: putting a key that is already `complete` is a no-op (it only refreshes `lastUsed`). (The one exception is a complete put over a partial entry; see the addendum of 2026-12-07.)

## 2. Transactions and visibility
1. `put`: transaction 1 writes all shards and a `writing` manifest (atomic: all or nothing). Transaction 2 rewrites the manifest as `complete`, the completion marker, LAST. Readers answer only from `complete` records, so a half-written snapshot is invisible. (`complete` here is the crash marker `state`. A `complete` record whose `completeness` is `partial` is visible only to a caller that opts in; see the addendum of 2026-12-07.) If transaction 2 fails the snapshot is deleted (best effort); a `writing` record older than `STALE_WRITE_MS` (10 min, PROVISIONAL) is swept, with its shards, when the store is opened.
2. `get`: one readwrite transaction reads the manifest, requires `complete` and `checkShard(wanted, record.key).ok`, reads the shard and rewrites only the manifest with a new `lastUsed` (LRU touch; the shard is never rewritten). A stale or foreign key is a miss; a record whose stored key disagrees with its id is `refused`.
3. All mutations (put, evict, delete) are serialised through one in-process queue so concurrent callers cannot double-evict or race the accounting. Reads are not queued; IndexedDB transactions keep them consistent.
4. The store is a single-writer design: one context (the service worker or the offscreen document, see NOT_VERIFIED) should own it. Two writers stay consistent per transaction but their in-use pins and queues are not shared.

## 3. Eviction, quota, deletion
- Pure policy in `policy.ts` (`evictionPlan`, `totalBytes`, `bytesByRepository`): whole snapshots, least recently used first (ties by id), stopping as soon as the budget is met, never a snapshot in use. A put first plans eviction to `budget - size`, sparing the new key and in-use snapshots; if only in-use snapshots stand in the way the put fails as `over-budget`.
- In use is an in-memory pin (`markInUse` returns a release function); it is lost when the worker restarts, so a caller that needs protection across a restart must re-pin on wake.
- Quota: a `QuotaExceededError` thrown by a write (tested: thrown synchronously from `put`; an asynchronous request or commit failure takes the same code path but is NOT_VERIFIED against real IndexedDB) rolls that transaction back, evicts least recently used snapshots to free at least the size of the new snapshot, and retries ONCE. A second failure, or nothing left to evict, returns `{ ok: false, reason: "quota" }`. Eviction is committed before the write, so a put that fails may already have evicted snapshots (they are gone, by design: they were the least recently used); no snapshot or manifest is ever left half-written or corrupted, and snapshots that were not evicted stay readable. The caller degrades by serving from the network or abstaining.
- Reads: the shard is read in a read-only transaction; the `lastUsed` touch is a separate best-effort transaction, so a failed touch (for example quota) never fails the read.
- User delete: `deleteSnapshot`, `deleteRepository(repoId)` (all snapshots of that numeric repository id) and `deleteAll`. Delete wins over in-use. Each removes manifest and shards in one transaction.
- Pointer (CIB-33, see `0011-options-page-index-management.md`): the options page now exposes list, clear one repository and clear all to the user, opening the store directly from the extension origin.
- Schema change: a version bump deletes every old object store in the upgrade and recreates them empty, so old data is unreadable and removed rather than misread. A database written by a NEWER version is deleted and recreated. `schemaVersion` inside the key already refuses shards of another format; the DB version is the second, physical, line of defence.

## 4. Limits (all PROVISIONAL until measured)
- `DEFAULT_BUDGET_BYTES` = 256 MiB aggregate shard bytes, configurable per store. Justification, arithmetic only: ADR-0006 estimates about 0.7 MB definitions plus about 0.4 to 0.7 MB references per 25k LOC (about 1 to 2 MB per mid-size snapshot with hover unmeasured), so 256 MiB holds on the order of 100 such snapshots or a few 500k-LOC ones. It is disk, not memory. The number is a default for the founder packet (CIB-33), not a requirement.
- Accounting counts shard payload bytes only; IndexedDB and key overhead and LevelDB compaction slack are not counted, so on-disk use is larger than reported.
- No per-snapshot or per-repository cap beyond the aggregate: a single snapshot larger than the budget is refused (`too-large`).
- Memory: a `get` returns one shard as one `Uint8Array` that the caller owns and must drop; the store keeps no cache and no timer, so its idle footprint is the open database handle. Per-tab attribution against the 30 MiB budget is NOT_VERIFIED.
- No `storage` or `unlimitedStorage` permission is used or needed. Without `unlimitedStorage` the origin quota applies (a browser-decided fraction of disk); the store treats it as unknown and relies on the quota path above.

## 5. Transport (not implemented here)
The content script must not import the store (content-script size gate, and ADR-0002 decision 2 wants the current shard in memory before the click). The intended path is: the service worker or offscreen document owns the store; the content script asks over `runtime` messaging for the current file's shard on idle or hover intent. `chrome.runtime` messages are JSON-serialised in Chromium, so a `Uint8Array` would need base64 or a number array, or a port with a transferable path; the cost of each is NOT_VERIFIED and is the subject of V3 in ADR-0002. CIB-30 stores and serves bytes; wiring is a later ticket.

## Addendum (2026-12-04, ADR-0013): displayed-snapshot identity
The store key is unchanged. A shard is served for a request only when the key commit X equals the page-observed commit H (and the fresh branch tip T, or the SHA-URL commit); H comes from the page and is untrusted, so it can only make the lookup refuse (`stale`, `identity-unverifiable`), never choose X. The reply carries `sha`. See ADR-0013 sections 3 and 4. NOT_VERIFIED: nothing is implemented.

## Addendum (2026-12-07, CIB-89): explicitly marked partial indexes (status: PROPOSED; nothing here is implemented; docs first, code follows in later PRs; every behaviour is NOT_VERIFIED)
Founder decision record: Option B approved by the founder on 2026-12-07 (campaign decision record D-PI1, kept outside this repository). Founder decision 2026-12-07, Option B: support explicitly marked partial indexes. This addendum fixes the STORE and WIRE contract and the invariants. It does not decide whether any hit may be served from a partial entry; that is the open serving policy below.

Requirements carried from the decision: a partial index never masquerades as complete; the exact repository, commit, analyzer and configuration identity is preserved; wrong-commit prevention (ADR-0013) is unchanged; only results whose correctness can be reliably established are served; missing compiler configuration never silently produces guessed definitions; the indexer abstains when configuration uncertainty affects semantic correctness; a partial usages result is clearly marked; a miss in a partial index is never a definitive absence; Gate B precision and recall requirements stand (ADR-0005); resource quotas, cancellation, lifecycle and privacy requirements stand.

### A1. Record and key
- A partial build is stored under its normal `SnapshotKey` (identity, including `configFingerprint`, is preserved exactly) with `completeness: "partial"` on the manifest record. A record without the field is `complete`, so every legacy record keeps its meaning. `state` stays the crash marker (`writing` | `complete`; A9 discusses a downgrade guard that may change what it carries for a partial record); `completeness` says what the build covers and is written in the same transaction 1 as the `writing` manifest, so a completeness flag can never be missing on a record that readers can see.
- No `DB_VERSION` bump. No separate key. Rationale for not using a separate key (for example a `partial` analyzer id): `sw/shardQuery.ts` `exactSnapshot` matches `repoId`, `sha`, analyzer and `schemaVersion` (not the fingerprint) and answers `unindexed` when more than one entry matches, so two keys for one commit would turn into `unindexed`. Partiality is a fact about the whole snapshot, not a per-shard flag, so the CBXS/CBXR layouts are unchanged.
- Serving tag (ADR-0016 section 6.4, CIB-96): a partial record may also carry `serving: 1`, valid only with state `partial` (`isManifest` rejects it otherwise), written at publication and only for an eligible build. Rank complete 2 > partial tagged 1 > partial untagged 0; an intact entry satisfies a put only if its rank is at least the put's, re-checked inside transaction 1. Same-rank puts are a no-op. No `DB_VERSION` bump. Untagged entries written by the first partial-index build are never served and are replaced only by a re-index.
- Metadata stored: the flag and the tag. The wire carries only the three-value `PartialReason` (`input-incomplete` | `index-partial` | `files-skipped`, `analyzer/protocol.ts`); raw `partialReasons` strings can embed repository text and are not stored.

### A2. Dedup (monotonic) rule
Completeness only moves from `partial` to `complete`, never back.
- A partial put never replaces an intact `complete` entry for the same key: it is a no-op that refreshes `lastUsed`.
- A partial put over an existing partial entry is a no-op (shards are immutable).
- The rule is enforced in the mutation queue AND re-checked inside transaction 1: the residue delete of `deleteSnapshotIn` there is unconditional today, so transaction 1 must read the existing manifest first and abort without deleting when the put is partial and the existing record is `complete`. Checking only in the queue would leave a window for a second handle on the same database (the options page).
- A `complete` put over a partial entry replaces it, through the existing residue path (`deleteSnapshotIn` removes the old shards before the new ones are written; ADR-0007 section 2), then is a normal complete record.

### A3. Visibility
- Every reader excludes partial entries unless the caller passes an explicit opt-in (`acceptPartial` for reads, `includePartial` for listings and lookups by identity). The default is fail-closed: code that does not know about partial entries sees none.
- Options page opt-in: `options/view.ts` `list()` and the usage total (`totalBytes()`) use `includePartial`, so partial entries are visible and counted in the user's list and usage, labelled with a `· partial` suffix. `deleteRepository`, `deleteAll` and `deleteSnapshot` already act on every record and are unaffected.
- `exactSnapshot` without opt-in sees only complete entries. With opt-in the single-match rule becomes: a complete match wins; a partial entry is considered only when no complete match exists; several matches of the same completeness remain `unindexed`. This keeps a complete and a partial entry for one commit with different fingerprints (the match ignores the fingerprint) from turning into `unindexed`.
- `decodedCache` and `refMemo` never hold completeness. It is re-read from the manifest on each request, so a cached decode can never outlive a replacement of a partial entry by a complete one, or the reverse.

### A4. Eviction, quota, deletion
A partial entry is the same content class as a complete one (DATA-RETENTION section 2: positions and paths, no source text). It shares the one byte budget, LRU eviction, the `lastUsed` touch, `deleteSnapshot`, `deleteRepository` and `deleteAll`; there is no new cap and no new quota. If A9 stores a partial record under a distinct `state`, then `completeEntries()` (which filters `state === "complete"`), `totalBytes()`, the `putOnce` eviction plan, `evictTo` and the LRU touch (`store/shardStore.ts`) MUST include that state, otherwise partial bytes would escape the budget. Accepted consequence: an older build cannot account for, evict or sweep such records (orphan-bytes drift) and can only overwrite them by a complete put of the same key. Whole-snapshot eviction, the in-use pin and `over-budget`/`too-large` refusals apply unchanged.

### A5. Publish path
`analyzer/analysisCache.ts` and `indexer/ts/analyzerHost.ts` `cacheVerdict` are mirrored copies and must change together in the same PR. Only a TypeScript/JavaScript partial verdict may publish as partial. Python stays not cacheable when partial (ADR-0010, ADR-0012 section 5a). A `cancelled` or `unavailable` verdict never publishes. Cancellation, lifecycle and the caps of `docs/engineering/SNAPSHOT-CAPS.md` apply before publish exactly as for a complete build.

### A6. Query and wire path
- The wire reserves a new status value `partial` for a reply that serves a hit from a partial entry. A client that predates it fails closed: the strict reply parser (`parseShardReply`) refuses an unknown status and the caller maps that to `unavailable`. Under the default policy (A8) the status `partial` is NEVER emitted: the reply from a partial entry is `incomplete`. Only an entry carrying the current `serving` tag (A1) may ever be served as `partial`, and only behind the build-time switch `SERVE_PARTIAL_TIER_A` (`analyzer/swWiring.ts`, read by `sw/shardQuery.ts`; off in release builds; ADR-0016 section 6.4).
- A file with no shard in a partial entry replies `incomplete`, never `unindexed` and never "not found": the miss proves nothing.
- For usages (ADR-0012 section 5a), fail-closed under the default policy: usages from a partial snapshot are `unknown` with NO rows, the same as definitions (rows shown with `partial` would be results whose correctness is not established). The `partial` usages state with rows is reserved for what ADR-0016 may later permit. "No usages found" (`none`) is never shown from a partial entry.

### A7. Invariants (testable)
1. A partial entry can never be served or published as complete.
2. No hit is served from a partial entry unless the serving policy (below) proves its correctness; until that policy is accepted, none is.
3. A miss in a partial entry is never a definitive absence.
4. Under the default policy a usages result from a partial snapshot is `unknown` with no rows; a result marked `partial` exists only if ADR-0016 permits it.
5. Partial entries obey every quota, cancellation, lifecycle and privacy rule that complete entries obey.

### A8. Serving policy for hits from partial indexes: pending ADR-0016 (experiment)
**PENDING. Not decided here.** The founder's rule is to abstain when configuration uncertainty affects semantic correctness and to serve only what can be reliably established. Whether, and for which missing configuration, a hit may be served is the subject of ADR-0016 (an experiment on data-only resolution of external tsconfig bases). The architect's proposal that every result from a partial entry is itself partial is NOT adopted, because it would still show guessed definitions.

Update: ADR-0016 is now ACCEPTED-WITH-CONDITIONS and defines the serving policy (Tier A hits labelled partial, Tier B abstains), but it takes effect only after its release conditions (section 6.2) hold. Until then the default below stays in force.

Implementation note (CIB-96): the eligibility pass and the store tag exist (ADR-0016 section 6.4) and the service-worker reader (`sw/shardQuery.ts`, commit `a0c0f11`) serves a tagged Tier A shard as `partial` only when the build switch `SERVE_PARTIAL_TIER_A` is on (developer-preview builds; off by default); accuracy NOT_VERIFIED.

Default until those conditions hold (M4, abstain-only): partial entries are stored and flagged, navigation hits are NOT served from them, and the reader replies `incomplete` (abstain). Find Usages is `unknown` with no rows per A6.

### A9. Downgrade and offering
- Downgrade (CONTRADICTION with the design basis that "an older build ignores partial records"): it does not, as the store stands. `isManifest` (`store/shardStore.ts`) validates only the known fields and accepts extra ones, and `get` requires only `state === "complete"`. With no `DB_VERSION` bump (a bump would delete every stored snapshot, section 3 "Schema change"), an older build opened over a store that holds a partial record would read it as complete and could serve it, violating A7.1. The wire-level fail-closed parser (A6) protects only clients of a NEW service worker. Therefore the implementing slice must add a physical guard that an older reader refuses, and prove it with a test that runs the OLD `isManifest`/`get` logic against a partial record. Candidate guard (to be decided in that slice, not here): write a partial record with a `state` value the old validator rejects, so that an older build treats it as a miss; this keeps `completeness` as the explicit flag and changes only what `state` carries for partial records. Until that guard exists and is tested, no partial record may be written by a shipped build. NOT_VERIFIED.
- Offering: do not re-offer "Index this version" for a snapshot whose partial entry exists and whose partiality would reproduce identically (same identity and the same missing configuration). A re-offer is allowed when the identity differs (new commit, new analyzer version, changed configuration fingerprint) or when a newer analyzer or ADR-0016 mechanism could change the outcome.

### A10. Not in this change
No code, no schema change, no UI text. NOT_VERIFIED: every behaviour above.

Update 2026-12-08: the sentence above scopes the documentation change that added this addendum. Code has followed (the partial manifest and the default `incomplete` reply, the serving tag, the switch and the `partial` reply in `sw/shardQuery.ts`). The hosted fixture run records the stored partial entry and the `incomplete` reply and click as PASS (`docs/engineering/HOSTED-CHROME-E2E.md`); browser behaviour on live github.com stays NOT_VERIFIED.

## Addendum (2026-12-08, CIB-42): user-configurable cache limit (status: implemented in `store/budgetSetting.ts`, `store/configuredStore.ts` and the options page; unit-tested with fake IndexedDB only; every browser behaviour is NOT_VERIFIED)
- The aggregate budget of section 4 is a user setting. It is stored in its own IndexedDB database `codebax-settings` (one object store, one key), not in the shard database: a schema bump of `codebax-shards` wipes every index, and the `storage` permission is not requested. Both the service worker and the options page can read it.
- Bounds (PROVISIONAL): 16 MiB to 4096 MiB, whole bytes. Typed input is refused outside them, never clamped. A stored value that is not a valid budget reads as `DEFAULT_BUDGET_BYTES`; so does an unopenable settings database (the store must still open).
- Every writer opens the shard store through `openConfiguredShardStore` (service worker and Firefox event page), so a saved limit bounds the next put and its LRU eviction. Existing snapshots are not trimmed by the service worker on open; only the options page trims: saving or resetting the limit there runs `evictTo(limit)` at once, so a lowered limit takes effect immediately and the displayed usage meter uses the new denominator.
- The options page already shows usage (total and percentage of the limit, per repository, per snapshot) and user delete (all, per repository); this adds the limit field with Save and Reset.
- Already covered before this change (section 2 and 3, shardStore tests): a put interrupted before its completion marker is invisible and swept after `STALE_WRITE_MS`; `QuotaExceededError` evicts and retries once; nothing partial is ever served.
- NOT_VERIFIED / not in this change: real-Chromium behaviour of the settings database and of the page; kill-at-every-phase tests against real SW termination, offscreen close and browser kill; the 100-navigation memory-growth and 30 s release checks (CIB-20 harness); cancel acknowledgement <= 250 ms (not assessed here); persisted analysis checkpoints for resuming a half-finished index (an interrupted index restarts cleanly from nothing; resume is not implemented); an override of the limit by the browser's own origin quota.

## NOT_VERIFIED
- Real Chromium IndexedDB behaviour: actual quota size, when `QuotaExceededError` surfaces (request, transaction or commit), eviction by the browser itself under storage pressure (the origin is "best effort" without persistence and the whole database may vanish: the store tolerates this because a missing snapshot is a miss, but it is not exercised), and behaviour in incognito. Tests use `fake-indexeddb` 6.2.8, which has no quota; quota is simulated by making `put` throw `QuotaExceededError`.
- Whether the offscreen document can use IndexedDB under the `chrome.runtime`-only constraint of ADR-0006 open question 6; and whether the service worker or the offscreen document should own the store (a service worker can use IndexedDB, but cold-start cost on the click path is unmeasured).
- Memory attribution: IndexedDB memory is accounted in the browser process, not the tab; the 30 MiB per-tab aggregate cannot be shown from this store alone (V5).
- Multi-context writers (two extension contexts opening the same database) and the 10-minute stale-write window under real timing.
- Read latency (ADR-0002 notes p95 0.2 ms for a lookup in a spike; this store's readwrite touch on every read is unmeasured in Chromium).
- Performance of `list()` and `evictTo` with thousands of snapshots (manifests are read whole; fine for hundreds).

## Open design questions
1. Budget default and whether the user sets it (options UI is out of scope here).
2. Should an unsolicited eviction be reported to the user (a visible "cache cleared" state), or stay silent?
3. Store owner: service worker versus offscreen document (see NOT_VERIFIED).
4. Persistence request (`navigator.storage.persist()`) to resist browser-initiated eviction: not used; needs a decision since it changes the storage guarantee.
