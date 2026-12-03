# ADR-0001: Build an independent extension, reuse analyzers (status: ACCEPTED with validation conditions; 2026-12-02)

## Context
Founder requirement (HVDL-39): precise, lightweight, local-first, in-place semantic navigation (definition, usages, hover) for Python + TypeScript on GitHub; extreme runtime efficiency. Evidence: discovery/RESULTS.md (all numbers below come from there, with caveats stated there).

## Options and evidence
| option | finding |
|---|---|
| Adopt Octohint | MIT, ~1.7k LOC, last commit 2024-09. Semantic only TS/JS/CSS; all else token matching (no Python). Injects a 138 KB-gz React content script on every github/gitlab/bitbucket page (2.7x the 50 KiB budget) and a 1.17 MB-gz service worker bundling TypeScript. Source build fails to load its content script on Chromium 143 (use_dynamic_url); with a patched manifest copy, Cmd+click did not navigate (n=1). No persisted/commit-aware index. => fails Python, runtime and (as built) basic function. |
| Contribute upstream | No commits since 2024-09-07 (maintainer activity otherwise unknown); required changes (dormant bootstrap, Python, persisted index, new storage) are a rewrite, not a patch. Rejected. |
| Fork | Equivalent to the rewrite with inherited architecture to undo. MIT permits borrowing ideas (@typescript/vfs pattern). Rejected. |
| GitHub native | Search-based panel (Definition/References "Search", scope "In this file"): correct in-file definitions in 3/3 tested, reference precision 2/6 on one symbol (docstring mentions), no cross-file definition from an import (n=4, one repo, pinned SHA and default branch identical). `github/stack-graphs` is archived (`gh api repos/github/stack-graphs` returned archived=true, pushed_at 2025-09-09, queried 2026-12-02). Gap supported for these samples only. |
| Sourcegraph | Per docs the extension only opens Sourcegraph; needs an instance with synced repos. Not local-first. Not hands-on tested. |
| OctoLinker / refined-github | Link/feature extensions, not semantic navigation (README/source-level reading; licence and activity metadata in RESULTS.md 'Licence and activity metadata'). OctoLinker last push 2023-10-02. Pattern references only. |
| Reuse components | YES: TypeScript compiler API/LS (Apache-2.0), pyright (MIT per npm package metadata and the repo LICENSE; GitHub API reports NOASSERTION; official `build:browser`), ty_wasm (MIT), pyrefly (MIT), scip-typescript (Apache-2.0), scip-python (MIT, pyright fork), SCIP schema (Apache-2.0). |
| Independent build | Chosen: own MV3 extension + own index/storage/runtime, analyzers reused. |

## Decision
Build `codebax-in-browser` independently as a public OSS monorepo (Apache-2.0 proposed, see licence matrix below), reusing existing analyzers and evaluating SCIP-compatible shard output; do not write compilers/type checkers.

## Falsifiers (the decision is wrong if any holds after the named test)
1. GitHub native (or another free tool) delivers cross-file, reference-precise Python+TS navigation on default branch, pinned SHA and PR diffs on a labeled corpus of >=300 independent occurrences per language (test: native-navigation re-run at scale, MVP1 first task). Then: contribute/redirect, narrow the pitch to commit/PR/local-first/footprint.
2. Browser pyright (+ our FS adapter) cannot reproduce native pyright output on pinned real repos, AND ty_wasm cannot meet the memory/release budget in an offscreen document. Then: free native companion earlier (MVP2) rather than weakening accuracy.
3. Cold-click on an already-indexed SHA cannot meet <=100 ms under the operational definition in ADR-0002 on real github.com. Then: record evidence, propose budget revision to the founder (never silent).
4. Idle aggregate incremental memory for one supported tab cannot be shown <=30 MiB (HVDL-39 section 10; attributing worker/offscreen/renderer memory), or analyzer processes cannot be shown reclaimed <=30 s after closeDocument (ADR-0002 V2). Same handling: evidence, optimization attempts, proposed revision to the founder, never silent.

## Licence matrix (public repo)
Apache-2.0 (proposed: patent grant; compatible with Apache-2.0 TypeScript/scip, MIT pyright/ty/pyrefly/octohint ideas). All bundled analyzers must keep their notices (third-party notices file). No copyleft dependency allowed in the extension bundle (CI licence gate).

## Consequences
Product value rests on cross-file/commit-aware precision + footprint, not on novelty of hover UI. SaaS remains parked; public repo never depends on private repo; future private repo consumes versioned public contracts/artifacts.

## Addendum 2026-12-04: falsifier 1 at scale through the github.com UI is NOT APPROVED (CIB-21)
Founder decision 2026-12-04: the proposed at-scale collection (thousands of automated github.com page loads and panel clicks to reach >=300 occurrences per language) is not approved. No login, no evasion of rate limits or anti-abuse controls, stop on any 429/403/captcha, and a founder authorization does not override GitHub's terms. Reasons and the measured state are in `docs/engineering/NATIVE-PANEL-DIAGNOSIS.md`.

Effect on falsifier 1: the test as written (native-navigation re-run at scale, >=300 occurrences per language, cross-file coverage) is NOT_VERIFIED / DEFERRED, never PASS. The decision itself is unchanged: nothing in the evidence shows that GitHub native delivers cross-file, reference-precise navigation. The small evidence we hold (6 smoke queries, 11 probe queries) is consistent with name-based, in-file-only answers and no definition for local variables and parameters in the cases seen, but is far too small to decide the falsifier and is not used as a verdict. Owner: founder. Trigger to reopen: a lawful at-scale source exists (an official documented API or dataset that exposes GitHub's navigation results, or a controlled repository set we own), or the founder separately approves a reviewed method after reading GitHub's terms. Until then the product claim that depends on it must be worded as unverified against GitHub native.
