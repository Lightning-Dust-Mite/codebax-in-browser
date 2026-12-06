---
title: User Guide
sidebar_position: 1
description: What Codebax in Browser can do today, how to use each feature and where it stops.
---

This guide describes every feature the Developer Preview has today. Each page says what the feature does, how to use it, what you will see and what its limits are.

## Live site status

Every feature below was seen working on a test page only. In the first live check (2026-12-06, an older build) none of them showed anything on github.com. A fix for the cause (the code-row selector, PR #272) is merged and checked on the test page. Whether it works on the live site is NOT_VERIFIED: the live re-check has not been run (NOT_RUN), because the machine that was to run it could not reach the Chrome for Testing download.

## How to read the status labels

Every feature carries one of these labels. They mean exactly this:

| Label | Meaning |
|---|---|
| **Available, checked on a fixture** | The feature is built in. An automated test drove a real Chrome browser against a fake GitHub page and saw it work. |
| **Available, NOT_VERIFIED** | The feature is built in and has automated unit tests, but nobody has seen it work in a real browser yet. It may still work. Please tell us. |
| **Not yet available** | Not built, or built but switched off in this download. |

In the words of the [status table](../limitations.md): "checked on a fixture" means PASS, "NOT_VERIFIED" means NOT_VERIFIED, and "not yet available" means NOT_AVAILABLE. Nothing here has been checked on the live github.com site, a Mac or a phone.

## The features

*On a phone, scroll the table sideways.*

| Feature | Page | Status |
|---|---|---|
| Ctrl/Cmd-click Go to Definition | [Go to Definition](./go-to-definition.md) | Available, checked on a fixture |
| Alt-click Find Usages panel and usage rows | [Find Usages](./find-usages.md) | Available, checked on a fixture, including the jump from a row to another file. Same-file jump and Back note: NOT_VERIFIED |
| "Index this version" and its progress view | [Index this version](./index-this-version.md) | Available, NOT_VERIFIED |
| Out-of-date chip | [Back and out-of-date notes](./back-and-out-of-date.md) | Available, checked on a fixture |
| Back chip and Refresh button | [Back and out-of-date notes](./back-and-out-of-date.md) | Available, NOT_VERIFIED |
| Touch "Navigate" toggle and bottom sheet | [Touch Navigate toggle](./touch-navigate.md) | Available, NOT_VERIFIED |
| Index storage settings page | [Index storage](./index-storage.md) | Available, NOT_VERIFIED |
| Does nothing off file pages | [When it stays quiet](./when-it-stays-quiet.md) | Available, checked on a fixture |
| Python navigation | [Limitations](../limitations.md) | **Not yet available** |
| Firefox, Safari, Chrome Web Store | [Limitations](../limitations.md) | **Not yet available** |

## Terms used in this guide

- **Commit, version, snapshot.** These mean the same thing here: one saved state of a repository. Each commit has a 40-character
  ID such as `1234567890abcdef...`. A file page on GitHub shows a file at one commit.
- **Index.** A private lookup table the extension builds on your computer, listing where names in the code are defined. It is
  built per commit.
- **Fixture.** A small, fake, made-up page and repository used by automated tests so results do not depend on the live
  internet.
