// Find-usages panel host (CIB-31, ux-spec 3.3, 5.2, 5.3; MOCK/UNIT ONLY: not mounted by anything, no end-to-end claim).
// Renders a `View` (usagesView.ts) into a shadow root and sets text through `textContent` only. It does no messaging and performs no
// page navigation: jumping, closing and paging are injected callbacks. No timers, no observers, no network, no storage. Exactly three
// listeners exist (`keydown`, `click` and `pointerdown` on the region); `destroy()` removes all three and nothing else keeps a callback
// from running. The shadow root is CLOSED by default and a row is bound to its data by a WeakMap, not by an attribute.
//
// Structure: the polite status element is a SIBLING of the region, not inside it, so `aria-busy="true"` on the region cannot suppress
// the announcement of a state change. Its text node is replaced, never appended to, and replaced again when the listing key or page
// changes even if the text is equal. Group labels and row text come from the view's sanitized display strings; `onJump` receives a
// fresh plain copy of the row, so a callback cannot alter the panel's own data.
//
// Keys. A key with ctrl, alt, meta or shift held, or sent during an IME composition (`isComposing`, or keyCode 229 as Safari sends
// it), is ignored entirely: not handled, so the page and the platform keep it. Target rule: ArrowUp, ArrowDown, Home, End and Enter
// act ONLY when the event target is a row; on the "Show more" button and on the region they do nothing (Enter on "Show more" is the
// native click). Escape acts anywhere inside the panel.
//   ArrowDown / ArrowUp  move the roving tabindex over ALL rows in display order and WRAP (last -> first, first -> last).
//   Home / End           first / last row.
//   Enter                on a row: `onJump(row, event)`. A held key (`repeat`) is consumed but jumps nothing.
//   Escape               focus returns to `restoreFocus` when it is still connected, THEN `onClose()` runs. A held Escape (`repeat`)
//                        is consumed and does nothing, so the close callback runs once per press.
// Every key the panel handles gets preventDefault AND stopPropagation, so the page's own single-key shortcuts never see it.
//
// Callbacks run inside try/catch and a throw is SWALLOWED: one failing callback must neither skip `onClose` after the focus restore
// nor leave the panel half updated. (A dev-only `onError?` option may be added later to surface them; it is NOT added now.)
//
// Focus. Clicking a row also makes it the roving tab stop. "Show more" is a separate Tab stop; once activated, focus moves to the
// region (tabindex -1) because the list is replaced. After a re-render focus stays on the same row index (clamped when the list
// shrank) and moves to the region when its row is gone.
//
// Lifecycle. `render()` after `destroy()` does nothing. If building the view throws, the panel renders `unknown` (replacing the old
// rows and announcement) and drops its carry. The carry survives a `loading` render only (the same key continues, another key does
// not); every other view resets it.

import { CARD, SR } from "./surface";
import { type Carry, type UsageRow, type UsagesResult, type View, type ViewContext, viewOf } from "./usagesView";

export type PanelOptions = {
  /**
   * `closed` (the default) keeps the panel's nodes out of reach of the page: `host.shadowRoot` is null and a page script cannot query or
   * click a row. `open` exists only for the fixture preview and unit tests that read the panel's nodes.
   */
  shadow?: "open" | "closed";
  ariaLabel?: string;
  context?: Omit<ViewContext, "carry">;
  onJump: (row: UsageRow, event: Event) => void;
  onClose: () => void;
  onMore: (page: number) => void;
  /** An action-menu button (renderMenu) was pressed by the user's own click or Enter; never called for a click that did not start on it. */
  onAction?: (id: string, event: Event) => void;
  restoreFocus?: HTMLElement | null;
};
export type Panel = {
  /** The panel's host element in the page: the core tests whether a user event passed through it (`composedPath()`). */
  readonly host: Element;
  render: (result: UsagesResult) => void;
  /** The touch action menu: a header and the given buttons, then Close. No buttons yet means the lookup is still pending. */
  renderMenu: (head: string, actions: readonly { id: string; label: string }[]) => void;
  focus: () => void;
  destroy: () => void;
};

const CSS = `${CARD}${SR}
:host{max-height:60vh;overflow:auto}
[role=region]{line-height:1.4}
button{display:block;width:100%;min-height:48px;text-align:start}
.h{font-weight:600;margin-top:8px}
@media (forced-colors:active){button:focus{outline:2px solid CanvasText}}
@media (max-width:600px){:host{left:0;right:0;bottom:0;max-width:none;padding-bottom:env(safe-area-inset-bottom);border-width:1px 0 0;border-radius:0;box-shadow:0 -2px 8px rgba(0,0,0,.25)}}`;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, text?: string, cls?: string) {
  const e = doc.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const copy = (r: UsageRow): UsageRow => ({ path: r.path, line: r.line, start: r.start, end: r.end });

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
  const root = host.attachShadow({ mode: opts.shadow ?? "closed" });
  const live = el(doc, "div");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  live.className = "sr";
  const region = el(doc, "div");
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", opts.ariaLabel ?? "Code navigation: usages");
  region.setAttribute("aria-busy", "false");
  region.tabIndex = -1;
  root.append(el(doc, "style", CSS), live, region);
  parent.appendChild(host);

  let carry: Carry | null = null;
  let lastAnnounce = "";
  let destroyed = false;
  let rowButtons: HTMLButtonElement[] = [];
  let rowData: UsageRow[] = [];
  // The row and the page a button stands for are bound here, never read back from an attribute the page could have changed.
  const rowOf = new WeakMap<Element, UsageRow>();
  const pageOf = new WeakMap<Element, number>();
  const actOf = new WeakMap<Element, string>(); // menu buttons (Close included): gated on `own` like rows, never a listener of their own
  let pressed: Element | null = null; // the row button a trusted pointerdown started on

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
    let v: View;
    try {
      v = viewOf(result, { ...opts.context, carry });
    } catch {
      v = viewOf({ status: "unknown" } as unknown as UsagesResult);
    }
    if (v.state !== "loading") carry = v.carry;
    region.setAttribute("data-state", v.state);
    region.setAttribute("aria-label", opts.ariaLabel ?? "Code navigation: usages");
    region.setAttribute("aria-busy", String(v.busy));
    const announced = `${v.id}\0${v.announce}`;
    if (announced !== lastAnnounce) {
      lastAnnounce = announced;
      live.replaceChildren(doc.createTextNode(v.announce));
    }
    region.replaceChildren();
    pressed = null; // a press that began on a button this render just removed is not a press on the new ones
    rowButtons = [];
    rowData = [];
    region.append(el(doc, "div", v.banner, "banner"));
    if (v.declaration) region.append(el(doc, "div", v.declaration, "decl"));
    for (const g of v.groups) {
      const section = el(doc, "div");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", g.label);
      section.append(el(doc, "div", g.heading, "h"));
      for (const r of g.rows) {
        const b = el(doc, "button", r.text);
        b.type = "button";
        b.dataset.row = String(rowButtons.length);
        rowButtons.push(b);
        rowData.push(r.row);
        rowOf.set(b, r.row);
        section.append(b);
      }
      region.append(section);
    }
    if (v.more) {
      const m = el(doc, "button", v.more.label);
      m.type = "button";
      m.dataset.more = String(v.more.page);
      pageOf.set(m, v.more.page);
      region.append(m);
    }
    const keep = focusedAt >= 0 ? Math.min(focusedAt, rowButtons.length - 1) : 0;
    rowButtons.forEach((b, j) => {
      b.tabIndex = j === keep ? 0 : -1;
    });
    if (hadFocus) (rowButtons[keep] ?? region).focus();
  }

  function renderMenu(head: string, actions: readonly { id: string; label: string }[]) {
    if (destroyed) return;
    region.setAttribute("data-state", "menu");
    region.setAttribute("aria-label", "Code navigation: actions");
    region.setAttribute("aria-busy", String(actions.length === 0));
    live.replaceChildren(doc.createTextNode(head));
    region.replaceChildren(el(doc, "div", head, "h"));
    pressed = null; // a press that began on a button this render just removed is not a press on the new ones
    rowButtons = [];
    rowData = [];
    for (const a of [...actions, { id: "close", label: "Close" }]) {
      const b = el(doc, "button", a.label);
      b.type = "button";
      actOf.set(b, a.id);
      region.append(b);
    }
    if (actions.length === 0) region.focus();
  }

  const onKey = (e: Event) => {
    const ev = e as KeyboardEvent;
    if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
    const k = ev.key;
    const at = rowButtons.indexOf(ev.target as HTMLButtonElement);
    const n = rowButtons.length;
    const handled = () => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    if (k === "Escape") {
      handled();
      if (ev.repeat) return;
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
      if (row && !ev.repeat && ev.isTrusted === true) safely(() => opts.onJump(copy(row), ev));
    }
  };
  const onClick = (e: Event) => {
    const b = (e.target as Element | null)?.closest?.("button");
    if (!b) return;
    const row = rowOf.get(b);
    const startedHere = pressed === b;
    pressed = null;
    // A jump or a next page needs the user's own click: trusted, and either a keyboard activation (detail 0) or a click whose pointerdown
    // started on this same button; a script's click, or a press on another button released here, does neither.
    const own = e.isTrusted === true && (startedHere || (e as MouseEvent).detail === 0);
    if (row !== undefined) {
      setRoving(rowButtons.indexOf(b as HTMLButtonElement));
      if (own) safely(() => opts.onJump(copy(row), e));
    } else if (actOf.has(b)) {
      if (own) safely(() => (actOf.get(b) === "close" ? opts.onClose() : opts.onAction?.(actOf.get(b) as string, e)));
    } else if (pageOf.has(b)) {
      region.focus();
      if (own) safely(() => opts.onMore(pageOf.get(b) as number));
    }
  };
  const onPointerDown = (e: Event) => {
    pressed = e.isTrusted === true ? ((e.target as Element | null)?.closest?.("button") ?? null) : null;
  };
  region.addEventListener("keydown", onKey);
  region.addEventListener("click", onClick);
  region.addEventListener("pointerdown", onPointerDown);

  return {
    host,
    render,
    renderMenu,
    focus: () => (rowButtons[0] ?? region).focus(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      region.removeEventListener("keydown", onKey);
      region.removeEventListener("click", onClick);
      region.removeEventListener("pointerdown", onPointerDown);
      root.replaceChildren();
      host.remove();
    },
  };
}
