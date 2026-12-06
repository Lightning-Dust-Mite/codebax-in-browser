---
title: Architecture overview
sidebar_position: 8
---

This page shows how the extension is put together. Each diagram is labelled "Illustration (conceptual)": it is drawn by
hand to explain a mechanism, it is not generated from the code, and it leaves details out. Each diagram has a table
beside it with the same content. Statements were checked against the source at `main` `063af8a`; the decision records
give the reasons (see the [ADR index](../adr/index.md)).

## 1. From dormant bootstrap to analysis

![Illustration (conceptual): content.js bootstrap, lazy.js chunk, service worker, offscreen document](/img/architecture/bootstrap-chain.svg)

| Step | Part | What it does |
|---|---|---|
| 1 | `content.js` bootstrap | Matches `https://github.com/*`. On a supported blob route it only listens for a first modifier key or pointer over the code lines. It uses the Navigation API for soft navigation, with no polling and no timers. 2151 B gzip. |
| 2 | Trusted intent | The first user-made event over the code lines. A script-made event does not count. |
| 3 | `lazy.js` | One separate file, web accessible to `github.com` only. The bootstrap loads it with `import(browser.runtime.getURL("/lazy.js"))`. It holds the click handling, lookup, navigation guards and the usages panel. |
| 4 | Service worker | Answers a shard request from the shard store after checking the sender and resolving the commit. It keeps no state that a restart would lose. |
| 5 | Indexing, on request only | The user presses "Index this version". The service worker downloads one commit, the offscreen document analyses it, and the shards go to IndexedDB. For Python, the offscreen document builds one `pyWorker.js` worker, and only in a build that includes an engine. |

Limits:

- The offscreen document is created for a job and closed after it. That lifecycle is observed in hosted Chrome
  (`offscreen-document-closed-after-job`). Memory reclamation to the OS is NOT_VERIFIED.
- The Python path is not wired into clicks in the TypeScript-only build.

## 2. The exact-commit navigation chain


![Illustration (conceptual): six checks from a trusted click to one same-commit permalink](/img/architecture/exact-commit-chain.svg)

| Check | Part | Failure result |
|---|---|---|
| 1. Trusted gesture | `gesture.ts`, `definitionController.ts` | Click left to the page |
| 2. Lookup | `chunk.ts`, `transport.ts` | "Unavailable" outcome |
| 3. Identity equals the page now | `pageHint.ts`, `navigate.ts` | Stale chip, no navigation |
| 4. Mint a one-use capability | `navTarget.ts`, `navigate.ts` | No capability |
| 5. Commit | `navigate.ts` | Refused, capability spent |
| 6. Sink | `sink.ts` | Throws, reported as "may not have completed" |

A cross-file jump is one hard load of `/owner/repo/blob/<40-hex commit>/path#Lnn`. A same-file jump scrolls. The blog
post "Why a click can never take you to the wrong commit" explains each check and what review found.

The two trusted-event rules, in short: a definition click must be a real user event with Cmd (Mac) or Ctrl and nothing
else, and a usages row must be activated by the user's own click or Enter. A script's `dispatchEvent` or `.click()` is
never trusted.

Limits: observed on a fixture page in hosted Chrome only. Live github.com, soft navigation, a Mac and real devices are
NOT_VERIFIED. The commit hint is read from GitHub's embedded page data, which is a dated assumption about GitHub's
page.

## 3. Find Usages: from index to row click

![Illustration (conceptual): reference shards are derived and stored with the snapshot, then answered and clicked](/img/architecture/usages-path.svg)

| Step | What happens |
|---|---|
| Derive | For a complete TypeScript verdict only, the analyzer derives reference shards (CBXR) and a coverage record from its own definition shards. A partial verdict stores none. Abstained occurrences are counted, never listed. External targets never become repository rows. |
| Store | The service worker stores the reference shards (`/r/<path>`) and the coverage record (`/c/refs`) in the same transaction as the definition shards, under the snapshot keyed by the commit. There is no new message type and no schema change. |
| Answer | `sw/usagesQuery.ts` checks the sender, resolves the commit, compares it with the page's hint, reads only that commit's snapshot and replies with `sha`, `path` and rows (paths and positions, no source text). If it cannot prove "no usages" it answers `unknown` or `partial`, never `none`. |
| Show | The panel is mounted in a closed shadow root, so a page script cannot query or click a row. Rows are bound to their data in memory, not to attributes. |
| Jump | A row jump needs the user's own trusted click on the same row (its pointerdown included) or Enter, a path through the panel host, a live user activation and a single use. It then follows the mint, commit and sink chain of the previous section. |

Limits: TypeScript only; the Python reference producer is a later slice. The producer was missing until PR #267: before
it, hosted runs showed Find Usages answering `unknown` with no rows. Rows and an exact-permalink row click are observed on
a fixture page only (run 47647126048). A row in the displayed file (a within-page jump), live github.com and real devices
are NOT_VERIFIED. Rows carry no commit attribute in the DOM, so which commit a row targets is established by the
navigation chain and its unit tests, and by the one permalink the run observed.

## 4. The data-flow privacy boundary

![Illustration (conceptual): what stays in the browser and what crosses to two GitHub hosts](/img/architecture/privacy-boundary.svg)

| Data | Where it goes |
|---|---|
| Page URL and commit hint | From the page to the extension's service worker, for a lookup |
| Commit resolution requests | Service worker to `api.github.com`, without credentials |
| One commit's source | `codeload.github.com` to the service worker, only after the user asks to index |
| Source text, analysis results, the index | Stay in the browser: offscreen document and IndexedDB |
| Line text | Not stored in shards |

The extension-pages policy is `default-src 'none'; script-src 'self'; object-src 'self'; connect-src
https://codeload.github.com https://api.github.com`. The only host permission is `codeload.github.com`. Requests in
`githubApi.ts` and `fetcher.ts` use `credentials: "omit"`, so only public repositories can be resolved.

Limits:

- The policy allows the two GitHub hosts, so it is not zero network, and content scripts follow the page's policy.
- "No prohibited network request" is observed in hosted fixture runs. It is not a containment proof, and live github.com
  is NOT_VERIFIED.
- The user-facing statement is on the [Security and Privacy](../security-and-privacy.md) page, which another author owns.

## Where to read more

[Quality gates](./quality-gates.md) lists the checks that keep these properties from drifting. The
[evidence index](../evidence/index.md) lists what was measured.
