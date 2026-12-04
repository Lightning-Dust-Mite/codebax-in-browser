# ADR-0007: Shard store (status: PROPOSED; implemented in `apps/extension/src/store/` for CIB-30, not wired to any entrypoint; numeric defaults are PROVISIONAL; nothing here is measured in Chromium)

Founder decision 2026-12-03: routine storage details (layout, IndexedDB, transport, eviction, serialization) are delegated; the non-negotiables are idle incremental memory <= 30 MiB per tab, no idle polling, no telemetry, local-first, immutable snapshot-keyed shards, cancellation and resource release, user delete (all and per repository), quota-aware LRU eviction with graceful degradation, documented limits, no unsolicited indexing.

## 1. Layout
One IndexedDB database `codebax-shards`, schema version `DB_VERSION` (1), two object stores:
- `manifests`, keyPath `id` = `keyString(SnapshotKey)` (snapshot.ts: host, repoId, sha, configFingerprint, analyzer id/version, schemaVersion, length-prefixed), index `byRepo` on `repoId`. One record per snapshot: `key`, `state` (`writing` | `complete`), total `bytes`, `shardCount`, `createdAt`, `lastUsed`.
- `shards`, keyPath `[id, name]`: raw bytes of one shard (`name` is the caller's shard name, e.g. a file path; CBXS bytes from defShard.ts are opaque to the store). Bytes are copied to an exactly sized buffer before storing.

A snapshot is the unit of storage, eviction and deletion. Shards are immutable: putting a key that is already `complete` is a no-op (it only refreshes `lastUsed`).

## 2. Transactions and visibility
1. `put`: transaction 1 writes all shards and a `writing` manifest (atomic: all or nothing). Transaction 2 rewrites the manifest as `complete`, the completion marker, LAST. Readers answer only from `complete` records, so a half-written snapshot is invisible. If transaction 2 fails the snapshot is deleted (best effort); a `writing` record older than `STALE_WRITE_MS` (10 min, PROVISIONAL) is swept, with its shards, when the store is opened.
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
