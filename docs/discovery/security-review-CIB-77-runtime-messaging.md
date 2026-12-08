# Security review record: runtime-messaging allowance in the lazy chunk (CIB-77)

Status: **Implemented** (allowance merged); independent review of the gate: **PASS on record, transcribed here**; independent review of the wiring PR: **PASS on record, transcribed here**; review of today's tip: **NOT_VERIFIED**.
Written 2026-12-08 by an agent that did not perform any review. This file records what the repository and the pull-request threads show; it gives no verdict of its own. Sources are named so each line can be checked; the PR comments live on GitHub, not in the repository, so this file is their durable copy.

## 1. What was reviewed

| Item | Value |
|---|---|
| Change | `lintChunk` allowance for the lazy chunk: PR #247, `[CIB-77] 🔒 (gates): Allow three lazy-chunk navigation/messaging sinks` |
| Merge | `a2802f2223c41a8eabb6e7a265834f062068eeeb`, merged 2026-12-06T01:46:26Z |
| Reviewed head | `4dee2e1cdfdf884634b6d27d0ead6a314529424c` (the PR's `headRefOid`, an ancestor of the current tip) |
| Protected files touched | `apps/extension/src/gates/built-gate.ts`, `apps/extension/src/gates/chunk-gate.test.ts`, `apps/extension/src/gates/manifest-lint.ts`, `apps/extension/src/lazy/containment.test.ts`, `tools/quality-gates/tool-boundaries.mjs`, `tools/quality-gates/tool-boundaries.test.mjs` |
| Wiring of the send | PR #243, `[CIB-27] ✨ (wiring): Wire the TypeScript Go to Definition click path`, merged 2026-12-06T02:07:16Z; replaced the stub in `apps/extension/src/lazy/boot.ts` with `chrome.runtime.sendMessage(m)` (commit `427a000`) |
| Wiring reviewed head | `de5808137f09d8c72fe3c499c7bdbeca2d7320c1` |

## 2. What the allowance is (read from `apps/extension/src/gates/manifest-lint.ts` at the current tip)

- `LAZY_CHUNK_CALLS = { send: 1, assign: 1, reload: 1 }`: an upper bound of one `chrome.runtime.sendMessage(<identifier>)`, one `location.assign(<identifier>)` and one `location.reload()` in the whole chunk. `NO_CHUNK_CALLS` (all zero) is the default of `lintChunk`; `built-gate.ts` passes the lazy allowance for `lazy.js` only.
- `CHUNK_SEND` accepts exactly one bare-identifier argument and is not preceded by an identifier character or a (possibly spaced) dot.
- The allowed matches are replaced by `void 0` and every other deny rule then runs on the remainder, so a second send, an extra or literal argument, a callback, an alias, bracket access, `onMessage`, `connect`, `getURL`, `storage`, `tabs`, `id`, `browser.*`, `window.chrome` and a spaced or newline receiver still fail.
- The containment test pins each owner file: send in `lazy/boot.ts`, assign in `lazy/sink.ts`, reload in `lazy/refresh.ts` (PR #247 description).
- Authorization trail: the PR #247 description states "Product decision approved (founder, 2026-12-06). Protected paths committed under the operator's native commit approval. Merge is a separate step through the owner merge gate." The operator request that preceded it is a campaign working document outside this repository. No other in-repository authorization record exists; this file does not add one.

## 3. Independent review of the gate (PR #247), transcribed

Source: PR #247 issue comment `7449431303`, 2026-12-06T01:46:05Z, posted under the repository owner's account. Quoted verbatim:

> OWNER-MERGE-REVIEW head=4dee2e1cdfdf884634b6d27d0ead6a314529424c verdict=PASS blocking=0 reviewer=independent-agent-ae054dc73b7601012
>
> Fresh adversarial review of the exact head after an earlier FAIL at 40b1d0a (B1 spaced-receiver bypass of the allowance, B2 quadratic for+whitespace rule). Both fixed and re-verified on a scratch copy (old regexes reproduce B1 and ~37 s; new head 12 ms at 200k, 113 ms at 2M). No bypass of the count/allowance or owner pins found; no ReDoS; no false positive on real chunk shapes. Hosted checks and real-chrome pass at this head. Low/info tracked: `<!--`, `-->` and `with` are not denied (lazy.js is loaded as an ES module so they are syntax errors); accepted raw-text-lint limits (identifier escapes, history/navigation aliases, dispatchEvent click, string-built names) with the runtime guards as the control.

Reading of the record:

- The review names the exact head that merged (`4dee2e1`), and that head equals the PR's `headRefOid`.
- An earlier review at `40b1d0a` FAILED with two findings (B1 spaced-receiver bypass, B2 quadratic `for` plus whitespace rule). The text of that earlier FAIL is **not** in the PR thread and was not found; only this summary of it exists. Fix commits in the PR: `9827c99` (reject spaced receivers, make the `for` rule linear) and `4dee2e1` (regression controls).
- Tracked low and info residuals are accepted raw-text-lint limits, not fixes: identifier escapes, history or navigation aliases, `dispatchEvent` click, string-built names. The stated control for them is the runtime guards, not the lint.
- After the reviewed head, one commit touched a protected test: `86623ed` (timing bounds for five load-sensitive tests). Its diff to `chunk-gate.test.ts` only adds a per-test timeout of `regexes.length * 15_000 + 15_000` ms to one `it.each`; no assertion was changed (read from `git show 86623ed`). No later commit touched `manifest-lint.ts`, `built-gate.ts` or `containment.test.ts` (`git log a2802f2..HEAD` on those paths is empty; `chunk-gate.test.ts` is touched only by `86623ed`).

## 4. Independent review of the wiring (PR #243), transcribed

PR #247's file list does not include `lazy/boot.ts`; the stub was removed by PR #243. Source: PR #243 issue comment `7449692166`, 2026-12-06T02:06:52Z. Quoted verbatim:

> OWNER-MERGE-REVIEW head=de5808137f09d8c72fe3c499c7bdbeca2d7320c1 verdict=PASS blocking=0 reviewer=independent-agent-afcffea9f476d3e9c
>
> Independent adversarial security review of the exact head: wrong-commit navigation chain traced end to end (sameCommitUrl only builder; identity frozen and rechecked at mint and commit with no await before the sink; sink requires same-origin 40-hex permalink in the displayed repo and rejects dot segments, encoded separators, %25, NUL, backslash, control chars; epoch drops stale replies; trusted-click and user-activation checks; validateSender unchanged; dormant off blob pages). e2e harness allowance limited to GET from this extension service worker to the fixture repo on api.github.com, page-origin requests still prohibited. No protected paths touched. 7/7 hosted checks pass at this head. Tracked Lows: allowance not strictly count-1/exact-path; shard-request step NOT_VERIFIED does not fail the run; filenames containing a literal percent are refused (fail closed); boot-level negative control for click-then-route-change would be stronger; document expando relies on isolated world.

Reading of the record: this review is of the navigation and identity chain with `validateSender` unchanged. The send path (`chrome.runtime.sendMessage` and the service-worker handler) is covered only as far as "validateSender unchanged" and the e2e allowance; it contains no forged-message test run against the real handler. At that time the harness step `shard-request-reaches-service-worker` was NOT_VERIFIED; it is PASS in the run recorded in `docs/engineering/RUNTIME-MESSAGING-ROUNDTRIP-CIB-77.md`.

## 5. Sender validation and forged messages (static read; no new run)

- `validateSender` in `apps/extension/src/messages.ts` is covered by unit tests in `apps/extension/src/messages.test.ts` (the ADR-0009 T-L3 text states: extension id, frame 0, a tab, a github.com origin, the sender URL equal to the request href; the manifest has no `externally_connectable`). I did not re-run these tests.
- The lazy chunk registers no `onMessage` listener and no `connect`: the lint rejects both (`chunk-gate.test.ts`, "runtime.connect", "runtime.onMessage" negative controls).
- Refresh: the stale chip ignores a click whose `isTrusted` is not exactly `true` (`lazy/surface.ts`, `staleChip.test.ts`) and `boot.ts` additionally requires `navigator.userActivation.isActive` before `reloadPage()`. This closes the "trusted Refresh not enforced" gap that ADR-0009 listed while the allowance was proposed.

## 6. Criterion status for the review item of CIB-77

| Criterion text | Status | Basis |
|---|---|---|
| Independent exact-head security review passes (gate edit) | **PASS on record** | PR #247 comment `7449431303`, head `4dee2e1`, blocking=0, after an earlier FAIL at `40b1d0a` |
| Independent exact-head review of the send wiring | **PASS on record, partial coverage** | PR #243 comment `7449692166`, head `de58081`; covers the navigation and identity chain; the send is covered through "validateSender unchanged" |
| Review of the current `mvp-1.0` tip (`3e1a859`) | **NOT_VERIFIED** | no review was run on it; the gate files are unchanged since the merge, `boot.ts` and `transport.ts` changed after #243 (for example `d523866`, `bccf2a0`, `0b2b6a1`) and is not covered by a CIB-77 review |
| Forged-message tests against the real service-worker handler | **NOT_RUN** (by this record) | ADR-0009 lists them as owed; unit tests of `validateSender` exist, a real-handler forged-message run was not found |
| Allowance is "exactly one narrow send call, no broader allowance" | **Broader than the ticket text** | the gate also allows one `location.assign` and one `location.reload` (founder design approval P2-3 and P3-1, ADR-0009 Option A); the ticket text of 2026-12-04 predates that decision and was not updated |

Limits that stay open (not claimed by this record): lint on raw text is not a proof of runtime safety (the reviewer's own accepted residuals above); the minified `lazy.js` forms are exercised only by the built gate of CI and the hosted run, never on live github.com in this record.
