# Mobile reader: OSS engine inputs SaaS needs now

Ticket CIB-259. Scope: what the open-source engine already gives a hosted reader. The reader in `tools/mobile-reader/` is the reference consumer.
Paths are under `apps/extension/src/` unless noted.

## 1. Index / shard format

One snapshot = one commit = a map `name -> bytes`. Produced by `analyze()` (`indexer/ts/analyzerHost.ts:119`); the extension stores it with `buildSnapshotShards` (`store/refBundle.ts:107`).

| Name | Kind | Meaning |
|---|---|---|
| `<path>` (e.g. `src/index.ts`) | CBXS definition shard | per file: every identifier occurrence -> its declaration |
| `/r/<declaring path>` | CBXR reference shard | per declaring file: every symbol declared there -> its usages (`store/refBundle.ts:19,24`) |
| `/c/refs` | JSON coverage record | counters only (`analyzer/refCoverage.ts:42`), what "no usages" may be trusted to mean |

**CBXS** (`defShard.ts:1-9,23`, codec `encodeShard:61` / `decodeShard:96`): little-endian, magic `CBXS`, `VERSION = 1` (`:11`). Path table (index 0 = the shard's own file), then per occurrence `line, start, end, targetPath, targetLine, targetStart, flags`. Lines 1-based, columns 0-based UTF-16, sorted, non-overlapping. Flags: `FLAG_ABSTAIN = 1` (no answer; show nothing), `FLAG_EXTERNAL = 2` (library target; label only, never navigate) (`:19-20`).

**CBXR** (`refShard.ts:1-14,28`, `encodeRefShard:53` / `decodeRefShard:93`): magic `CBXR`, `REF_VERSION = 1` (`:17`). Symbols sorted by `(line, start)` of the declaration name, each owning `rowCount` rows `[pathIndex, line, start, end]` sorted by `(path, line, start)`. `SYM_PARTIAL = 1` (`:21`): rows were dropped, the UI must say so. The declaration itself is never a row.

**Versioning.** Two independent numbers: the codec byte in each shard (both `1`; a reader refuses any other, `decodeShard` "bad-version") and `SNAPSHOT_SCHEMA_VERSION = 2` (`snapshot.ts:17`) in the snapshot key. Readers never migrate; an old snapshot is simply not matched.

**Revision pinning: the shard bytes carry NO revision.** Identity lives only in the store key, `SnapshotKey` (`snapshot.ts:19`): `{ host, repoId, sha (40 hex), configFingerprint, analyzer: {id, version}, schemaVersion }`. The commit is verified before acquisition (`snapshot/identity.ts:28`, `snapshot/extract.ts` refuses a tarball whose wrapper directory SHA differs: reason `wrong-commit`). Consequence for SaaS: a hosted index MUST be stored and served under the full `SnapshotKey`, and every query response MUST echo the `sha` it was computed for so the client can refuse a mismatch. The mobile reader does exactly that with its own envelope (`data.json`: `{schema, repo, revision, files, defs, refs, coverage}`, `tools/mobile-reader/build.mjs`).

**Completeness.** Only a `complete` verdict (`analyzerHost.ts:45`) yields CBXR; a `partial` verdict (missing `extends` package, skipped files, input incomplete) yields CBXS-only "Tier A" answers and NO usages. Observed: `sindresorhus/ky@3541888` is `partial` (`extends-not-relative:@sindresorhus/tsconfig`, 94% of occurrences abstained), so the reader uses `developit/mitt@6b41670` (self-contained tsconfig, `complete`, 3 CBXR shards).

## 2. Query API the reader uses

Both are pure functions over decoded shards; there is no server call. Reader wrappers: `tools/mobile-reader/reader.mjs` (`definitionAt`, `usagesFor`).

**Definition** `lookup(shard: DefShard, line, col) -> Hit | null` (`defShard.ts:150-156`)
- request: the CBXS of the tapped file, 1-based `line`, 0-based UTF-16 `col`
- response: `{kind:"definition", path, line, start}` | `{kind:"external"}` | `{kind:"abstain"}` | `null` (no occurrence covers the column)
- a miss is "not found" only for a `complete` snapshot (`answerDefinition`, `analyzerHost.ts:164-180`)

**Usages** `usagesOf(shard: RefShard, line, start) -> {rows: Uint32Array, partial: boolean} | null` (`refShard.ts:194`)
- request: the CBXR of the DECLARING file (`decodeRefShard(bytes, declaringPath)`) and the declaration name position returned by the definition query
- response: rows `[pathIndex, line, start, end]` (`paths` from the shard), `partial` = `SYM_PARTIAL`; `null` = no symbol declared there (unknown, not "zero")
- "no usages" is provable only if `/c/refs` shows `abstained = 0` and `multi = 0` (`analyzer/refCoverage.ts:42-50`); otherwise show the count as a lower bound

**Flow** tap token -> `lookup` on the current file -> `usagesOf` on `hit.path` at `(hit.line, hit.start)`. Ordering of the list and the back stack are reader logic (`tools/mobile-reader/logic.mjs`), not engine.

## 3. Gaps SaaS should know (NOT_VERIFIED here)
- No shard-level revision field: SaaS must add its own envelope (above) or key every blob by `SnapshotKey`.
- Python is exercised in the reader as an EXPERIMENTAL second set (`hukkin/tomli@36ef51d`, analyzer id `pyright-codebax` 1.1.415): same CBXS/CBXR shapes, produced by `runPyWorkerRequest` + `refsOf` at build time. Observed: 1589 occurrences, 1288 answered, 295 external (stdlib/builtins), 6 abstained, 329 multi-declaration; usages are not claimed complete (`multi` and `abstained` are non-zero, so "no usages" is not provable).
- Cross-package imports (`import x from '..'` resolving to an unshipped build output) abstain; in mitt's tests this hides cross-file usages.
