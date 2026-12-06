---
title: User Guide
sidebar_position: 1
description: What Codebax in Browser can do today, how to use each feature and where it stops.
---

This guide describes every feature the Developer Preview has today. Each page says what the feature does, how to use it, what you will see and what its limits are.

## How to read the status labels

Every feature carries one of these labels. They mean exactly this:

| Label | Meaning |
|---|---|
| **Available, checked on a fixture** | The feature is built in. An automated test drove a real Chrome browser against a fake GitHub page and saw it work. |
| **Available, NOT_VERIFIED** | The feature is built in and has automated unit tests, but nobody has seen it work in a real browser yet. It may still work. Please tell us. |
| **Not yet available** | Not built, or built but switched off in this download. |

No feature in this preview has been checked on the live github.com site, on a Mac, or on a phone or tablet. See
[Known limitations](../limitations.md) for the full table.

## The features

| Feature | Page | Status |
|---|---|---|
| Ctrl/Cmd-click Go to Definition | [Go to Definition](./go-to-definition.md) | Available, checked on a fixture |
| Alt-click Find Usages panel | [Find Usages](./find-usages.md) | Panel opens (checked on a fixture). **Usage rows: not yet available** |
| "Index this version" and its progress view | [Index this version](./index-this-version.md) | Available, NOT_VERIFIED |
| Back chip, out-of-date chip and Refresh | [Back and out-of-date notes](./back-and-out-of-date.md) | Chip text and Refresh: available, NOT_VERIFIED. Back: available, NOT_VERIFIED |
| Touch "Navigate" toggle and bottom sheet | [Touch Navigate toggle](./touch-navigate.md) | Available, NOT_VERIFIED |
| Index storage settings page | [Index storage](./index-storage.md) | Available, NOT_VERIFIED |
| Does nothing off file pages | [When it stays quiet](./when-it-stays-quiet.md) | Available, checked on a fixture |
| Usages list, Show more, row jumps | [Find Usages](./find-usages.md) | **Not yet available** (planned) |
| Python navigation | [Limitations](../limitations.md) | **Not yet available** |
| Firefox, Safari, Chrome Web Store | [Limitations](../limitations.md) | **Not yet available** |

## Terms used in this guide

- **Commit.** A saved snapshot of a repository. Each commit has a 40-character ID such as `1234567890abcdef...`. A file page
  on GitHub shows a file at one commit.
- **Index.** A private lookup table the extension builds on your computer, listing where every name in the code is defined
  and used. It is built per commit.
- **Fixture.** A small, fake, made-up page and repository used by automated tests so results do not depend on the live
  internet.
