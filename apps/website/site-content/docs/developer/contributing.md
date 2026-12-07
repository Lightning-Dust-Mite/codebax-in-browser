---
title: Contributing
sidebar_position: 7
---

This describes how changes are made in practice. There is no CONTRIBUTING file in the repository yet, so each rule
below names the merged pull request or file it was read from. The project is Apache-2.0.

## Pull requests only

Every change goes through a pull request. Nothing is pushed to `main`. Work is split into small pull requests that
each carry one concern, for example #246 (one size constant) and #247 (one gate change) were separate.

## Commit and title format

- Commits: `<emoji> (<scope>): <imperative summary under 72 characters>`, one logical change each. A new or changed
  test is normally its own commit.
- Pull request titles: `[CIB-n] <emoji> (<scope>): <summary>`, as in #243 to #252.
- Branches follow `<release>/<ticket>/<type>/<short_summary>`, for example `mvp1/CIB-84/feat/docusaurus_scaffold`.

## Describe what you did and did not verify

Merged descriptions state what changed, why, how to verify, the hosted CI result at an exact head SHA, and a
`NOT_VERIFIED` list. Use the status words PASS, FAIL, BLOCKED, NOT_RUN, DEFERRED, WAIVED and NOT_VERIFIED, and never
write PASS for something that was not run. A local run that stands in for required CI is not reported as CI.

## Independent review of the exact head

A pull request that touches security-relevant code is not merged on the author's say-so. An independent reviewer
checks the exact head commit and posts a verdict. #243 stayed a draft until its exact-head security reviews were done.
Reviewers record findings that are not blocking as tracked Lows. The review of #247 first failed, found real bypasses
in the gate, and passed only after fixes; the engineering blog post "When our own security gate had holes" tells that
story.

## Protected paths

Do not edit these without explicit owner authorization, which the pull request must state:

- `apps/extension/src/gates/**`
- `apps/extension/src/lazy/containment.test.ts`
- `tools/quality-gates/**`
- `.github/workflows/**`

## Checks before you push

Run the checks in [Build and test](./build-and-test.md). CI also scans tracked files for local absolute paths and
credential-like strings, so do not paste log lines that contain a runner or home directory path.

## Merging

A pull request is merged with a merge commit (not squash or rebase) once required checks are green and the review
gates are satisfied. Merging is a separate step from reviewing.
