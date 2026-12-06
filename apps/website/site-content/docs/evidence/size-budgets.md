---
title: Size budgets
sidebar_position: 3
---

All sizes are bytes of the built file, gzip level 9 by Node `zlib.gzipSync`, measured by `scripts/check-built.ts` on a
GitHub-hosted Linux runner. They are not browser transfer sizes and not zip sizes. Bootstrap, lazy chunk, engine and
zip are reported separately and never added into one number.

## Budgets enforced in the build

| Budget | Limit (gzip) | Where |
|---|---|---|
| Bootstrap (`content.js`) | 5120 B (5 KiB) | `BUDGET_GZ_BYTES` in `src/gates/size-gate.ts` |
| Lazy chunk (`lazy.js`) alone | 17920 B | `LAZY_CHUNK_BUDGET_GZ_BYTES`, raised from 4096 B by PR #246 |
| Bootstrap plus lazy chunk | 51200 B (50 KiB) | `CHUNK_BUDGET_GZ_BYTES` |
| Mobile initial JavaScript target | 30720 B | `MOBILE_INITIAL_TARGET_GZ_BYTES`, the bootstrap only |
| Offscreen scripts | 1600000 B gzip and 4800000 B raw | `OFFSCREEN_BUDGET_*` |

The 17920 B method: the composed single chunk measured 15369 B gzip in hosted CI (with inert stubs), times 1.15, rounded
up to a multiple of 256 B. Raising it again needs an ADR-0009 note.

## Measured by run

Each row is one hosted `chrome-e2e` run. The measured chunk is 17311 to 17394 B gzip against the 17920 B budget. The head is the pull request head commit the run built.

| Pull request | Head | Run | `lazy.js` raw | `lazy.js` gzip | `content.js` gzip | Real-Chrome verdict |
|---|---|---|---|---|---|---|
| #243 click path | `de58081` | [47595252251](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47595252251) | 19433 | 7231 | 2151 | PASS, 34 assertions |
| #244 usages | `6ce17b8` | [47597287675](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47597287675) | 51490 | 17311 | 2151 | PASS, 40 assertions |
| #248 fixture API | `2346129` | [47598502976](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502976) | 51490 | 17311 | 2151 | PASS, 43 assertions |
| #250 panel hardening | `fda4160` | [47599147800](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47599147800) | 51697 | 17386 | 2151 | PASS, 40 assertions |
| #251 indexing view | `366e57b` | [47600483890](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47600483890) | 51509 | 17315 | 2151 | PASS, 43 assertions |
| #252 Show more | `f3a080b` | [47601998438](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47601998438) | 51734 | 17394 | 2151 | PASS, 43 assertions |
| #268 rows and row click | `b5305bc` | [47647126048](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47647126048) | 51734 | 17394 | 2151 | PASS, 51 assertions |

Reading the table:

- The chunk grew from 7231 B to about 17.3 KB when Alt-click usages, the index offer and the touch toggle were added. The usages producer (PR #267) runs in the offscreen document and service worker, so it did not change the chunk; the latest run (47647126048) is the same 17394 B as #252.
- The largest measured chunk, 17394 B, leaves 526 B (about 2.9 percent) under the 17920 B budget. The next feature that
  adds more than that must either shrink something or raise the budget with a recorded reason.
- Bootstrap plus chunk at the largest row is 2151 + 17394 = 19545 B against 51200 B.
- The `main` branch tip has no `chrome-e2e` run of its own, because the workflow runs on pull requests. No row is
  presented as the figure for `main`.

## Other files in run 47598502976

| File | Raw | Gzip |
|---|---|---|
| `background.js` | 79623 | 25546 |
| `chunks/offscreen-*.js` (TypeScript compiler and libs) | 4006762 | 1333368 |
| `chunks/options-*.js` | 10649 | 4056 |
| Zip `codebax-extension-chrome-mv3.zip` | 1412707 | not applicable |

## Earlier figures, superseded

Before the click path was wired, `lazy.js` was 9760 B raw and 4060 B gzip against a 4096 B gate. The 15369 B figure was a
composed candidate built with inert stubs, so it under-stated the product. Both are kept in the decision record
(ADR-0009, founder decision P4-1) and are not current.

## Reproduce

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @codebax/extension exec wxt prepare
pnpm --filter @codebax/extension build
```

The build prints one `built file: <path> = <raw> B raw, <gzip> B gzip` line per file and fails if a budget is exceeded.
A local figure can differ from a hosted one; compare with the run page.

## Not measured

First-use latency, parse time and heap of the lazy chunk in a real browser; unpacked size; the Python engine's
gzip size; the TypeScript engine's size as a product number. All NOT_VERIFIED.
