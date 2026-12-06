---
title: Developer documentation
sidebar_position: 1
---

This section is for engineers who want to build, test or change codebax-in-browser. It is not the user guide. If you
only want to try the extension, use the user-facing pages of this site (Quick Start and User Guide).

Status: Developer Preview. Nothing here is a release claim. Where something was not measured it says NOT_VERIFIED or
NOT_RUN, and it never says PASS.

## Pages in this section

- [Repository layout](./repo-layout.md): where each part of the code lives.
- [Build and test](./build-and-test.md): the commands, and which ones are heavy.
- [Hosted real-Chrome checks](./real-chrome-e2e.md): what the end-to-end harness proves and what it does not.
- [Quality gates](./quality-gates.md): what each automated gate enforces.
- [Installable build from CI](./ci-build.md): how to get the extension zip that a hosted run built.
- [Contributing](./contributing.md): pull requests only, independent review, and the protected paths.
- [Architecture overview](./architecture.md): three conceptual diagrams of how the pieces fit.

## Where the other audiences live

| You want | Go to |
|---|---|
| Why a design choice was made | [Architecture decision records](../adr/index.md) |
| What was measured, and how to repeat it | [Evidence](../evidence/index.md) |
| Stories from building it | [Blog](/blog/) |

The canonical Markdown for most engineering notes stays in the repository under `docs/engineering`. These pages
summarise it and link to it. When a summary and the source disagree, the source wins; please open an issue.
