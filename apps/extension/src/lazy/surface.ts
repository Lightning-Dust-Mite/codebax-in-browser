// Message surfaces (CIB-88). Every message the extension shows on a page (the Go to Definition notice, the stale chip, the indexing
// view, the usages panel) is a card FIXED to the bottom right of the viewport, on its own host element (so the host's rect is the
// visible rect), and at most ONE of them exists at a time. Priority: error (0) > progress (1) > result (2) > offer (3). A message of a
// worse rank is dropped while a better one is shown; an equal or better one replaces it (the previous one is destroyed). No timers, no
// animation (so prefers-reduced-motion is satisfied by construction), and nothing here takes focus.
// ux-spec 3 and AX-*: results sit in a bottom sheet on a narrow screen; status text is announced politely and never moves focus.

import type { Handle } from "./definitionController";

/** The card: fixed on :host, light card with a dark border and text (about 14:1 contrast) that reads on GitHub's light and dark themes. */
export const CARD =
  ":host{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483000;box-sizing:border-box;max-width:min(420px,calc(100vw - 32px));" +
  "padding:6px 10px;border:1px solid #57606a;border-radius:6px;background:#f6f8fa;color:#1f2328;font:13px system-ui,sans-serif}" +
  "[role=status]:not(.sr){display:flex;flex-wrap:wrap;gap:8px;align-items:center}" +
  "button{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;padding:2px 8px;cursor:pointer}";
/** A polite live region that is announced but not drawn (the visible text is the view's own). */
export const SR = ".sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}";

export const INERT: Handle = { destroy() {} };

export type Slot<T extends Handle> = { readonly h: T; rank: number };
type Held = { readonly rank: number; readonly host: Element | null; end(): void };
let cur: Held | null = null;

export function present<T extends Handle>(rank: number, mount: () => T): Slot<T> | null {
  if (cur?.host?.isConnected) {
    if (cur.rank < rank) return null;
    cur.end();
  }
  const slot = { h: mount(), rank };
  const orig = slot.h.destroy.bind(slot.h);
  let done = false;
  const held: Held = {
    get rank() {
      return slot.rank;
    },
    host: document.body.lastElementChild,
    end: () => slot.h.destroy(),
  };
  slot.h.destroy = () => {
    if (done) return;
    done = true;
    if (cur === held) cur = null;
    orig();
  };
  cur = held;
  return slot;
}

export type Action = { label: string; run(end: () => void): void };
export type Chip = { readonly host: Element; setText(text: string): void; destroy(): void };

/** A one-line message with buttons (text through textContent only). A button acts only on a TRUSTED click. */
export function mountChip(parent: Element, text: string, actions: Action[], css: string = CARD): Chip {
  const doc = parent.ownerDocument;
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = css;
  const box = doc.createElement("div");
  box.setAttribute("role", "status");
  const label = doc.createElement("span");
  label.textContent = text;
  box.append(label);
  let destroyed = false;
  const end = (): void => {
    if (destroyed) return;
    destroyed = true;
    host.remove();
  };
  for (const a of actions) {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = a.label;
    b.addEventListener("click", (e) => {
      if (!destroyed && e.isTrusted === true) a.run(end);
    });
    box.append(b);
  }
  root.append(style, box);
  parent.appendChild(host);
  return {
    host,
    setText(next) {
      if (!destroyed) label.textContent = next;
    },
    destroy: end,
  };
}
