# ADR-0006: TypeScript indexer (status: PROPOSED — needs the founder decisions listed below; nothing here is implemented or measured in Chromium)

Context: CIB-28. ADR-0002 fixed the topology (content-script-resident shards, analyzers only in a short-lived offscreen document, SW stateless), ADR-0004 the navigation conventions (amended by PROTOCOL.md A9 for alias tokens and A10 for constructor sites), and the CIB-12 spike ran the TypeScript language service in node over a virtual FS. This ADR proposes how the TypeScript snapshot becomes shards. It adds no dependency and no code.

## Decision (proposed)
One whole-program indexing job per snapshot, run with the TypeScript checker inside a worker in the offscreen document. It writes immutable definition shards (the existing CBXS format), a new references shard and a new hover shard, then exits and is terminated. The content script only reads shards. No language service stays resident.

## 1. Dependency (founder ask required: global rule, no new dependency without asking)
- Add `typescript` pinned exactly at 5.9.3 (Apache-2.0, 1.63 MB gz) as a runtime dependency, importable only from `src/indexer/ts/**` and the offscreen and worker entrypoints.
- `src/gates/boundaries.ts` allows only `wxt/utils` and `wxt/browser` today. It must change three ways: a path-scoped allowance (`boundaryProblem` gains the file path and a table such as `{typescript: [paths]}`; a global allowance would also admit the content script), a test that the content and background import graphs never reach `src/indexer/ts`, and a `bundleResidue` check on the built background chunk for a TypeScript signature string (the size gate covers content scripts only).
- `manifest-lint.ts` requires `permissions: []`. The job needs `offscreen`, a host permission for `https://codeload.github.com/*` (SW smoke, PR #71: a codeload response was unreadable without it; a 200 tarball was not tested) and whatever storage the V3 decision picks. All go in the same founder packet (CIB-33).
- Rejected: stack-graphs (archived, no type-directed members); scip-typescript (a Node CLI that wraps `typescript` anyway, adds protobuf, no size win; at most a dev-only oracle); `@typescript/vfs` or a resident tsserver (an extra dependency whose defaults fetch lib files from a CDN; a resident service costs on the order of 100 MB RSS); a custom parser or tree-sitter (no checker, so 99% precision on member references is out of reach).

## 2. Virtual file system host
- Our own host (about 150 lines): read-only lookups into the snapshot map, no real filesystem.
- The offscreen document fetches the tarball with `loadSnapshot` and transfers the files to the worker; the SW only verifies identity (swHandler) and enqueues the job. A multi-MB `Map` cannot cross `runtime.sendMessage`.
- Every `tsconfig`/`jsconfig` is parsed and each file is indexed by its owning config only; project references resolve to sources (a snapshot has no `.d.ts` outputs); files no config owns go into an inferred project with `allowJs` and Bundler resolution; `types: []` (no `node_modules`, no `@types`); an `extends` pointing at a package marks the config partial.
- Lib `.d.ts` files are bundled as extension assets for the worker only. A `lib` value we do not ship means the job abstains on it.
- Coverage is reported per snapshot: tar coverage, files skipped by reason, answered, external and abstained counts, unresolved specifiers split into package, relative and `paths`. Abstention is honest: in the spike 23.6% of identifiers were unresolved.

## 3. What is indexed where
- Definitions (CBXS): every identifier. Alias tokens resolve through `getAliasedSymbol` (A9); library symbols carry `FLAG_EXTERNAL`; unresolved ones `FLAG_ABSTAIN`. Spike size: 27,524 identifiers at 25 B, about 690 KB raw per 25k LOC; gzip not measured.
- References (new, per declaring file): the exact inverse of the definition shards, so the two cannot disagree; declaration-name sites of the symbol excluded. About 270 KB per 25k LOC from the spike row count.
- Hover (new, per declaring file): quick-info signature text at each declaration, capped at 512 B. Size not measured.
- Build is eager (the whole program is checked once: 0.8 s plus 0.6 s in node for 25k LOC); loading is lazy: the current file's definition shard is held, hover and references shards are read on intent into a small LRU and released on navigation. Lazy per-file indexing would need a resident service.
- The per-file load cap `MAX_OCCURRENCES` (2M x 25 B, about 50 MB) alone breaks the 30 MiB idle budget; propose 4 MiB per file and abstain above it.

## 4. Cancellation, release, dedupe
- Job key: `keyString` without `configFingerprint` (known only after download; `checkShard` requires an exact match). A per-snapshot manifest record written last holds the fingerprint and a completion marker; queries take the fingerprint from it.
- The job registry lives in `chrome.storage.session` and is reconciled with `runtime.getContexts` after an SW restart.
- Cancellation is a hard `worker.terminate()` then `closeDocument()`: checker work is synchronous, so cooperative cancellation would miss the 250 ms acknowledgement. Proposal: also cancel when the last requesting tab closes. No mid-job checkpoints: an interrupted job restarts.

## 5. Evidence required before this is accepted
- Accuracy: shard parity with `ts_eval.ts` on the fixtures including `alias_refs`; constructor sites excluded from parity (the language service returns the explicit constructor, the checker the class, the ADR-0004 default); identical shards from node and from the Chromium offscreen document on 5 to 8 pinned repositories; Gate B on the A10-converted heldout labels (407 symbols) under the A9 restricted-claim wording.
- Performance: build time and peak footprint at 25k, 100k and 500k LOC; release within 30 s after a TypeScript-sized peak (V2 method, n >= 10); definition and references P95 <= 100 ms, hover <= 150 ms, cold click (ADR-0002 decision 7); two tabs on one snapshot give one job; no idle timers; a hostile `extends` or `plugins` fixture never leaves the VFS.

## NOT_VERIFIED
TypeScript running in Chromium at all (CIB-12 ran in node only); `eval` or `new Function` under the MV3 CSP; JavaScript indexing (never spiked); hover (no scorer exists); alias resolve-through on the heldout (DEFERRED, CIB-23); Gate B as a whole until the CIB-33 human spot-check; idle memory (V5) and the 100-navigation leak test. All numbers above are spike numbers from node, not budget measurements.

## Open questions for the founder packet (CIB-33)
1. Approval for the `typescript` dependency, the new permissions (`offscreen`, codeload host) and the package size (TypeScript plus lib files).
2. No peak build-memory budget exists (the spike saw 332 MB RSS for 25k LOC in node): a number is needed, plus a snapshot size cap.
3. Constructor target, class or constructor (A10).
4. Definition target of an unresolved import: abstain (proposed default) or the import binding.
5. Find-usages line context: stored snippets (roughly double the references shard) or fetched on demand.
6. Shard store and transport: offscreen documents can use only `chrome.runtime`, so publishing shards depends on the V3 decision.
7. Monorepo workspace package mapping: deferred (MVP1.1, CIB-41).
