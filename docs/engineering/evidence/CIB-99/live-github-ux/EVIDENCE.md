# CIB-99 live github.com index-done UX (real live github.com)

Summary: with a build that serves partial Tier A results, indexing `ky@3541888` ends in "Partial index: definitions are shown only where
verified." with only Dismiss; the very next Cmd-click (no reload; a page marker survived) answers with the definition; Dismiss and Escape
remove the finished view; Open lands on `KyError.ts#L8` at the same commit. Overall status: **PASS** for the observed three modes
(`direct`, `dismiss`, `escape`; logs `index-done-*.log`). Tier A accuracy: **NOT_VERIFIED**. Tested commit and build checksum:
**NOT_VERIFIED** (see `../README.md`). Not a released build. Setup, browser, OS and licence: `../README.md`.

| # | Image | Step | Expected | Observed | Status |
|---|---|---|---|---|---|
| 1 | `01-unindexed-offer.jpg` | initial, not indexed | label "This version is not indexed yet." with Index this version / Dismiss | as expected | PASS |
| 2 | `02-index-view-start-dismiss.jpg` | index view before start | Start indexing and Dismiss | as expected | PASS |
| 3 | `03-indexing-progress-earlier-run.jpg` | indexing in progress | "Indexing" with Cancel | as expected; an EARLIER run (`desktop-05`, before this PR), shows the active state only; per-step progress text ("Indexing 27 of 98 files") is in the logs | PASS (earlier run) |
| 4 | `04-partial-complete-dismiss-only.jpg` | finished, partial | "Partial index: definitions are shown only where verified." with only Dismiss (no Try again, no Cancel) | as expected | PASS |
| 5 | `05-next-lookup-no-reload-open-dismiss.jpg` | next Cmd-click, no reload | "Partial index: definition at source/errors/KyError.ts, line 8." with Open / Dismiss, marker still set | as expected | PASS |
| 6 | `06-dismissed-and-escaped-same-end-state.jpg` | Dismiss, and Escape | finished view removed; identical result for both | as expected (the two images are byte-identical) | PASS |
| 7 | `08-opened-KyError-L8.jpg` | Open | `.../source/errors/KyError.ts#L8` at 3541888 (URL in the log, not in the image) | as expected; line 8 `export class KyError` shown | PASS |
| 8 | `09-cancelled-try-again-earlier-run.jpg` | cancel | "Indexing was cancelled." with Try again | as expected; EARLIER run | PASS (earlier run) |
| 9 | `10-limitation-string-token-no-notice.jpg` | Cmd-click on a string token | no Codebax feedback | GitHub's own Symbols panel only | KNOWN LIMITATION |

Remaining UI limitations (all visible above): GitHub's own Symbols panel still opens beside the result (the extension cannot prevent it
safely, see PR #290 item 5); a click on a non-symbol such as a string gives no message; the finished view does not say WHY a result is
partial (needs a wire change, recommendation only); `unavailable` has no Dismiss on purpose. Expected vs observed for the logs: see
`index-done-direct.log`, `index-done-dismiss.log`, `index-done-escape.log` (text transcripts of the same runs).
