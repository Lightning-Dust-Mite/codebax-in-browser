---
title: Evidence
sidebar_position: 20
---

Evidence pages state what was measured, with which tool and revision, and how to repeat it. A value that was not
measured is NOT_VERIFIED or NOT_RUN. Nothing here claims a release, or an accuracy comparable to an IDE's.

## Status words

| Word | Meaning |
|---|---|
| PASS | The named check ran at the named revision and passed. It says nothing beyond that check. |
| FAIL | The check ran and failed. |
| NOT_RUN | The check was not executed. |
| NOT_VERIFIED | No evidence exists, or the evidence does not cover the claim. |
| DEFERRED, WAIVED, BLOCKED | Recorded with a reason on the ticket. |

Looking for how to use the extension? See the [Quick Start](../quick-start.md) and the [User Guide](../user-guide/index.md).

## Pages in this section

- [Claims and evidence](./claims.md): each claim, the evidence for it, how to reproduce it and its status.
- [Size budgets](./size-budgets.md): measured gzip sizes by run, against each budget.
- [Not verified](./not-verified.md): what the project does not know yet.

## Rules this section follows

- A hosted CI run is cited by run id and head commit. Artifacts expire after 7 days, so use the run page and the logged
  lines, not the artifact link.
- Fixture evidence is labelled fixture. It is never reported as live github.com.
- A local run that stands in for required CI is never reported as CI.
- A benchmark is listed only when real measured data exists. Anything simulated is labelled simulated.
- A passing gate is not proof of safety. Each page states the limits.

## Canonical source documents

These links go to the canonical documents on GitHub; raw measurement files and run logs are not republished here.

- [Discovery results](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/RESULTS.md)
- [Quality gates](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/QUALITY-GATES.md)
- [Hosted Chrome end-to-end checks](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md)
- [Dependency licences](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/DEPENDENCY-LICENSES.md)
- [Python engine licence inventory](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/PY-ENGINE-LICENCE-INVENTORY.md)
- [Python engine evaluation](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/py-engine/EVALUATION.md)
