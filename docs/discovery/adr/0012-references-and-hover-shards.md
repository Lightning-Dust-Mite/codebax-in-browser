# ADR-0012: Reference and hover shards (CIB-31; status: PROPOSED; the CBXR codec is implemented in `apps/extension/src/refShard.ts`, not wired to any entry point; everything unmeasured is NOT_VERIFIED)

Status: PROPOSED

Decision level: Level 1 (architecture inside the approved product guarantees), with one Level 2 item left open in section 8.

## 1. Context
ADR-0006 section 3 and ADR-0002 decision 5 sketched references as "lazily loaded inverse shards" and hover as a "per-symbol signature table", and ADR-0006 lines 39 and 41 flagged the per-declaring-file hover shard as a deviation to be reconciled. Find Usages and hover are the next product slices after go-to-definition (CBXS, `defShard.ts`, ADR-0007 store). This ADR fixes the data layer shape so the slices can be built without revisiting the storage format.

## 2. Decision: new record kinds, not an extension of CBXS
1. **CBXR** (references, implemented here): one shard per declaring file, stored under the shard name `/r/<path>`. It maps each declaration position in that file to its usages (path index, line, start, end). Layout and invariants are documented at the top of `refShard.ts`; summary: little endian, magic `CBXR`, version 1, reserved 0, u32 counts, `\n`-joined UTF-8 path table with the declaring file at index 0, symbols sorted by (line, start), rows per symbol sorted by (path string, line, start), declaration positions never appear as rows, `SYM_PARTIAL` flag per symbol. `decodeRefShard` refuses wrong file, bad order, out-of-range path index, oversize (shard over 8 MiB, over 65,535 paths), trailing bytes, truncation, bad magic or version, non-UTF-8 or invalid paths, and duplicate or unsorted symbols. `usagesOf` is a binary search. Row order is UTF-16 code-unit order of the path string (JavaScript `<`), NOT UTF-8 byte order; the two differ for astral versus U+E000-U+FFFF characters. Producers must sort rows with that order or `encodeRefShard` throws; a test pins it.
2. **CBXH** (hover, NOT implemented in this change; its codec is in PR #158): one shard per referencing file, stored under `/h/<path>`, answering "what is the signature text of the declaration the token at this position refers to?". Layout is a later slice; this ADR only reserves the kind and the name.
3. **Why separate kinds.** `decodeShard` (CBXS) refuses `version !== 1` and any trailing byte, so adding a section or a version to CBXS would make every stored CBXS shard unreadable or every new one refused by an old reader. A new magic per kind leaves CBXS and its tests untouched, and a wrong-kind blob fails at the magic check.
4. **Schema version.** Shard-name prefixes (`/r/`, `/h/`) are new names inside the existing store layout (ADR-0007 section 1). Because snapshots are keyed by `schemaVersion` and a snapshot written before these kinds exist has no `/r/` or `/h/` shards, the key constant `schemaVersion` moves 1 to 2 in the slice that first writes them. That constant is NOT changed by this ADR or by the CBXR codec slice; until then nothing writes or reads CBXR.

## 3. Hover must arrive with the per-route reply
Hover has to be answered within the 150 ms budget (ADR-0006 line 50: definition and references P95 <= 100 ms, hover <= 150 ms). `benchmarks/mvp1/V1-RESULTS.md` (preliminary, headless, n=10 for the service-worker message transport, one file, one token) measured a click that needed a service-worker restart at 165-379 ms (median 216 ms); that is above budget and is the reason the hover text must not be fetched on demand from the service worker. Each service-worker message also re-resolves the route, which costs 3-4 GitHub API calls compared with about 60 per hour of allowance, so a per-hover message is not affordable either. Therefore CBXH for the current file arrives with the per-route reply that already delivers the current file's CBXS, and the content script holds it in memory like CBXS. These numbers are probe-level; the product-level hover latency is NOT_VERIFIED.

## 4. Reconciliation with earlier ADRs (deliberate departure)
- ADR-0002 decision 5 asked for a per-symbol signature table. This ADR replaces it with a per-referencing-file hover shard (CBXH): the content script already resolves a token to a definition via the CBXS of the file on screen, so the hover data for that token must be reachable from the same file without a second lookup keyed by the declaring file. The cost is duplicated signature text across referencing files; size is NOT_VERIFIED (section 6).
- ADR-0006 line 39 (hover shard per declaring file) and line 41 (the deviation from ADR-0002 decision 5, reconciliation pending): resolved here as above for hover. References stay per declaring file, because the question asked is "who uses this declaration", whose natural key is the declaring file.
- ADR-0002 decision 5 "lazily loaded inverse shards for references" is kept for CBXR: loaded on demand, never held by the content script (section 5).

## 5. Find Usages ordering
1. Usages in the current file are painted immediately from the in-memory CBXS (it already holds every occurrence and its target), with no message.
2. Usages in other files come from one on-demand `usages` message to the service worker, which reads the CBXR of the declaring file from the store and replies; the content script never imports the store or `refShard.ts` in this slice (content-script 5 KiB and lazy-chunk 4 KiB size gates).
3. Rows are delivered 20 per page; the reply carries the count and the partial marker.
4. A symbol with `SYM_PARTIAL`, or a snapshot whose CBXR is missing or refused, is shown as partial or unavailable, never as complete. "No usages" is shown only for a symbol present in the shard with `rowCount` 0 and no partial flag.

## 5a. Coverage and omission states (CIB-31; additive, nothing is published, stored or routed)
Before any consumer reads CBXR, "this symbol has no usages" must be distinguishable from "we could not say". CBXR v1 already carries one per-symbol fact (`SYM_PARTIAL`: rows were dropped for this symbol). Every other omission is a per-shard or per-snapshot fact, so it is carried in a small sidecar record, `RefCoverage` (`analyzer/refCoverage.ts`), next to `refs` and never inside a CBXR. **No CBXR layout change is needed and none is proposed**: CBXR v1, CBXS bytes, analysis keys, `PY_ENGINE_SHA256` and `schemaVersion` are untouched.

`RefCoverage` is a record of counters: `shardsComplete`, `shardsPartial` (emitted shards with at least one `SYM_PARTIAL` symbol), `shardsOmittedCap` (no shard: even a rowless shard would not fit the size cap), `shardsOmittedCodec` (no shard: the codec refused it), `symbols`, `symbolsPartial` (counted over emitted shards), `abstained` (abstained occurrences of the whole snapshot, counted from the CBXS flags), and an optional `omitted` of `"derivation-failed"` (deriving threw) or `"over-budget"` (the set did not fit the message) when the whole set was withheld. `shardsComplete + shardsPartial` is the number of CBXR delivered. `buildRefShards` returns it as `coverage` (its `partialSymbols` is unchanged); the Python driver puts it on the `complete` verdict as `refCoverage`, and the wire verdict carries it as an optional exact-key `refCoverage` (counters capped, consistent with each other and with the `refs` length; `omitted` present exactly when `refs` is absent). It is counters only: no telemetry, no log, no network.

| State | Representation | Consumer rule (`usagesState`) |
|---|---|---|
| (a) genuine empty | `refCoverage` present with `abstained` 0, the symbol is in its declaring file's CBXR, `rowCount` 0, no `SYM_PARTIAL` | `none`: the only state that may read "no usages" |
| (b) resource omission | `SYM_PARTIAL` on the symbol (path cap or size-cap row drop); `shardsOmittedCap` (shard cannot fit); `omitted` `"over-budget"` | `partial` (rows shown, never complete) or `unknown` (no shard / set withheld) |
| (c) derivation failure | `shardsOmittedCodec` (a shard refused by the codec); `omitted` `"derivation-failed"` (deriving threw; before this change it was swallowed silently) | `unknown` |
| (d) incomplete analysis | a `partial` verdict: no `refs`, no `refCoverage` (a symbol with no rows would otherwise read as "no usages", section 5.4); a TS partial outcome is the same | `unknown` |
| (e) unavailable data | no `refCoverage` (a producer that makes no CBXR, which today is every language but Python; an older producer); or no CBXR for the declaring file | `unknown` |
| abstentions | `abstained` count, snapshot-wide: an abstained occurrence (unresolved import, dynamic) cannot be tied to a symbol, so it cannot mark one `SYM_PARTIAL`, yet the usages of any symbol may sit in it | zero rows is `unknown`, rows are `partial` whenever `abstained` is not exactly 0 |

A withheld set (`omitted`) carries all-zero counters, so no size or derivation path can push a counter over the wire caps and make the verdict unparseable; the analysis never fails because of refs. Rules for a consumer. (1) Absence of coverage information is never "no usages": no `refCoverage`, no shard, no symbol, or `omitted` set all read as unknown; with `abstained` above 0 (or the field missing) zero rows is unknown and rows are partial; rows found without `refCoverage` are shown as partial at most. (2) Per-file attribution of an omission is deliberately not carried: the answer for a symbol depends only on its own declaring file's CBXR (present or not, the symbol's flag and row count) and on whether coverage exists, so an omitted shard elsewhere cannot change it. (3) `refs` without `refCoverage` (a producer that predates this section) stays a valid wire verdict and means unknown. Nothing calls `usagesState` yet; it pins the rule for the future `usages` message.

## 6. Sizes (ESTIMATES, not measurements)
For about 25k LOC of TypeScript: CBXS about 690 KB (ADR-0006: 27,524 identifiers at 25 B, arithmetic); CBXR about 0.3 MB; CBXH about 0.5-0.9 MB. The CBXR and CBXH figures are estimates from row counts and per-row sizes, not measured on a built index. The 8 MiB shard cap and the 65,535 path cap in `refShard.ts` are provisional bounds that make a hostile record cheap to refuse, not a size target. All sizes, gzip ratios and memory held per tab are NOT_VERIFIED.

## 6a. Known drift risk
`refShard.ts` carries its own copy of `validPath` rather than exporting the one in `defShard.ts`, so that `defShard.ts` stays untouched in this slice. If either copy changes alone, CBXS and CBXR would accept different path sets. Follow-up: export one implementation and share it.

## 7. Scope and deferrals
- Python hover is DEFERRED: it needs an engine rebuild (ADR-0010); no CBXH is produced for Python.
- Not in this change (the Python producer and the coverage record of section 5a exist since CIB-31; the TypeScript indexer produces neither CBXR nor coverage): the store wiring, the `usages` message, schema version 2, CBXH, any UI.
- CBXS (`defShard.ts`), `messages.ts`, the service worker, content scripts, analysis keys and the manifest are untouched.

## 8. Open item for the founder (NOT decided; not needed for slices 1-5)
Showing a line of context for each usage row needs the source text of that line. Storing it would keep fragments of the user's source code at rest in IndexedDB, which is a retention and privacy change relative to today's store (positions and path names only). Alternatives (fetch the line on demand from the snapshot, or show only path and position) avoid it. This is a Level 2 decision and is left open; no slice before it depends on it.

## 9. Verification status
- Implemented in the codec change: encode/decode, `usagesOf`, and unit tests (golden vector, seeded invariant fuzz, one refusal test per failure reason, header-bit mutants, truncation at every length). Results are those of hosted CI for the pull request.
- Coverage record (section 5a): counters, the wire validator and the consumer rule are unit-tested (each omission path reported, each state distinguishable, fail-closed defaults, malformed or unknown keys refused); results are those of hosted CI. No consumer exists yet.
- NOT_VERIFIED: every size and latency number above, store wiring, behaviour in a real browser, memory per tab, and CBXH.
