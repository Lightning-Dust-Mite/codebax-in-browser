---
title: Not verified
sidebar_position: 4
---

This page lists what the project does not know yet. It exists so that a missing result is visible instead of implied.
Each item is NOT_VERIFIED (no evidence) or NOT_RUN (nothing was executed). None of them is a failure; none is a pass.

For what these gaps mean for a user, see [Limitations](../limitations.md) and [Security and Privacy](../security-and-privacy.md).

## Product behaviour

| Item | Status | Why |
|---|---|---|
| Behaviour on live github.com: real DOM, real CSP, real network | NOT_VERIFIED | Hosted runs use a fixture page and a fake API. The DOM and CSP are a dated approximation. |
| Soft navigation on live github.com (file tree, Back/Forward) | NOT_VERIFIED | The fail-closed behaviour is checked on a fixture only (PR #274: `history.pushState`, unchanged embedded data). GitHub's own client navigation is not exercised (`live-soft-navigation-fails-closed`). |
| Row selector fix (PR #272) on live github.com | NOT_RUN | Merged and checked on the fixture. The live re-check was not run: the host network stalled on the Chrome for Testing download. |
| A usages row in the displayed file jumps within the page | NOT_VERIFIED | Not exercised in the fixture run. |
| Find Usages for Python | NOT_VERIFIED | Only the TypeScript reference producer is wired (PR #267). |
| Which commit a row targets, read from the DOM | NOT_VERIFIED | Rows carry no commit attribute; the navigation chain and its unit tests cover it, and one exact permalink was observed. |
| The lazy chunk body executed | NOT_VERIFIED | Parsing is observed; evaluation has no effect visible to the page yet. Step `chunk-body-executed`. |
| Touch Navigate toggle and bottom sheet; index offer progress and cancel UI | NOT_VERIFIED | Not exercised in real Chrome. |
| Mac behaviour (Cmd versus Ctrl detection), Firefox, Safari | NOT_VERIFIED | Not claimed. |
| Real-device behaviour and performance | NOT_VERIFIED | A hosted Linux runner is not evidence for a device. |

## Quality targets

| Item | Status | Why |
|---|---|---|
| Accuracy of definitions and references, either language (Gate B) | NOT_RUN | No accuracy measurement is reported. |
| Cold click within 100 ms on real github.com | NOT_VERIFIED | No measurement of the wired product click path on live github.com is reported. |
| Idle memory within 30 MiB per tab | NOT_VERIFIED | Hosted heap figures are informational only. |
| Release readiness | not claimed | `READY_FOR_RELEASE` is false. |

## Supply chain and distribution

| Item | Status | Why |
|---|---|---|
| Licence compliance for external distribution | NOT_RUN | An inventory exists; it is not legal clearance. |
| Reproducible build of the installable zip | NOT_VERIFIED | A sha256 identifies a file; it is not a signature. |
| Vulnerability gate against a real audit report | NOT_VERIFIED | Only synthetic fixtures were evaluated. |
| Python-capable downloadable build | NOT_VERIFIED | Packaging exists; upload is off by default and no artifact was found. |
| Website build in CI | NOT_RUN | No hosted job builds `apps/website`. |

## Security evidence limits

- The chunk lint reads raw text. Identifier escapes and names built from strings are not detected. The runtime guards
  are the control, and they are verified on a fixture only.
- "No prohibited network request" is a finite negative observed in one Chrome version in one run. It is not a
  containment proof. The extension-pages policy permits `api.github.com` and `codeload.github.com`.
- Reviewers' tracked Lows on the click path (PR #243 review) include that a NOT_VERIFIED fixture step does not fail the
  run, and that file names containing a literal percent sign are refused (fail closed). They were recorded, not
  resolved by that review.
