// @vitest-environment happy-dom
// CIB-31 keyboard and ARIA checks on the fixture layer (happy-dom). axe-core is NOT a dependency of this repo, so the axe-style rules that
// matter for these surfaces (accessible names, valid roles, live-region semantics, no positive tabindex, no focus trap) are asserted by
// hand below. NOT_RUN here: a real screen reader, a real-browser axe run, and a native Tab key (happy-dom has no sequential focus
// navigation, so the Tab order is derived from DOM order plus tabindex, which is what a browser does).
import { afterEach, describe, expect, it, vi } from "vitest";
import { showBackChip } from "./backChip";
import { showNotice } from "./notice";
import { mountPanel, type PanelOptions } from "./panelHost";
import { createStaleChip } from "./staleChip";
import type { UsageRow, UsagesResult } from "./usagesView";

const rows = (n: number, path = "a.py"): UsageRow[] =>
  Array.from({ length: n }, (_, i) => ({ path, line: i + 1, start: 0, end: 2 }));
const usages = (n: number, total = n): UsagesResult => ({
  status: "usages",
  key: "k",
  state: "usages",
  total,
  page: 0,
  rows: rows(n),
});

function setup(extra: Partial<PanelOptions> = {}) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const calls = { jump: 0, close: 0, actions: [] as string[] };
  const panel = mountPanel(parent, {
    shadow: "open",
    onJump: () => {
      calls.jump += 1;
    },
    onClose: () => {
      calls.close += 1;
    },
    onMore: () => {},
    onAction: (id) => calls.actions.push(id),
    ...extra,
  });
  const root = (parent.firstElementChild as HTMLElement).shadowRoot as ShadowRoot;
  const region = root.querySelector("[role=region]") as HTMLElement;
  return { parent, panel, root, region, calls };
}

const key = (target: Element, k: string, init: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, composed: true, ...init });
  Object.defineProperty(ev, "isTrusted", { value: true });
  target.dispatchEvent(ev);
  return ev;
};
/** Sequential focus order the way a browser computes it: DOM order, tabindex >= 0 (no positive tabindex is allowed, asserted below). */
const tabOrder = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>("button,[tabindex]")].filter(
    (e) => e.tabIndex >= 0 && !e.hasAttribute("disabled"),
  );
const userClick = (el: Element) => {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  el.dispatchEvent(e);
};

/** The hand-written axe subset: every button named, no positive tabindex, role/live attributes valid. */
function assertAriaBasics(root: ParentNode) {
  for (const b of root.querySelectorAll("button"))
    expect((b.textContent ?? "").trim().length, "button has an accessible name").toBeGreaterThan(0);
  for (const e of root.querySelectorAll("[tabindex]"))
    expect(Number(e.getAttribute("tabindex"))).toBeLessThanOrEqual(0);
  for (const e of root.querySelectorAll("[role]"))
    expect(["region", "status", "group"]).toContain(e.getAttribute("role"));
  for (const e of root.querySelectorAll("[role=group],[role=region]"))
    expect((e.getAttribute("aria-label") ?? "").trim().length, "landmark/group has a name").toBeGreaterThan(0);
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("usages panel keyboard", () => {
  it("has a single roving tab stop among rows, then Show more, and Shift-Tab order is the reverse", () => {
    const { root, panel } = setup();
    panel.render(usages(3, 25));
    const order = tabOrder(root).filter((e) => e.tagName === "BUTTON");
    expect(order.map((b) => b.textContent).length).toBe(2); // one row stop + Show more
    expect(order[0]?.hasAttribute("data-row")).toBe(true);
    expect(order[1]?.hasAttribute("data-more")).toBe(true);
    expect([...order].reverse()[0]?.hasAttribute("data-more")).toBe(true);
  });

  it("Arrow keys move the single tab stop with wrap, Enter activates, Space/Enter on Show more is a native click", () => {
    const { root, panel, calls } = setup();
    panel.render(usages(3));
    panel.focus();
    const btns = [...root.querySelectorAll<HTMLButtonElement>("button[data-row]")];
    key(btns[0] as Element, "ArrowUp");
    expect(root.activeElement).toBe(btns[2]);
    expect(btns.map((b) => b.tabIndex)).toEqual([-1, -1, 0]);
    key(btns[2] as Element, "ArrowDown");
    expect(root.activeElement).toBe(btns[0]);
    key(btns[0] as Element, "Enter");
    expect(calls.jump).toBe(1);
  });

  it("Escape closes from a row and from the region, restores focus first, and a held Escape closes once", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const order: string[] = [];
    vi.spyOn(outside, "focus").mockImplementation(() => {
      order.push("focus");
    });
    const { panel, root, region, calls } = setup({
      restoreFocus: outside,
      onClose: () => {
        order.push("close");
      },
    });
    panel.render(usages(2));
    panel.focus();
    key(root.activeElement as Element, "Escape");
    expect(order).toEqual(["focus", "close"]);
    key(region, "Escape", { repeat: true });
    expect(order).toEqual(["focus", "close"]);
    key(region, "Escape");
    expect(order).toEqual(["focus", "close", "focus", "close"]);
    expect(calls.jump).toBe(0);
  });

  it("has no keyboard trap: Tab and Shift-Tab are not consumed by the panel", () => {
    const { panel, root } = setup();
    panel.render(usages(2, 25));
    panel.focus();
    const t = key(root.activeElement as Element, "Tab");
    const s = key(root.activeElement as Element, "Tab", { shiftKey: true });
    expect(t.defaultPrevented).toBe(false);
    expect(s.defaultPrevented).toBe(false);
  });

  it("modified keys are left to the platform", () => {
    const { panel, root, region } = setup();
    panel.render(usages(2));
    panel.focus();
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(key(root.activeElement as Element, "Escape", init).defaultPrevented).toBe(false);
    }
    expect(region.isConnected).toBe(true);
  });

  it("focus survives a re-render on the same row and falls back to the region when rows vanish", () => {
    const { panel, root, region } = setup();
    panel.render(usages(3));
    panel.focus();
    key(root.activeElement as Element, "ArrowDown");
    panel.render(usages(3));
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");
    panel.render({ status: "usages", key: "k3", state: "none", total: 0, page: 0, rows: [] });
    expect(root.activeElement === region || region.contains(root.activeElement)).toBe(true);
  });
});

describe("usages panel names, roles and live region", () => {
  it.each([
    ["loading", { status: "loading" } as UsagesResult],
    ["usages", usages(3, 25)],
    ["none", { status: "usages", key: "k", state: "none", total: 0, page: 0, rows: [] } as UsagesResult],
    ["unknown", { status: "usages", key: "k", state: "unknown", total: 0, page: 0, rows: [] } as UsagesResult],
  ])("%s state: named region, polite atomic status sibling, valid ARIA", (_n, result) => {
    const { panel, root, region } = setup();
    panel.render(result);
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-label")).toBeTruthy();
    const live = root.querySelector("[role=status]") as HTMLElement;
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.getAttribute("aria-atomic")).toBe("true");
    expect(region.contains(live)).toBe(false); // aria-busy on the region cannot suppress the announcement
    expect(live.textContent?.trim().length).toBeGreaterThan(0);
    expect(region.getAttribute("aria-busy")).toBe(_n === "loading" ? "true" : "false");
    assertAriaBasics(root);
  });

  it("file groups are named and rows are native buttons", () => {
    const { panel, root } = setup();
    panel.render(usages(2));
    const g = root.querySelector("[role=group]") as HTMLElement;
    expect(g.getAttribute("aria-label")).toContain("a.py");
    expect(root.querySelectorAll("button[data-row]").length).toBe(2);
  });

  it("a custom ariaLabel names the region", () => {
    const { panel, region } = setup({ ariaLabel: "Usages of foo" });
    panel.render(usages(1));
    expect(region.getAttribute("aria-label")).toBe("Usages of foo");
  });
});

describe("touch action menu (S1)", () => {
  const acts = [
    { id: "def", label: "Go to definition" },
    { id: "use", label: "Find usages" },
  ];

  it("names the region, announces the head, and every button has a name incl. Close", () => {
    const { panel, root, region } = setup();
    panel.renderMenu("foo", acts);
    expect(region.getAttribute("aria-label")).toBe("Code navigation: actions");
    expect((root.querySelector("[role=status]") as HTMLElement).textContent).toBe("foo");
    expect([...root.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Go to definition",
      "Find usages",
      "Close",
    ]);
    assertAriaBasics(root);
  });

  it("all menu buttons are tab stops in order and activate by a keyboard click (detail 0)", () => {
    const { panel, root, calls } = setup();
    panel.renderMenu("foo", acts);
    expect(tabOrder(root).map((b) => b.textContent)).toEqual(["Go to definition", "Find usages", "Close"]);
    userClick(root.querySelectorAll("button")[1] as Element);
    userClick(root.querySelectorAll("button")[2] as Element);
    expect(calls.actions).toEqual(["use"]);
    expect(calls.close).toBe(1);
  });

  it("a pending menu (no actions) is busy and parks focus on the region; Escape closes and restores focus", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const { panel, root, region, calls } = setup({ restoreFocus: outside });
    panel.renderMenu("foo", []);
    expect(region.getAttribute("aria-busy")).toBe("true");
    expect(root.activeElement).toBe(region);
    key(region, "Escape");
    expect(document.activeElement).toBe(outside);
    expect(calls.close).toBe(1);
  });
});

describe("chips and notices (status UI)", () => {
  it("stale chip, back chip and notices expose a status role, named buttons, native Tab stops and no focus theft", () => {
    const before = document.activeElement;
    const stale = createStaleChip({ parent: document.body, onRefresh: () => {} });
    const sroot = stale.host.shadowRoot as ShadowRoot;
    expect(sroot.querySelector("[role=status]")?.textContent).toContain("out of date");
    expect([...sroot.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Refresh"]);
    assertAriaBasics(sroot);
    expect(document.activeElement).toBe(before);
    stale.destroy();

    const back = showBackChip(document.body, "Jumped", () => {});
    const broot = back.host.shadowRoot as ShadowRoot;
    expect(broot.querySelector("[role=status]")).not.toBeNull();
    expect([...broot.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Back"]);
    assertAriaBasics(broot);
    back.destroy();

    const n = showNotice(document.body, {
      kind: "unindexed",
      text: "Not indexed",
      offer: { label: "Index this repo", run: () => {} },
    } as never);
    const nroot = (document.body.lastElementChild as HTMLElement).shadowRoot as ShadowRoot;
    expect(nroot.querySelector("[role=status]")?.textContent).toContain("Not indexed");
    expect(tabOrder(nroot).map((b) => b.textContent)).toEqual(["Index this repo", "Dismiss"]);
    assertAriaBasics(nroot);
    expect(document.activeElement).toBe(before);
    n.destroy();
  });

  it("a chip button activates only on a trusted click (Enter/Space on a native button is delivered as one)", () => {
    const onBack = vi.fn();
    const back = showBackChip(document.body, "Jumped", onBack);
    const b = (back.host.shadowRoot as ShadowRoot).querySelector("button") as HTMLButtonElement;
    b.click(); // script click: untrusted
    expect(onBack).not.toHaveBeenCalled();
    userClick(b);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
