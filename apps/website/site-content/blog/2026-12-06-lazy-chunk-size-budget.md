---
title: Keeping the size budget with a 5 KiB bootstrap and one 17 KB lazy chunk
slug: lazy-chunk-size-budget
---

A content script runs on every github.com page, so its size is a cost paid whether or not you ever click. The project
sets three limits: a 5 KiB gzip bootstrap, a 50 KiB total for bootstrap plus lazy chunk, and a 17920 B limit for the
chunk alone. This post shows the measured sizes, how the limit was chosen and how thin the margin now is.

<!-- truncate -->

## Why two files

The original plan was a small content script that loads a larger chunk on first use. The build tool, WXT 0.21.5, emits
each content script as one self-starting file. A dynamic import inside it was lazily executed, not lazily delivered, so
the bytes still arrived on every page. ADR-0009 fixed that by building `lazy.js` as a separate entry, listing it as the
only web-accessible file for `https://github.com/*`, and importing it from the bootstrap after the first trusted user
intent.

On a fixture page in hosted Chrome, `lazy.js` is not requested before that intent and is requested exactly once after
it. The page-load cost is the bootstrap: 2151 B gzip.

## One chunk or two

Two designs were measured in hosted CI with inert stubs: a single chunk (A), and a small core plus an advanced chunk
loaded on demand (B).

| Design | Gzip |
|---|---|
| A, one composed chunk | 15369 B |
| B, core 7237 B plus advanced 10055 B | 17292 B (1923 B more than A) |

The founder chose A on 2026-12-06. Stubs under-state a real build, so the limit adds a margin: 15369 × 1.15 = 17674,
rounded up to the next multiple of 256, gives 17920 B.

## The gate change

PR #246 changed one constant, `LAZY_CHUNK_BUDGET_GZ_BYTES`, from 4096 to 17920. The 5 KiB bootstrap gate and the 50 KiB
aggregate are untouched. The file is a protected path, so the pull request states its authority. An independent review
of the exact head confirmed the arithmetic, found no test pinning 4096 and noted stale "4 KiB" mentions in
documents as a low-priority follow-up.

## Measured, not estimated

Gzip by `zlib.gzipSync` level 9 on a hosted Linux runner, one row per `chrome-e2e` run:

| Pull request | Run | `lazy.js` gzip | `content.js` gzip |
|---|---|---|---|
| #243 click path | 47595252251 | 7231 B | 2151 B |
| #244 usages, index offer, touch toggle | 47597287675 | 17311 B | 2151 B |
| #250 panel hardening | 47599147800 | 17386 B | 2151 B |
| #251 indexing view | 47600483890 | 17315 B | 2151 B |
| #252 Show more | 47601998438 | 17394 B | 2151 B |
| #268 usages rows and row click | 47647126048 | 17394 B | 2151 B |

The usages producer (#267) runs in the offscreen document and service worker, so the chunk did not grow with it. The real chunk came in 12.6 percent above the stub estimate. The 15 percent margin held. Headroom at the largest row is
17920 − 17394 = 526 B, about 2.9 percent. The next feature that adds more than that has to remove something or argue for
a higher limit in an ADR-0009 note; the source comment says raising it again needs one.

Keeping the chunk honest took small refactors. For example #245 moved a path-safety helper into its own file so the
usages parser would no longer drag the analyzer protocol and snapshot module into `lazy.js`. It changed no behaviour.

## What the budget does not tell you

- It is a size, not a cost. First-use latency, parse time and heap of the chunk in a real browser have not been
  measured (NOT_VERIFIED).
- Gzip here is not the browser's transfer encoding and not the zip size. The zip of run 47598502976 is 1,412,707 B.
- Install size is larger and reported separately: `background.js` is 25546 B gzip and the offscreen bundle with the
  TypeScript compiler is 1,333,368 B gzip against a 1,600,000 B budget. A Python engine adds files that are not in the
  TypeScript-only zip.
- The 30 KiB mobile initial-JavaScript target counts only the bootstrap. No mobile measurement exists.

The size page in the Evidence section lists the same figures with their run links.

Status: a draft for founder review. Authorship and disclosure rules for the blog are an open question (ADR-0015, section
12); this post was drafted with AI assistance and has no named author.
