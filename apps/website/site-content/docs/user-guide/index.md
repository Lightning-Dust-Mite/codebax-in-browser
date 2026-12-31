---
title: User Guide
sidebar_position: 1
description: What RefWing can do today, how to use each feature and where it stops.
---

This guide describes every feature the Developer Preview has today. Each page says what the feature does, how to use it, what you will see and what its limits are.

## Live site status

On 2026-12-07 an interim preview build was tested once on the live github.com site, in Chrome on a Mac, on `sindresorhus/ky`. Go to Definition, indexing, Cancel and the Back note worked there. The out-of-date note appeared once (partly verified). Accuracy has not been measured. Windows, Linux and phones were not checked. Details: [Quick Start](../quick-start.md) and [Known limitations](../limitations.md).

## How to read the status labels

Every feature carries one of these labels. They mean exactly this:

| Label | Meaning |
|---|---|
| **Seen on the live site** | Seen working in the 2026-12-07 live test described above. |
| **Checked on a fixture** | An automated test drove a real Chrome browser against a fake GitHub page and saw it work. Not seen on the live site. |
| **Available, NOT_VERIFIED** | Built in and unit-tested, but nobody has seen it work in a real browser. It may still work. Please tell us. |
| **Not yet available** | Not built, or switched off in this build. |

("Fixture" means a small made-up page and repository used by automated tests. NOT_VERIFIED means untested in the setting that matters.)

## The features

*On a phone, scroll the table sideways.*

| Feature | Page | Status |
|---|---|---|
| Cmd-click Go to Definition | [Go to Definition](./go-to-definition.md) | Seen on the live site, for definitions found in a partial index. Member accesses are not resolved. |
| Alt-click Find Usages | [Find Usages](./find-usages.md) | Seen on the live site only as "Usages could not be determined" for a partial index. Usage rows: checked on a fixture only. |
| "Index this version", progress and Cancel | [Index this version](./index-this-version.md) | Seen on the live site |
| Back note | [Back and out-of-date notes](./back-and-out-of-date.md) | Seen once on the live site (same-file jump) |
| Out-of-date note and Refresh | [Back and out-of-date notes](./back-and-out-of-date.md) | Partly seen on the live site (once, one path; Refresh reloads the whole page) |
| Touch "Navigate" toggle and bottom sheet | [Touch Navigate toggle](./touch-navigate.md) | Available, NOT_VERIFIED |
| Index storage settings page | [Index storage](./index-storage.md) | Available; listing, clearing and restart seen in an installed Chrome; Firefox NOT_VERIFIED |
| Does nothing off file pages | [When it stays quiet](./when-it-stays-quiet.md) | Checked on a fixture |
| Python navigation | [Limitations](../limitations.md) | **Not yet available** |
| Firefox, Safari, Chrome Web Store | [Limitations](../limitations.md) | **Not yet available** |

## Terms used in this guide

- **Commit, version, snapshot.** These mean the same thing here: one saved state of a repository. Each commit has a 40-character
  ID such as `1234567890abcdef...`. A file page on GitHub shows a file at one commit.
- **Index.** A private lookup table the extension builds on your computer, listing where names in the code are defined. It is
  built per commit.
- **Partial index.** The extension had only part of the information it could use. It says so and may miss some definitions.
