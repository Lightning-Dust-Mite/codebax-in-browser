---
title: Third-party notices
sidebar_position: 22
---

The website is built with open-source packages that are installed as development dependencies of `apps/website`. They are
not shipped in the browser extension. Each package keeps its own licence file inside its package; this page records the
notices that need attribution.

## caniuse-lite (CC-BY-4.0)

The build uses `caniuse-lite` (via browserslist) for browser-support data. The data is derived from the Can I use database
by Alexis Deveria and contributors, <https://caniuse.com>, and is licensed under the Creative Commons Attribution 4.0
International licence: <https://creativecommons.org/licenses/by/4.0/>. The data is a build-time input; the website output
does not include it.

## Other licences in the website dependency tree

Besides MIT, ISC, Apache-2.0, BSD-2-Clause and BSD-3-Clause, the tree contains packages under MIT-0, BlueOak-1.0.0, CC0-1.0,
0BSD and Python-2.0. All of these are permissive licences. No strong copyleft licence is present; the only weak-copyleft entries are the MPL-2.0 lightningcss packages, which are build-time website tooling and not part of the extension. The licence review, with
per-package evidence, is recorded in the CIB-84 pull request.
