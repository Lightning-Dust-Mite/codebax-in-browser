// Stale-page chip (CIB-78, FOUNDER-DECISIONS-2026-12-04 D4; NOT WIRED: nothing imports this file). A small, non-intrusive indication
// that the page may be out of date, with a Refresh action. Refresh is an INJECTED callback and runs only on an explicit activation of
// the button (click; Enter and Space activate a native button as a click) by a TRUSTED event: a click a page script makes (its own
// dispatch or a call of the button's click method, reachable through the open shadow root) has isTrusted false and is ignored. The chip
// never reloads, never navigates, never refreshes itself. It is `position: fixed`, so mounting shifts no layout and cannot move the reading position; it never focuses anything,
// never touches the selection, and installs no timer and no observer. Text is set with textContent only.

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

const STYLE =
  ":host{all:initial}.chip{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;gap:8px;align-items:center;" +
  "padding:6px 10px;border:1px solid #9a6700;border-radius:6px;background:#fff8c5;color:#3b2300;font:13px system-ui,sans-serif}" +
  "button{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;padding:2px 8px;cursor:pointer}";

export function createStaleChip(options: StaleChipOptions): StaleChip {
  const { parent, onRefresh } = options;
  const doc = parent.ownerDocument;
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const chip = doc.createElement("div");
  chip.className = "chip";
  chip.setAttribute("role", "status");
  const text = doc.createElement("span");
  text.textContent = STALE_CHIP_TEXT;
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = STALE_CHIP_ACTION;
  button.addEventListener("click", onClick);
  chip.append(text, button);
  root.append(style, chip);
  parent.appendChild(host);
  let destroyed = false;

  function onClick(event: Event): void {
    if (!destroyed && event.isTrusted === true) onRefresh();
  }

  return {
    host,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      button.removeEventListener("click", onClick);
      host.remove();
    },
  };
}
