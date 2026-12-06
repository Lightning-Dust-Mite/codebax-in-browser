// Click-path notice (CIB-27, ux-spec 3): one short line of text that says why a Go to Definition click did nothing. Text only
// (textContent, never markup), `position: fixed` so it shifts no layout, no focus, no selection change, no timer and no observer: it
// stays until the next notice, the next click, a route change or a dismissal by the user's own trusted click on its button.
// An `unindexed` notice also shows its offer button; a trusted click runs the offer (the controller re-checks user activation) and the
// notice goes away. The notice itself never indexes anything.

import type { Handle, Notice } from "./definitionController";

export const NOTICE_DISMISS = "Dismiss";

const STYLE =
  ":host{all:initial}.n{position:fixed;left:16px;bottom:16px;z-index:2147483000;display:flex;gap:8px;align-items:center;" +
  "padding:6px 10px;border:1px solid #57606a;border-radius:6px;background:#f6f8fa;color:#1f2328;font:13px system-ui,sans-serif}" +
  "button{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;padding:2px 8px;cursor:pointer}";

export function showNotice(parent: Element, notice: Notice): Handle {
  const doc = parent.ownerDocument;
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const box = doc.createElement("div");
  box.className = "n";
  box.setAttribute("role", "status");
  const text = doc.createElement("span");
  text.textContent = notice.text;
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = NOTICE_DISMISS;
  button.addEventListener("click", dismiss);
  box.append(text);
  if (notice.kind === "unindexed") {
    const offer = notice.offer;
    const offerButton = doc.createElement("button");
    offerButton.type = "button";
    offerButton.textContent = offer.label;
    offerButton.addEventListener("click", (event) => {
      if (event.isTrusted !== true || destroyed) return;
      try {
        offer.run();
      } catch {
        // a failing offer is the host's concern; the notice still goes away
      } finally {
        destroy();
      }
    });
    box.append(offerButton);
  }
  box.append(button);
  root.append(style, box);
  parent.appendChild(host);
  let destroyed = false;

  function dismiss(event: Event): void {
    if (event.isTrusted === true) destroy();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    button.removeEventListener("click", dismiss);
    host.remove();
  }

  return { destroy };
}
