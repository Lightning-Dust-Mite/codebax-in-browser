// Navigate-mode toggle for touch devices (CIB-27, ux-spec 1.2 Route A). A phone has no modifier key, so tap-to-find-usages is OFF until the
// user turns this on. Mounted only on a coarse-pointer device (usagesWiring.ts decides), `position: fixed`, at least 48 x 48 CSS px, text
// only, `aria-pressed` reflects the state. Only a TRUSTED click toggles it; it takes no focus, installs no timer and no observer.
// ADR-0019 D5: the toggle is kept inside the VISUAL viewport (passive visualViewport listeners while mounted, removed on destroy; the CSS
// position is kept as is when visualViewport is absent).

import type { Handle } from "./definitionController";

export const TOGGLE_LABEL = "Navigate";

const STYLE =
  ":host{all:initial}button{position:fixed;right:16px;bottom:96px;z-index:2147483000;min-width:48px;min-height:48px;padding:6px 12px;" +
  "border:1px solid #57606a;border-radius:24px;background:#f6f8fa;color:#1f2328;font:13px system-ui,sans-serif;cursor:pointer}" +
  "button[aria-pressed=true]{background:#0969da;color:#fff;border-color:#0969da}";

export interface NavigateToggle extends Handle {
  readonly on: boolean;
}

export function showNavigateToggle(parent: Element, onChange: (on: boolean) => void): NavigateToggle {
  const doc = parent.ownerDocument;
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = TOGGLE_LABEL;
  button.setAttribute("aria-pressed", "false");
  button.addEventListener("click", press);
  const vv = doc.defaultView?.visualViewport ?? null;
  const opts = { passive: true } as const;
  function anchor(): void {
    if (vv === null) return;
    const el = doc.documentElement;
    button.style.right = `${Math.max(16, el.clientWidth - vv.offsetLeft - vv.width + 16)}px`;
    button.style.bottom = `${Math.max(96, el.clientHeight - vv.offsetTop - vv.height + 96)}px`;
  }
  vv?.addEventListener("resize", anchor, opts);
  vv?.addEventListener("scroll", anchor, opts);
  root.append(style, button);
  parent.appendChild(host);
  anchor();
  let on = false;
  let destroyed = false;

  function press(event: Event): void {
    if (destroyed || event.isTrusted !== true) return;
    on = !on;
    button.setAttribute("aria-pressed", String(on));
    try {
      onChange(on);
    } catch {
      // the host's concern: the toggle keeps its state
    }
  }

  return {
    get on() {
      return on;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      on = false;
      button.removeEventListener("click", press);
      vv?.removeEventListener("resize", anchor);
      vv?.removeEventListener("scroll", anchor);
      host.remove();
    },
  };
}
