# Snapshot fetch and extraction caps, and the cancel bound (CIB-26)

Status: values recorded from the code at `9b4f49d` (origin/main). Until this file, no document stated a numeric value:
threat model T1 says the caps are "to be set by the fetcher/untar task" and T7 only names "size/file caps" and the
250 ms cancel acknowledgement. This file is the written record; the main coordinator (the owner named by the ticket)
still has to confirm the numbers are the intended ones. The values are PINNED by `src/snapshot/caps.test.ts`, which
fails if the code or the value column below changes without the other, so neither can drift silently. Line numbers are
as of `9b4f49d` and are not checked by any test (the constant names and values are).

Every value below is a ceiling chosen by the implementation. NOT_VERIFIED on real repositories: no measurement shows
that these caps admit the repositories users will open, or that they stop a hostile archive early enough on a real
device. The only evidence is synthetic fixtures run on Node.

## Production-effective caps (the path `loadSnapshot` -> `extractSnapshot` -> `gunzipBounded` -> `extractTar`)

| Constant | Value | Unit and meaning | Defined at | Enforcement test (lowered cap, behaviour) | Status |
| --- | --- | --- | --- | --- | --- |
| `DEFAULT_MAX_COMPRESSED` | 64000000 | compressed bytes; larger `content-length` is `too-large`, a body streaming past it is cut | `snapshotLoader.ts:92` | `snapshotLoader.test.ts`, `fetcher.test.ts:187`; boundary pinned in `caps.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_FETCH_MAX_COMPRESSED` | 200000000 | fetcher default when a caller passes no cap (the loader always passes 64000000, so this is unused in production) | `fetcher.ts:127` | boundary pinned in `caps.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_DOWNLOAD_MILLIS` | 120000 | milliseconds for the download phase (`AbortSignal.timeout`) | `snapshotLoader.ts:93` | `snapshotLoader.test.ts:185-215`; value pinned in `caps.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_GUNZIP_LIMITS.maxOutputBytes` | 268435456 | inflated bytes (256 MiB); also `DEFAULT_EXTRACT_LIMITS.maxInflatedBytes` | `snapshot/gunzip.ts:18` | `snapshot/units.test.ts:130`, `extract.test.ts:460` | NOT_VERIFIED on real repos |
| `DEFAULT_GUNZIP_LIMITS.maxRatio` | 200 | inflated bytes per compressed byte; above it `gzip-bomb` | `snapshot/gunzip.ts:19` | `snapshot/units.test.ts:118`, `extract.test.ts:452` | NOT_VERIFIED on real repos |
| `DEFAULT_GUNZIP_LIMITS.ratioGraceBytes` | 4194304 | output (4 MiB) always allowed regardless of ratio, so tiny archives are not refused; written again as a literal at `extract.ts:167` | `snapshot/gunzip.ts:20` | `snapshot/units.test.ts:118` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxEntries` | 100000 | tar entries (metadata headers counted); above it `too-many-entries` | `snapshot/extract.ts:40` | `extract.test.ts:353` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxFileBytes` | 4194304 | bytes of one kept file (4 MiB); larger is dropped as `file-too-large`, partial | `snapshot/extract.ts:41` | `extract.test.ts:284`, `indexContract.test.ts:48` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxKeptBytes` | 134217728 | total kept bytes (128 MiB); reaching it stops extraction, partial | `snapshot/extract.ts:42` | `extract.test.ts:313` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxInflatedBytes` | 268435456 | same value as `DEFAULT_GUNZIP_LIMITS.maxOutputBytes` (derived) | `snapshot/extract.ts:43` | `extract.test.ts:460` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxRatio` | 200 | same value as `DEFAULT_GUNZIP_LIMITS.maxRatio` (derived) | `snapshot/extract.ts:44` | `extract.test.ts:452` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxDepth` | 40 | path segments below the wrapper directory; deeper is dropped as `too-deep` | `snapshot/extract.ts:45` | `extract.test.ts:332` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxPathBytes` | 1024 | UTF-8 bytes of a path; equals `MAX_PATH_BYTES` (`defShard.ts:14`) | `snapshot/extract.ts:46` | `extract.test.ts:332`, `defShard.test.ts:117` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxMillis` | 120000 | milliseconds for the extraction phase; the download phase has its own, see the finding below | `snapshot/extract.ts:47` | `tar.test.ts:231`, `snapshotLoader.test.ts:185` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxScanMillis` | 2000 | milliseconds one kept file's content scan may take; past it the file is dropped as `scan-timeout`, partial (equals `DEFAULT_PHASE_BUDGETS.fileScanMillis`) | `snapshot/extract.ts` | `phaseBudgets.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_EXTRACT_LIMITS.maxLineBytes` | 100000 | bytes of one line; a longer line drops the file as `long-line` (the "1M-token line" case) | `snapshot/extract.ts:48` | `extract.test.ts:374` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.downloadMillis` | 120000 | milliseconds for the download phase (injected clock checked per received chunk, plus the real `AbortSignal.timeout` for a stalled body); equals `DEFAULT_DOWNLOAD_MILLIS`; refusal `timeout` | `phaseBudgets.ts` | `phaseBudgets.test.ts`, `snapshotLoader.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.extractMillis` | 120000 | milliseconds for decompress plus untar (`extractSnapshot`); equals `DEFAULT_EXTRACT_LIMITS.maxMillis`; refusal `extract-timeout` | `phaseBudgets.ts` | `phaseBudgets.test.ts` | NOT_VERIFIED on real repos |
| `DEFAULT_PHASE_BUDGETS.fileScanMillis` | 2000 | milliseconds for the content verdict of one kept file; per-file drop `scan-timeout` | `phaseBudgets.ts` | `phaseBudgets.test.ts` | NOT_VERIFIED on real repos |
| `MAX_PATH_BYTES` | 1024 | shared path-length cap of the shard formats and the extractor | `defShard.ts:14` | `defShard.test.ts:117` | NOT_VERIFIED on real repos |

## Defaults of `extractTar` called directly (NOT the production values)

`tar.ts` carries its own `DEFAULT_LIMITS`. `extractSnapshot` overrides every field except depth, path length and time, so
these differ from the production values above for entries, file bytes and kept bytes. They apply only to a caller of
`extractTar` that passes no limits (tests today).

| Constant | Value | Unit and meaning | Defined at | Status |
| --- | --- | --- | --- | --- |
| `TAR_DEFAULT_LIMITS.maxEntries` | 200000 | entries | `tar.ts:28` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxFileBytes` | 5000000 | bytes of one file | `tar.ts:29` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxKeptBytes` | 300000000 | total kept bytes | `tar.ts:30` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxStreamBytes` | 1000000000 | bytes read from the gunzipped stream; `extractSnapshot` sets it to `Number.MAX_SAFE_INTEGER` and relies on the gunzip cap | `tar.ts:31` | not production-effective |
| `TAR_DEFAULT_LIMITS.maxDepth` | 40 | path segments | `tar.ts:32` | equals production value |
| `TAR_DEFAULT_LIMITS.maxPathBytes` | 1024 | path bytes | `tar.ts:33` | equals production value |
| `TAR_DEFAULT_LIMITS.maxMillis` | 120000 | milliseconds | `tar.ts:34` | equals production value |
| `TAR_DEFAULT_LIMITS.maxScanMillis` | 2000 | milliseconds of one file's content scan | `tar.ts` | equals production value |

The pinning test also asserts these, so a change to a divergent default is a visible, reviewed edit.

## Cancel acknowledgement (<= 250 ms)

The 250 ms budget comes from the founder decisions of 2026-12-03 (items 4 and 9), ADR-0002 and threat model T7.

What the repository can show today, and what it cannot:

| Layer | Mechanism | Evidence | What it proves |
| --- | --- | --- | --- |
| Service worker to loader | none: `entrypoints/background.ts` derives no `AbortSignal` (a one-shot `runtime.onMessage` request has no disconnect event); `SwDeps.signal` stays unset | none | NOT_VERIFIED, and a known gap: a closed page does not cancel a download or extraction |
| Download (`loadSnapshot`, `readAll`) | `AbortSignal` aborts the fetch and cancels the pending body read | `snapshotLoader.test.ts:129-221`; logic bound in `snapshot/cancelLatency.test.ts` | the abort is observed with no timer, and no body chunk is pulled after it |
| Gunzip (`gunzipBounded`) | the `cancel` token is polled before every read of the inflated stream | `snapshot/cancelLatency.test.ts` | after the token turns true the stream errors with `cancelled`; at most one further inflated chunk is produced |
| Tar parse (`extractTar`) | the `cancel` token is polled before every entry, every stream chunk and every 64 KiB content-scan slice; the `signal` form also cancels a pending read | `tar.test.ts:335-389`, `extract.test.ts:469-485`, `snapshot/cancelLatency.test.ts` | extraction stops at the next chunk boundary, no chunk received after the flip is counted or consumed, no file from the cancelled entry is kept |
| Real wall clock | `tar.test.ts:335` asserts `< 250 ms` on a stalled stream with a real timer, on Node only | that one test | a Node smoke check, not a browser measurement |

`snapshot/cancelLatency.test.ts` states a LOGIC BOUND: with fake timers that are never advanced, cancellation
completes with no timer and no further chunk consumed. It is NOT a measurement of wall-clock latency in a real browser;
that stays NOT_VERIFIED (ADR-0006 lists the 250 ms acknowledgement as unmeasured).

## Findings (F1 and 5 addressed in CIB-26 follow-up; the rest reported, not changed)

1. Longest synchronous stretch (F1, closed by the slice bound; wall clock NOT_VERIFIED). `contentVerdict` (`tar.ts`) used to
   scan a whole kept file with no cancel polling. A copy run in Node 24.20 on a worst-case 4 MiB file (every line just
   under `maxLineBytes`, so the scan cannot exit early) took 205-216 ms over five runs on a single Node host, about 85% of
   the 250 ms budget; at `TAR_DEFAULT_LIMITS.maxFileBytes` (5 MB) it would exceed 250 ms. `extractTar` now calls
   `contentVerdictCooperative`: a file longer than `SCAN_SLICE_BYTES` (64 KiB) is scanned in slices, the cancel token or
   abort signal is polled before each slice and one event-loop turn is yielded between slices, so a cancel delivered as
   a message can be observed. The line run carries across slice boundaries and the verdicts are identical (differential
   test in `tar.test.ts`). The unpolled stretch is now one slice, 1/64 of the 4 MiB file, which is roughly 3 ms of the
   measured Node scan; that figure is scaled from one host, not measured. Logic bound: `snapshot/cancelLatency.test.ts`
   case (iv). Real browser, slower device and mobile wall-clock latency stays NOT_VERIFIED. A file of at most one slice,
   or a run with no token, takes the unchanged path (no extra poll or yield).
2. Time cap is per phase. The download timeout signal does not reach extraction, which starts its own 120 s timer, so
   one load can take about 240 s before the time cap fires.
3. Two default sets exist (see the second table), and the fetcher default (200 MB) differs from the loader's (64 MB).
   `ratioGraceBytes` is repeated as a literal at `snapshot/extract.ts:167`.
4. The path cap counts the raw path including the wrapper directory name (`normalizePath` compares the raw bytes).
5. The `tar.ts` header comment used to say an `AbortSignal` cancels a pending read immediately; the production path passes
   only the polled `cancel` token to `extractSnapshot`, so there the acknowledgement is at the next chunk boundary or, in
   a file scan, the next 64 KiB slice. The header comment now says so.
