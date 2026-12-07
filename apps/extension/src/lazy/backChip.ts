// "Back" chip for the same-file jump stack (CIB-27, ux-spec 4.2 item 2). Shown while the stack is non-empty; its button pops one jump
// and scrolls back, on a TRUSTED click only. Text only (textContent), `position: fixed`, no focus taken, no timer, no observer. A jump to
// another file is a normal page load and is undone by the page's own Back button: this chip never touches the address or the history.

import { CARD, type Chip, mountChip } from "./surface";

export const BACK_ACTION = "Back";

/** Not a message (it stays while a jump can be undone): left side, above where a message would sit, outside the one-message slot. */
const BACK_CSS = `${CARD}:host{right:auto;left:16px;bottom:56px}`;

export type BackChip = Chip;

export function showBackChip(parent: Element, text: string, onBack: () => void): BackChip {
  return mountChip(parent, text, [{ label: BACK_ACTION, run: () => onBack() }], BACK_CSS);
}
