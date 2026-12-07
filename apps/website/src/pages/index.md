---

title: Codebax in Browser
description: Local-first go to definition and find usages for TypeScript on GitHub. Developer Preview.
---

# Codebax in Browser

Local-first go to definition and find usages for TypeScript on GitHub. Developer Preview.

Codebax in Browser is a Chrome extension that adds Go to Definition and Find Usages to TypeScript file pages on github.com, and runs on your own
computer. It builds a private lookup table of your code on your machine, so a click can take you to the exact place a name is defined or used, at the
commit you are looking at, without an IDE. It is a Developer Preview: TypeScript only, not in any store, and not ready for release. **Known problem:** the current build shows nothing on the live github.com site yet (it worked only on a test page); a fix is in progress.

<a class="button button--primary button--lg" href="/docs/quick-start">Start with Quick Start</a>

![A plain page listing three usages: src/main.ts line 1, src/main.ts line 4 and src/util.ts line 7, with the declaration at src/util.ts line 1.](/img/preview/usages-panel-desktop.png)

_Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383)._

Read more: [Quick Start](/docs/quick-start), [User Guide](/docs/user-guide/) and [Known limitations](/docs/limitations).
The documentation site is public. Only the preview build is limited to controlled testing.
