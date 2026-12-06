---
title: Touch Navigate toggle
sidebar_position: 6
description: A Navigate button for touch screens that opens the same lookup as Alt-click in a bottom sheet.
---

**Status: available, NOT_VERIFIED.** It has unit tests only. It has not been tried in any real browser or on any device.
**No mobile browser is a supported target for this preview.**

## What it does

A touch screen has no Alt or Ctrl key. On a device that reports a touch-style (coarse) pointer, the extension shows a round
**Navigate** button at the bottom right of a GitHub file page. It is **off by default**. While it is on, tapping a name in the
code opens the same lookup as an Alt-click, shown in a bottom sheet. As with Alt-click, the sheet does not list usages yet in this preview.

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
