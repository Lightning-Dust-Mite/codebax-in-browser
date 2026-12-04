// Find-usages panel host (CIB-31, ux-spec 3.3, 5.2, 5.3; MOCK/UNIT ONLY: not mounted by anything, no end-to-end claim).
// Renders a `View` (usagesView.ts) into a shadow root with `textContent` only (never innerHTML). It does no messaging and no navigation:
// jumping, closing and paging are injected callbacks. No timers, no MutationObserver, no network, no storage. Exactly two listeners
// exist (`keydown` and `click` on the region), both removed by `destroy()`.
//
// Keys (only while focus is inside the panel):
//   ArrowDown / ArrowUp  move the roving tabindex over ALL rows in display order and WRAP (last -> first, first -> last).
//   Home / End           first / last row.
//   Enter                on a row: `onJump(row)` (default action prevented, so the click it would synthesize cannot jump twice).
//   Escape               focus returns to `restoreFocus` when it is still connected, then `onClose()`.
// "Show N more" is a separate Tab stop outside the roving set. After it is activated the new page replaces the view, so focus moves to
// the region (tabindex -1) instead of being lost to the document body.

import { type UsageRow, type UsagesResult, type ViewContext, viewOf } from "./usagesView";

export type PanelOptions = {
  ariaLabel?: string;
  context?: ViewContext;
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

export function mountPanel(parent: Node, opts: PanelOptions): Panel {
  const doc = parent.ownerDocument ?? (parent as Document);
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const region = el(doc, "div");
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", opts.ariaLabel ?? "Code navigation: usages");
  region.setAttribute("aria-busy", "false");
  region.tabIndex = -1;
  const live = el(doc, "div");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  const content = el(doc, "div");
  region.append(live, content);
  root.append(el(doc, "style", CSS), region);
  parent.appendChild(host);

  let all: UsageRow[] = [];
  let lastPage = -1;
  let rowButtons: HTMLButtonElement[] = [];
  let rowData: UsageRow[] = [];

  const active = () => root.activeElement;
  const setRoving = (i: number) => {
    rowButtons.forEach((b, j) => {
      b.tabIndex = j === i ? 0 : -1;
    });
    rowButtons[i]?.focus();
  };

  function render(result: UsagesResult) {
    const focusedAt = rowButtons.findIndex((b) => b === active());
    const listing = result.status === "usages" && (result.state === "usages" || result.state === "partial");
    const carried = listing && result.page > 0 && result.page === lastPage + 1 ? all : [];
    const v = viewOf(result, { ...opts.context, carried });
    if (listing && (v.state === "usages" || v.state === "partial")) {
      all = [...carried, ...result.rows];
      lastPage = result.page;
    } else {
      all = [];
      lastPage = -1;
    }
    region.setAttribute("data-state", v.state);
    region.setAttribute("aria-busy", String(v.busy));
    if (live.textContent !== v.announce) live.textContent = v.announce;
    content.replaceChildren();
    rowButtons = [];
    rowData = [];
    content.append(el(doc, "div", v.banner, "banner"));
    if (v.declaration) content.append(el(doc, "div", v.declaration, "decl"));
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
      content.append(section);
    }
    if (v.more) {
      const m = el(doc, "button", v.more.label);
      m.type = "button";
      m.dataset.more = String(v.more.page);
      content.append(m);
    }
    const keep = focusedAt >= 0 ? Math.min(focusedAt, rowButtons.length - 1) : 0;
    rowButtons.forEach((b, j) => {
      b.tabIndex = j === keep ? 0 : -1;
    });
    if (focusedAt >= 0) rowButtons[keep]?.focus();
  }

  const onKey = (e: Event) => {
    const k = (e as KeyboardEvent).key;
    const at = rowButtons.findIndex((b) => b === active());
    const n = rowButtons.length;
    if (k === "Escape") {
      if (opts.restoreFocus?.isConnected) opts.restoreFocus.focus();
      opts.onClose();
    } else if (n > 0 && (k === "ArrowDown" || k === "ArrowUp" || k === "Home" || k === "End")) {
      e.preventDefault();
      const down = k === "ArrowDown";
      const next = k === "Home" ? 0 : k === "End" ? n - 1 : at < 0 ? (down ? 0 : n - 1) : (at + (down ? 1 : n - 1)) % n;
      setRoving(next);
    } else if (k === "Enter" && at >= 0) {
      e.preventDefault();
      const row = rowData[at];
      if (row) opts.onJump(row);
    }
  };
  const onClick = (e: Event) => {
    const b = (e.target as Element | null)?.closest?.("button");
    if (!b) return;
    if (b.dataset.row !== undefined) {
      const row = rowData[Number(b.dataset.row)];
      if (row) opts.onJump(row);
    } else if (b.dataset.more !== undefined) {
      region.focus();
      opts.onMore(Number(b.dataset.more));
    }
  };
  region.addEventListener("keydown", onKey);
  region.addEventListener("click", onClick);

  return {
    render,
    focus: () => (rowButtons[0] ?? region).focus(),
    destroy: () => {
      region.removeEventListener("keydown", onKey);
      region.removeEventListener("click", onClick);
      root.replaceChildren();
      host.remove();
      all = [];
      rowButtons = [];
      rowData = [];
    },
  };
}
