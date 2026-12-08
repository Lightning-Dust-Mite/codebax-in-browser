# Data retention policy for user source text

Status: Accepted as policy (founder decision P2-6, 2026-12-04; record: `docs/discovery/FOUNDER-DECISIONS-2026-12-04.md`). The code audit in section 4 is Observed by reading the code at the revision of this change; no extension build or browser storage was inspected (NOT_VERIFIED at runtime). One OPEN COMPLIANCE ITEM exists (section 5).

No documentation about privacy or retention existed under `docs/` before this file, so this is a new file. The related earlier text is ADR-0012 section 8 (the open question about storing line context), which this policy resolves, and the threat model draft.

## 1. Principle

Data minimisation is the default. The extension does not persist raw source-line text for convenience.

## 2. What may persist at rest

Only data that locates or identifies things, never data that reproduces the user's source:

- the semantic index (the shards: CBXS definitions and references, CBXR usages);
- snapshot identity (repository id, commit SHA, schema and analyzer versions, completeness state);
- symbol metadata (flags such as abstain, external and partial; counts; coverage records);
- navigation locations (file paths inside the snapshot, line and column positions).

A partial index entry (ADR-0007 addendum of 2026-12-07) is the same content class as a complete one and shares the same quotas, eviction and delete controls.

## 3. What may not persist at rest

- Raw source text of any granularity: whole files, lines, line context for usage rows, code snippets, previews, comments.
- Strings derived by cutting text out of source files, unless a separate approval has been given under section 6.
- Any copy of the downloaded snapshot archive or extracted file contents beyond the lifetime of the indexing job.

## 4. What may exist temporarily (indexing)

Bounded temporary source material is allowed for indexing (the downloaded snapshot, extracted file text, parsed trees). It must come with all four guarantees, which the code and its tests must keep:

- **Lifecycle:** it lives only for the indexing job and in memory or other storage that the job owns; it is released when the job finishes, fails or is cancelled.
- **Cleanup:** every exit path releases it; a crash leaves no source text behind that outlives the next start (an abandoned partial write is swept; see ADR-0007).
- **Quota:** it is bounded by the snapshot caps and the phase budgets (`docs/engineering/SNAPSHOT-CAPS.md`); exceeding a bound stops the job rather than growing.
- **Privacy:** it is not logged, not sent anywhere other than the already authorized GitHub acquisition, and not shown in error messages or telemetry. The extension has no telemetry.

Previews and hover text are obtained on demand (re-read from the snapshot or the page when needed) rather than stored.

## 5. Audit: what is persisted today (Observed from code)

Method: reading `apps/extension/src` for every writer to persistent storage. The only persistent store found is IndexedDB through `store/shardStore.ts` (database `codebax-shards`, ADR-0007); no use of extension storage, `localStorage` or the Cache API exists outside tests. The store keeps opaque named byte arrays plus a manifest record per snapshot.

| Artifact | Contents | Source text? |
|---|---|---|
| Manifest record | snapshot key (repository id, commit SHA, versions), state, byte and shard counts, last-used time | no |
| CBXS definition shard (`defShard.ts`) | file path table (UTF-8 paths), per occurrence line, start, end, target path index, target line and start, flags | no: positions and path names only |
| CBXR reference shard (`refShard.ts`) | paths, symbol positions, usage rows (path index, line, start, end), flags | no: positions and path names only |
| CBXH hover shard (`hoverShard.ts`) | per occurrence (line, start), a string of at most 512 bytes (`MAX_HOVER_STRING_BYTES`), at most 512 KiB per shard | YES, source-derived (below) |

File paths and symbol positions describe the repository's structure; they are metadata under section 2, but they are not secret-free (a path can reveal a project's content). They are kept because navigation needs them.

**What a hover string contains.** The producer is `headerOf` and `clampHeader` in `indexer/ts/indexSnapshot.ts`. It cuts the text of the declaration of the referenced symbol out of the source file (`sf.text.slice(start, end)`), collapses whitespace, and clamps it to 512 UTF-8 bytes with an ellipsis. The cut stops before a function body, a class, interface or enum body and a variable initializer, and does not include leading comments or doc comments or any checker-rendered type. What remains is verbatim source: modifiers, names, type annotations, generic parameters, and for functions the whole parameter list including any default values (which can be literals, such as strings). Examples of the shape: a function signature, `const name: Type`, a class or interface heading.

**Is CBXH persisted today?** Not by any production path found. The hover producer is opt-in (`IndexOptions.hover`, off by default, "CBXS output is byte-identical either way"); the outcome carries the hover shards in a separate `hoverShards` map; no non-test caller sets `hover: true`, and no non-test code passes `hoverShards` to `putSnapshot` (the callers store `verdict.shards` only). The codec, the producer and tests exist (CIB-31). The Python producer has no hover output. Observed from code only; NOT_VERIFIED at runtime.

### OPEN COMPLIANCE ITEM (founder decision required; not decided here)

CBXH hover strings are source-derived text. Persisting them would keep fragments of the user's source at rest in IndexedDB. A declaration header is not a source line, but it is raw, verbatim source text cut for convenience of display, which is the thing the P2-6 default says not to persist. Whether bounded hover text counts as an allowed exception is not stated by the P2-6 text, so the author does not decide it. Today nothing persists it (above), so there is no current violation by an existing path; the conflict arises the moment the producer is wired to the store. Options for the founder:

1. **Derive on demand.** Do not store hover strings. Compute the header from the snapshot when a hover is requested (the snapshot is fetched again, or a bounded temporary copy is held for the session). Consistent with the policy; costs latency and a fetch on first hover, and needs the offline and rate-limit behaviour defined.
2. **Keep bounded hover text.** Store the strings (at most 512 B each, 512 KiB per shard) as a documented, explicit exception: it needs a written justification, a retention period, deletion controls (a user-visible clear action, and removal with the snapshot on eviction), and a separate founder approval under section 6.

Until decided: the hover producer stays off, no code path may persist CBXH, and the line-context question of ADR-0012 section 8 is answered "do not store".

## 6. Adding a persistent source-text feature

A future feature that persists any source text requires, before merge: an explicit justification of the user value; a documented retention policy (what, how long, bounds); deletion controls (user-visible delete, and removal on eviction and on extension removal); and a separate founder approval recorded in `docs/discovery/`. Without all four the feature does not ship.

## 7. Verification

- A source-reading guard (`apps/extension/src/store/retention.test.ts`, CIB-80) fails when any file other than the hover codec and the indexer touches the CBXH codec or the `hoverShards` map, when a non-test file turns the hover producer on, or when `store/shardStore.ts` mentions hover. It proves that no CBXH path to the store exists in the source; it does not inspect a real browser's storage (NOT_VERIFIED at runtime), and it does not decide the open compliance item of section 5.
- The section 5 audit should be re-run when a new writer to IndexedDB or any other storage is added.
