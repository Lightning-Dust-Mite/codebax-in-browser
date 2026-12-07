// Stale-page chip (CIB-78, FOUNDER-DECISIONS-2026-12-04 D4; NOT WIRED: nothing imports this file). A small, non-intrusive indication
// that the page may be out of date, with a Refresh action. Refresh is an INJECTED callback and runs only on an explicit activation of
// the button (click; Enter and Space activate a native button as a click) by a TRUSTED event: a click a page script makes (its own
// dispatch or a call of the button's click method, reachable through the open shadow root) has isTrusted false and is ignored. The chip
// never reloads, never navigates, never refreshes itself. It is a fixed card of rank 0 (error) on the shared message slot (surface.ts), so mounting shifts no layout and cannot move the reading position; it never focuses anything,
// never touches the selection, and installs no timer and no observer. Text is set with textContent only.

import { mountChip, present, type Slot } from "./surface";

export const STALE_CHIP_TEXT = "This page may be out of date";
export const STALE_CHIP_ACTION = "Refresh";

export type StaleChipOptions = {
  /** Where the chip's host element is appended. */
  parent: Element;
  /** Called once per explicit activation. Owned by the host; the chip never reloads by itself. */
  onRefresh: () => void;
};

export interface StaleChip {
  readonly host: Element;
  destroy(): void;
}

export function createStaleChip(options: StaleChipOptions): StaleChip {
  const { parent, onRefresh } = options;
  // Rank 0 is never dropped: an error replaces whatever message is shown.
  const slot = present(0, () =>
    mountChip(parent, STALE_CHIP_TEXT, [{ label: STALE_CHIP_ACTION, run: () => onRefresh() }]),
  ) as Slot<StaleChip>;
  return slot.h;
}
