// Find-usages panel host (CIB-31, ux-spec 3.3, 5.2, 5.3; MOCK/UNIT ONLY: not mounted by anything, no end-to-end claim).
// Renders a `View` (usagesView.ts) into a shadow root with `textContent` only (never innerHTML). It does no messaging and performs no
// page navigation: jumping, closing and paging are injected callbacks. No timers, no observers, no network, no storage. Exactly two
// listeners exist (`keydown` and `click` on the region); `destroy()` removes both and nothing else keeps a callback from running.
//
// Structure: the polite status element is a SIBLING of the region, not inside it, so `aria-busy="true"` on the region cannot suppress
// the announcement of a state change. Its text is replaced, never appended.
//
// Keys. A key with ctrl, alt, meta or shift held, or sent while an IME composition is active, is ignored entirely (not handled, so the
// page and the platform keep it). Rule for the target: ArrowUp/ArrowDown/Home/End/Enter act ONLY when the event target is a row; on the
// "Show more" button and on the region they do nothing (Enter on "Show more" is the native click). Escape acts anywhere inside the panel.
//   ArrowDown / ArrowUp  move the roving tabindex over ALL rows in display order and WRAP (last -> first, first -> last).
//   Home / End           first / last row.
//   Enter                on a row: `onJump(row)`. A held key (`repeat`) is consumed but jumps nothing, so it cannot fire onJump repeatedly.
//   Escape               focus returns to `restoreFocus` when it is still connected, then `onClose()`.
// Every key the panel handles gets preventDefault AND stopPropagation, so the page's own single-key shortcuts never see it.
// Callbacks are called inside try/catch and a throw is SWALLOWED: one failing callback must neither skip `onClose` after the focus
// restore nor leave the panel half updated. Clicking a row also makes it the roving tab stop. "Show more" is a separate Tab stop; after
// it is activated focus moves to the region (tabindex -1) because the list is replaced. After a re-render focus stays on the same row
// index (clamped when the list shrank) and moves to the region when its row is gone. `render()` after `destroy()` does nothing.

import { type Carry, type UsageRow, type UsagesResult, type ViewContext, viewOf } from "./usagesView";

export type PanelOptions = {
  ariaLabel?: string;
  context?: Omit<ViewContext, "carry">;
  onJump: (row: UsageRow) => void;
  onClose: () => void;
  onMore: (page: number) => void;
  restoreFocus?: HTMLElement | null;
};
export type Panel = { render: (result: UsagesResult) => void; focus: () => void; destroy: () => void };

const CSS = `:host{display:block}
[role=region]{font:14px/1.4 system-ui,sans-serif;padding:8px}
button{display:block;width:100%;min-width:48px;min-height:48px;text-align:start;font:inherit;cursor:pointer}
.h{font-weight:600;margin-top:8px}
@media (forced-colors:active){button:focus{outline:2px solid CanvasText}}`;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, text?: string, cls?: string) {
  const e = doc.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** A throw in an injected callback is swallowed on purpose (see the header). */
function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    // intentionally ignored
  }
}

export function mountPanel(parent: Node, opts: PanelOptions): Panel {
  const doc = parent.ownerDocument ?? (parent as Document);
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const live = el(doc, "div");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  const region = el(doc, "div");
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", opts.ariaLabel ?? "Code navigation: usages");
  region.setAttribute("aria-busy", "false");
  region.tabIndex = -1;
  root.append(el(doc, "style", CSS), live, region);
  parent.appendChild(host);

  let carry: Carry | null = null;
  let destroyed = false;
  let rowButtons: HTMLButtonElement[] = [];
  let rowData: UsageRow[] = [];

  const setRoving = (i: number) => {
    rowButtons.forEach((b, j) => {
      b.tabIndex = j === i ? 0 : -1;
    });
    rowButtons[i]?.focus();
  };

  function render(result: UsagesResult) {
    if (destroyed) return;
    const focusedAt = rowButtons.indexOf(root.activeElement as HTMLButtonElement);
    const focused = root.activeElement;
    // Focus on the region itself (after "Show more") is left where it is; focus inside the content is carried over.
    const hadFocus = focused !== null && focused !== region && region.contains(focused);
    const v = viewOf(result, { ...opts.context, carry });
    carry = v.carry;
    region.setAttribute("data-state", v.state);
    region.setAttribute("aria-busy", String(v.busy));
    if (live.textContent !== v.announce) live.textContent = v.announce;
    region.replaceChildren();
    rowButtons = [];
    rowData = [];
    region.append(el(doc, "div", v.banner, "banner"));
    if (v.declaration) region.append(el(doc, "div", v.declaration, "decl"));
    for (const g of v.groups) {
      const section = el(doc, "div");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", g.path);
      section.append(el(doc, "div", g.heading, "h"));
      for (const r of g.rows) {
        const b = el(doc, "button", r.text);
        b.type = "button";
        b.dataset.row = String(rowButtons.length);
        rowButtons.push(b);
        rowData.push(r.row);
        section.append(b);
      }
      region.append(section);
    }
    if (v.more) {
      const m = el(doc, "button", v.more.label);
      m.type = "button";
      m.dataset.more = String(v.more.page);
      region.append(m);
    }
    const keep = focusedAt >= 0 ? Math.min(focusedAt, rowButtons.length - 1) : 0;
    rowButtons.forEach((b, j) => {
      b.tabIndex = j === keep ? 0 : -1;
    });
    if (hadFocus) (rowButtons[keep] ?? region).focus();
  }

  const onKey = (e: Event) => {
    const ev = e as KeyboardEvent;
    if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey || ev.isComposing) return;
    const k = ev.key;
    const at = rowButtons.indexOf(ev.target as HTMLButtonElement);
    const n = rowButtons.length;
    const handled = () => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    if (k === "Escape") {
      handled();
      const back = opts.restoreFocus;
      if (back?.isConnected) safely(() => back.focus());
      safely(opts.onClose);
    } else if (at < 0) {
      return;
    } else if (k === "ArrowDown" || k === "ArrowUp" || k === "Home" || k === "End") {
      handled();
      const down = k === "ArrowDown";
      setRoving(k === "Home" ? 0 : k === "End" ? n - 1 : (at + (down ? 1 : n - 1)) % n);
    } else if (k === "Enter") {
      handled();
      const row = rowData[at];
      if (row && !ev.repeat) safely(() => opts.onJump(row));
    }
  };
  const onClick = (e: Event) => {
    const b = (e.target as Element | null)?.closest?.("button");
    if (!b) return;
    if (b.dataset.row !== undefined) {
      const i = Number(b.dataset.row);
      const row = rowData[i];
      setRoving(i);
      if (row) safely(() => opts.onJump(row));
    } else if (b.dataset.more !== undefined) {
      region.focus();
      safely(() => opts.onMore(Number(b.dataset.more)));
    }
  };
  region.addEventListener("keydown", onKey);
  region.addEventListener("click", onClick);

  return {
    render,
    focus: () => (rowButtons[0] ?? region).focus(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      region.removeEventListener("keydown", onKey);
      region.removeEventListener("click", onClick);
      root.replaceChildren();
      host.remove();
    },
  };
}
