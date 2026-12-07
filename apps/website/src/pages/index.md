---

title: Codebax in Browser
description: Local-first go to definition and find usages for TypeScript on GitHub. Developer Preview.
---

# Codebax in Browser

Local-first go to definition and find usages for TypeScript on GitHub. Developer Preview.

Codebax in Browser is a Chrome extension that adds Go to Definition and Find Usages to TypeScript file pages on github.com, and runs on your own
computer. It builds a private lookup table of your code on your machine, so a click can take you to the exact place a name is defined or used, at the
commit you are looking at, without an IDE. It is a Developer Preview: TypeScript only, tested on a Mac only, not in any store, and not ready for release. Results from an incomplete index are labelled "Partial index", and accuracy has not been measured yet.

<a class="button button--primary button--lg" href="/docs/quick-start">Start with Quick Start</a>

![A GitHub code page for HTTPError.ts. A note at the bottom right reads: Partial index: definition at source/errors/KyError.ts, line 8, with Open and Dismiss buttons.](/img/quick-start/definition-label.jpg)

_Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07._

Read more: [Quick Start](/docs/quick-start), [User Guide](/docs/user-guide/) and [Known limitations](/docs/limitations).
The documentation site is public. Only the preview build is limited to controlled testing.
