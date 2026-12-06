// "Back" chip for the same-file jump stack (CIB-27, ux-spec 4.2 item 2). Shown while the stack is non-empty; its button pops one jump
// and scrolls back, on a TRUSTED click only. Text only (textContent), `position: fixed`, no focus taken, no timer, no observer. A jump to
// another file is a normal page load and is undone by the page's own Back button: this chip never touches the address or the history.

import type { Handle } from "./definitionController";

export const BACK_ACTION = "Back";

const STYLE =
  ":host{all:initial}.n{position:fixed;left:16px;bottom:56px;z-index:2147483000;display:flex;gap:8px;align-items:center;" +
  "padding:6px 10px;border:1px solid #57606a;border-radius:6px;background:#f6f8fa;color:#1f2328;font:13px system-ui,sans-serif}" +
  "button{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;padding:2px 8px;cursor:pointer}";

export interface BackChip extends Handle {
  /** Replaces the label text, e.g. when one more jump is on the stack. */
  setText(text: string): void;
}

export function showBackChip(parent: Element, text: string, onBack: () => void): BackChip {
  const doc = parent.ownerDocument;
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const box = doc.createElement("div");
  box.className = "n";
  box.setAttribute("role", "status");
  const label = doc.createElement("span");
  label.textContent = text;
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = BACK_ACTION;
  button.addEventListener("click", press);
  box.append(label, button);
  root.append(style, box);
  parent.appendChild(host);
  let destroyed = false;

  function press(event: Event): void {
    if (!destroyed && event.isTrusted === true) onBack();
  }

  return {
    setText(next) {
      if (!destroyed) label.textContent = next;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      button.removeEventListener("click", press);
      host.remove();
    },
  };
}
