# Snapshot fetch and extraction caps, and the cancel bound (CIB-26)

Status: values recorded from the code at `9b4f49d` (origin/main). Until this file, no document stated a numeric value:
threat model T1 says the caps are "to be set by the fetcher/untar task" and T7 only names "size/file caps" and the
250 ms cancel acknowledgement. This file is the written record; the main coordinator (the owner named by the ticket)
still has to confirm the numbers are the intended ones. The values are PINNED by `src/snapshot/caps.test.ts`, which
fails if the code or the value column below changes without the other, so neither can drift silently. Source locations are
given by file and symbol name, not line number (line numbers go stale; the constant names and values are what the test checks).
Line numbers that remain in the test columns are as of `9b4f49d` and are not checked.

Every value below is a ceiling chosen by the implementation. NOT_VERIFIED on real repositories: no measurement shows
that these caps admit the repositories users will open, or that they stop a hostile archive early enough on a real
device. The only evidence is synthetic fixtures run on Node.

## Production-effective caps (the path `loadSnapshot` -> `extractSnapshot` -> `gunzipBounded` -> `extractTar`)

| Constant | Value | Unit and meaning | Defined at | Enforcement test (lowered cap, behaviour) | Status |
| --- | --- | --- | --- | --- | --- |
| `DEFAULT_MAX_COMPRESSED` | 64000000 | compressed bytes; larger `content-length` is `too-large`, a body streaming past it is cut | `snapshotLoader.ts` | `snapshotLoader.test.ts`, `fetcher.test.ts:187`; boundary pinned in `caps.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_FETCH_MAX_COMPRESSED` | 200000000 | fetcher default when a caller passes no cap (the loader always passes 64000000, so this is unused in production; deliberately looser, see finding 3) | `fetcher.ts` | boundary pinned in `caps.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_DOWNLOAD_MILLIS` | 120000 | milliseconds for the download phase (`AbortSignal.timeout`) | `snapshotLoader.ts` | `snapshotLoader.test.ts:185-215`; value pinned in `caps.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_GUNZIP_LIMITS.maxOutputBytes` | 268435456 | inflated bytes (256 MiB); also `DEFAULT_EXTRACT_LIMITS.maxInflatedBytes` | `snapshot/gunzip.ts` | `snapshot/units.test.ts:130`, `extract.test.ts:460` | NOT_VERIFIED on real repos |
| `DEFAULT_GUNZIP_LIMITS.maxRatio` | 200 | inflated bytes per compressed byte; above it `gzip-bomb` | `snapshot/gunzip.ts` | `snapshot/units.test.ts:118`, `extract.test.ts:452` | NOT_VERIFIED on real repos |
| `DEFAULT_GUNZIP_LIMITS.ratioGraceBytes` | 4194304 | output (4 MiB) always allowed regardless of ratio, so tiny archives are not refused; written again as a literal at `extract.ts` | `snapshot/gunzip.ts` | `snapshot/units.test.ts:118` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxEntries` | 100000 | tar entries (metadata headers counted); above it `too-many-entries` | `snapshot/extract.ts` | `extract.test.ts:353` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxFileBytes` | 4194304 | bytes of one kept file (4 MiB); larger is dropped as `file-too-large`, partial | `snapshot/extract.ts` | `extract.test.ts:284`, `indexContract.test.ts:48` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxKeptBytes` | 134217728 | total kept bytes (128 MiB); reaching it stops extraction, partial | `snapshot/extract.ts` | `extract.test.ts:313` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxInflatedBytes` | 268435456 | same value as `DEFAULT_GUNZIP_LIMITS.maxOutputBytes` (derived) | `snapshot/extract.ts` | `extract.test.ts:460` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxRatio` | 200 | same value as `DEFAULT_GUNZIP_LIMITS.maxRatio` (derived) | `snapshot/extract.ts` | `extract.test.ts:452` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxDepth` | 40 | path segments below the wrapper directory; deeper is dropped as `too-deep` | `snapshot/extract.ts` | `extract.test.ts:332` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxPathBytes` | 1024 | UTF-8 bytes of the RAW archive path, wrapper directory name included (so the repository-relative room is 1024 minus the wrapper length minus one: 981 for repo `r`, fewer for a longer repo name); equals `MAX_PATH_BYTES` (`defShard.ts`) | `snapshot/extract.ts` | `extract.test.ts:332`, `defShard.test.ts:117` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxMillis` | 120000 | milliseconds for the extraction phase (decompress plus untar); equals `DEFAULT_PHASE_BUDGETS.extractMillis`; the download phase has its own, see the phase budgets section | `snapshot/extract.ts` | `tar.test.ts:231`, `snapshotLoader.test.ts:185` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxScanMillis` | 2000 | milliseconds one kept file's content scan may take; past it the file is dropped as `scan-timeout`, partial (equals `DEFAULT_PHASE_BUDGETS.fileScanMillis`) | `snapshot/extract.ts` | `phaseBudgets.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxLineBytes` | 100000 | bytes of one line; a longer line drops the file as `long-line` (the "1M-token line" case) | `snapshot/extract.ts` | `extract.test.ts:374` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.downloadMillis` | 120000 | milliseconds for the download phase (injected clock checked per received chunk, plus the real `AbortSignal.timeout` for a stalled body); equals `DEFAULT_DOWNLOAD_MILLIS`; refusal `timeout` | `phaseBudgets.ts` | `phaseBudgets.test.ts`, `snapshotLoader.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.extractMillis` | 120000 | milliseconds for decompress plus untar (`extractSnapshot`); equals `DEFAULT_EXTRACT_LIMITS.maxMillis`; refusal `extract-timeout` | `phaseBudgets.ts` | `phaseBudgets.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.fileScanMillis` | 2000 | milliseconds for the content verdict of one kept file; per-file drop `scan-timeout` | `phaseBudgets.ts` | `phaseBudgets.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.indexBuildMillis` | 300000 | milliseconds for one TypeScript index build, checked at the cooperative cancel points; the build stops `partial` with `coverage.limits.timedOut` | `phaseBudgets.ts` | `indexer/ts/indexBudget.test.ts` | NOT_VERIFIED on real repos |
| `MAX_PATH_BYTES` | 1024 | shared path-length cap of the shard formats and the extractor | `defShard.ts` | `defShard.test.ts:117` | NOT_VERIFIED on real repos |

## Phase time budgets (CIB-26 follow-up 1)

One typed set, `DEFAULT_PHASE_BUDGETS` (`phaseBudgets.ts`), with an injectable `Clock` (`performance.now` by default). Each budget is
a ceiling: the check is `elapsed > budget`, so exactly the budget is admitted. The values are rows in the tables of this file
(`DEFAULT_PHASE_BUDGETS.*`); the drift test fails if a value and its row disagree.

| Phase | Budget | Where it is checked | Outcome when exceeded (no URL, path or repository text) |
| --- | --- | --- | --- |
| Download | `downloadMillis` | `loadSnapshot` after each received body chunk on the injected clock; the real `AbortSignal.timeout` still covers a stalled body that delivers nothing | `{ ok: false, reason: "timeout" }` |
| Decompress and untar | `extractMillis` | `extractTar` before each stream read on the injected clock, plus its real timer for a stalled stream | `{ ok: false, reason: "extract-timeout" }` from the loader (`partial` with `coverage.limits.timedOut` from `extractSnapshot`) |
| Index build | `indexBuildMillis` | `indexSnapshot` at its cooperative cancel points (before each program and each file) | `status: "partial"` with `coverage.limits.timedOut: true`; never `complete` |
| Per-file verdict | `fileScanMillis` | `contentVerdictCooperative`, before each 64 KiB slice of one file, measured from that file's start | that file is dropped as `scan-timeout`, the snapshot is `partial` |

Behaviour notes:

- `limits.maxMillis` still overrides BOTH the download and the extraction budget of one `loadSnapshot` call (unchanged).
- The phases have separate clocks: one load can take up to about `downloadMillis + extractMillis` (240 s by default) before a
  time cap fires, and no end-to-end budget exists.
- Reason change: an extraction that ran out of time used to be reported by the loader as `timeout`, the same as a download that
  ran out of time. It is now `extract-timeout`; `timeout` keeps meaning the download phase. No other consumer in the repository
  matched on the string at this revision.
- A stop by the clock before the first archive entry used to be refused as `missing-root`; it is now a `partial` with
  `timedOut` and nothing kept, so the loader can name it.
- The index budget is checked before each program and before each file. Neither a single `ts.createProgram` call nor a single
  `indexFile` call (checker work on one file) can be interrupted, so one very large program or one pathological file can overrun
  the budget by its own duration. The Python indexer is bounded by its worker timeout
  (`indexer/py/driver.ts`), not by this budget.
- A file of at most 64 KiB is not time-checked inside its scan (about 3 ms on the host measured in finding 1). A file larger than
  one slice is now always scanned in slices with an event-loop turn between them, even when no cancel token was passed.
- The scan budget is checked BEFORE each slice, so one scan can overrun it by up to one slice (about 3 ms of CPU on the measured
  host, plus the yield). It is wall time, event-loop yields included, not CPU time: on a heavily contended event loop a large
  file can exceed `fileScanMillis` without being slow to scan and be dropped as `scan-timeout`. That outcome is honest (the
  file is reported dropped and the snapshot is `partial`, never silently incomplete), and the 2000 ms value leaves about 10x
  headroom over the measured scan, but it is a possible false positive under load, NOT_VERIFIED in a real browser.
- Shape note (intentional, not unified): the index coverage flag `IndexCoverage.limits.timedOut` is optional and present only
  as `true`, while the extraction flag `Coverage.limits.timedOut` is a required boolean. The optional form keeps every existing
  index-coverage equality assertion and fixture valid without edits; a reader must treat an absent flag as false. Making it a
  required boolean is a mechanical follow-up that touches each index-coverage fixture.
- NEW numbers, not changes: `fileScanMillis` (2000 ms) is about 10 times the 205-216 ms measured for a worst-case 4 MiB file on one
  Node host, and `indexBuildMillis` (300000 ms) has no measurement behind it. Both are NOT_VERIFIED ceilings.

## Defaults of `extractTar` called directly (NOT the production values)

`tar.ts` carries its own `DEFAULT_LIMITS`. `extractSnapshot` overrides every field except depth, path length and time, so
these differ from the production values above for entries, file bytes and kept bytes. They apply only to a caller of
`extractTar` that passes no limits (tests today).

| Constant | Value | Unit and meaning | Defined at | Status |
| --- | --- | --- | --- | --- |
| `TAR_DEFAULT_LIMITS.maxEntries` | 200000 | entries | `tar.ts` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxFileBytes` | 5000000 | bytes of one file | `tar.ts` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxKeptBytes` | 300000000 | total kept bytes | `tar.ts` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxStreamBytes` | 1000000000 | bytes read from the gunzipped stream; `extractSnapshot` sets it to `Number.MAX_SAFE_INTEGER` and relies on the gunzip cap | `tar.ts` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxDepth` | 40 | path segments | `tar.ts` | equals production value |
| `TAR_DEFAULT_LIMITS.maxPathBytes` | 1024 | path bytes | `tar.ts` | equals production value |
| `TAR_DEFAULT_LIMITS.maxMillis` | 120000 | milliseconds | `tar.ts` | equals production value |
| `TAR_DEFAULT_LIMITS.maxScanMillis` | 2000 | milliseconds of one file's content scan | `tar.ts` | equals production value |

The pinning test also asserts these, so a change to a divergent default is a visible, reviewed edit.

## Cancel acknowledgement (<= 250 ms)

The 250 ms budget comes from the founder decisions of 2026-12-03 (items 4 and 9), ADR-0002 and threat model T7.

What the repository can show today, and what it cannot:

| Layer | Mechanism | Evidence | What it proves |
| --- | --- | --- | --- |
| Service worker index job to loader | `sw/indexRegistry.ts` `createIndexJobs` gives each job an `AbortController`; `sw/indexJobs.ts` `runIndex` passes its signal to `loadSnapshot`; `indexCancel` aborts it and answers `acked` within 250 ms or `ack-timeout` | `sw/indexJobs.test.ts` (cancel block), `sw/cancelComposition.test.ts` (real registry, handler and loader: cancel while downloading and while extracting) | the abort reaches the download and the extraction, the slot is freed, no analysis starts, and the job ends `cancelled` |
| Service worker one-shot loader (`swHandler.handleMessage`) | none: this path loads with no `AbortSignal` and the page has no Cancel button for it | none | DEFERRED: a closed page does not cancel a load started through this path |
| Event-loop turn while reading | `Source.fill` in `tar.ts` yields once per `EXTRACT_YIELD_MS` (40 ms on the injected clock) through a background-priority `scheduler.postTask` turn where it exists, else a MessageChannel turn; the 64 KiB scan-slice yields use the same primitive | `tar.test.ts` (event-loop yield block, including primitive selection) | a cancel message queued behind a pure-JS read is NOT seen within one yield interval with a MessageChannel yield: the inbound message waits behind the MessageChannel continuations queued after it (measured in real Chrome: 25 ms interval gave acks of 377 to 420 ms and ack-timeouts, 5 ms gave 89 to 112 ms, see `evidence/CIB-26/`). With the background-priority `scheduler.postTask` yield at 40 ms (real Chrome, interleaved n=15 per arm against the 25 ms MessageChannel baseline, host not idle, `evidence/CIB-26/yield-interval-tuning-2026-12-11.md`, PR #583): uncancelled extraction is 1.080 times the baseline by the worker-mark method (paired-by-slot median, within the 10% design guard) and 1.112 by the polled method (marginally over the guard, so the guard is marginal, not PASS, by that method); 25 of 25 extract cancels acked, worst 131.0 ms, `offscreenNeverCreated` true (n=5 per offset, extract +150/300/500/750/1000 ms and download +100 ms only; the other download offsets are NOT_RUN). The previous 25 ms postTask interval measured 1.221 (guard FAIL, PR #576); 35 ms measured 1.222 (cost fail); 50 ms measured 1.045/1.092 with worst cancel 160.5 ms but was not adopted because an earlier run of the same interval had one 415.4 ms ack-timeout with an offscreen document created, which is unexplained. NOT_VERIFIED: an idle machine, other hardware, the effect on the scan-slice yields, the polled-method guard (marginal), cancel latency beyond n=5 per offset at 40 ms, and the cause of the 50 ms 415.4 ms event. The effect of background-priority scan-slice yields on `scan-timeout` rates is NOT_VERIFIED; Chrome's own `DecompressionStream` behaviour is NOT_VERIFIED |
| Download (`loadSnapshot`, `readAll`) | `AbortSignal` aborts the fetch and cancels the pending body read | `snapshotLoader.test.ts:129-221`; logic bound in `snapshot/cancelLatency.test.ts` | the abort is observed with no timer, and no body chunk is pulled after it |
| Gunzip (`gunzipBounded`) | the `cancel` token is polled before every read of the inflated stream | `snapshot/cancelLatency.test.ts` | after the token turns true the stream errors with `cancelled`; at most one further inflated chunk is produced |
| Tar parse (`extractTar`) | the `cancel` token is polled before every entry, every stream chunk and every 64 KiB content-scan slice; the `signal` form also cancels a pending read | `tar.test.ts:335-389`, `extract.test.ts:469-485`, `snapshot/cancelLatency.test.ts` | extraction stops at the next chunk boundary, no chunk received after the flip is counted or consumed, no file from the cancelled entry is kept |
| Real wall clock | `tar.test.ts:335` asserts `< 250 ms` on a stalled stream with a real timer, on Node only | that one test | a Node smoke check, not a browser measurement |

`snapshot/cancelLatency.test.ts` states a LOGIC BOUND: with fake timers that are never advanced, cancellation
completes with no timer and no further chunk consumed. It is NOT a measurement of wall-clock latency in a real browser;
that stays NOT_VERIFIED (ADR-0006 lists the 250 ms acknowledgement as unmeasured).

## Findings (F1 and 5 addressed in CIB-26 follow-up; 2, 3 and 4 recorded explicitly; no number changed)

1. Longest synchronous stretch (F1, closed by the slice bound; wall clock NOT_VERIFIED). `contentVerdict` (`tar.ts`) used to
   scan a whole kept file with no cancel polling. A copy run in Node 24.20 on a worst-case 4 MiB file (every line just
   under `maxLineBytes`, so the scan cannot exit early) took 205-216 ms over five runs on a single Node host, about 85% of
   the 250 ms budget; at `TAR_DEFAULT_LIMITS.maxFileBytes` (5 MB) it would exceed 250 ms. `extractTar` now calls
   `contentVerdictCooperative`: a file longer than `SCAN_SLICE_BYTES` (64 KiB) is scanned in slices, the cancel token or
   abort signal is polled before each slice and one event-loop turn is yielded between slices, so a cancel delivered as
   a message can be observed. The line run carries across slice boundaries and the verdicts are identical (differential
   test in `tar.test.ts`). The unpolled stretch is now one slice, 1/64 of the 4 MiB file, which is roughly 3 ms of the
   measured Node scan; that figure is scaled from one host, not measured. Logic bound: `snapshot/cancelLatency.test.ts`
   case (iv). Real browser, slower device and mobile wall-clock latency stays NOT_VERIFIED. A file of at most one slice, or a
   call with neither a token nor a scan budget, takes the unchanged path (no extra poll or yield). `extractTar` now always
   passes a scan budget, so a file over one slice is sliced with yields even without a token (see the phase budgets section).
   The slice yields use the same primitive as the read yield (background-priority `scheduler.postTask` where it exists). A background
   task can wait behind any foreground work, so under a busy event loop the wall-clock scan budget can be spent waiting between
   slices: the effect on `scan-timeout` rates is NOT_VERIFIED (not measured).
2. Time cap is per phase (now explicit, see the phase budgets section). The download timeout signal does not reach extraction,
   which starts its own 120 s timer, so one load can take about 240 s before the time cap fires. Not changed.
3. Two default sets exist (see the second table), and the fetcher default (200 MB) differs from the loader's (64 MB). Decided
   from the code: the loader always passes `maxCompressedBytes: 64000000` (a caller may still override it through `options.fetch`)
   and `fetchSnapshotTar` has no other non-test caller, so 200 MB is reached only by a direct caller that passes no cap. It is
   kept as a looser backstop for the lower-level primitive; neither number was changed. `caps.test.ts` pins both, asserts the
   loader cap is no larger than the fetcher default, and asserts a size between them is refused through the loader. Whether 64 MB
   is the right production value is NOT_VERIFIED: the ratio cap, not 64 MB, binds below about 1.34 MB of compressed input.
   `ratioGraceBytes` is repeated as a literal at `snapshot/extract.ts`.
4. The path cap counts the raw path including the wrapper directory name (`normalizePath` compares the raw bytes), so the
   repository-relative room is 1024 - (wrapper length + 1). Kept as is (counting only the relative path would silently raise the
   effective cap); `phaseBudgets.test.ts` pins the boundary at 980, 981 and 982 bytes for a 42-byte wrapper.
5. The `tar.ts` header comment used to say an `AbortSignal` cancels a pending read immediately; the production path passes
   only the polled `cancel` token to `extractSnapshot`, so there the acknowledgement is at the next chunk boundary or, in
   a file scan, the next 64 KiB slice. The header comment now says so.
