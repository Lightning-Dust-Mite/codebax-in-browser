---
title: Touch Navigate toggle
sidebar_position: 6
description: A Navigate button for touch screens that opens the same lookup as Alt-click in a bottom sheet.
---

:::note Developer preview status (live test, 2026-12-07)
Seen working on the live github.com site once, in a Mac Chrome test of an interim preview build, on one repository (`sindresorhus/ky`). Accuracy has not been measured, and Windows, Linux and phones were not checked. See [Quick Start](../quick-start.md) and [Known limitations](../limitations.md).
:::

**Status: available, NOT_VERIFIED.** It has unit tests only. On 2026-12-07 phone-sized and tablet-sized windows were checked on the live site only to see that the note fits inside the window. Nothing was tried by touch or on a device.
**No mobile browser is a supported target for this preview.**

## What it does

A touch screen has no Alt or Ctrl key. On a device whose main input is a touch screen, the extension shows a round
**Navigate** button at the bottom right of a GitHub file page. It is **off by default**. While it is on, tapping a name in the
code opens the same lookup as an Alt-click, shown in a bottom sheet.

## How to use it

1. Open a TypeScript file page of an indexed version.
2. Tap **Navigate**. The button looks pressed.
3. Tap a name in the code with one finger. The lookup opens at the bottom of the screen.
4. Tap **Navigate** again to turn it off. This also closes the sheet.

## Limits

- Not verified on any phone, tablet or touch laptop. Whether an installable mobile browser exists for this extension is not
  settled; see the
  [mobile capability report](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/mobile/runtime-capabilities.md).
- A tap that moves more than a few pixels, taps a link, or happens while text is selected is ignored.
- The sheet has no drag handle and no Close button yet. Close it by turning Navigate off.
- Back restores only the line, not your scroll position.

![A narrow phone-sized code page with a round button labelled Navigate at the bottom right.](/img/preview/navigate-toggle-mobile.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383).* Emulated touch screen, not a real device.

![The same narrow page after a lookup, with a sheet of three usages at the bottom.](/img/preview/usages-sheet-mobile.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383).* Emulated touch screen, not a real device.
