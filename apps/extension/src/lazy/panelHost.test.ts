// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPanel, type PanelOptions } from "./panelHost";
import type { UsageRow, UsagesResult } from "./usagesView";

const rows = (n: number, from = 1, path = "a.py"): UsageRow[] =>
  Array.from({ length: n }, (_, i) => ({ path, line: from + i, start: 0, end: 2 }));
const U = (
  state: "usages" | "partial" | "none" | "unknown",
  total: number,
  page: number,
  rs: UsageRow[],
  key = "k",
): UsagesResult => ({ status: "usages", key, state, total, page, rows: rs });

function setup(extra: Partial<PanelOptions> = {}) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const calls = { jump: [] as UsageRow[], close: 0, more: [] as number[] };
  const panel = mountPanel(parent, {
    shadow: "open",
    onJump: (r) => calls.jump.push(r),
    onClose: () => {
      calls.close += 1;
    },
    onMore: (p) => calls.more.push(p),
    ...extra,
  });
  const host = parent.firstElementChild as HTMLElement;
  const root = host.shadowRoot as ShadowRoot;
  const region = root.querySelector("[role=region]") as HTMLElement;
  const live = root.querySelector("[role=status]") as HTMLElement;
  const rowBtns = () => [...root.querySelectorAll<HTMLButtonElement>("button[data-row]")];
  const moreBtn = () => root.querySelector<HTMLButtonElement>("button[data-more]");
  const press = (
    k: string,
    init: KeyboardEventInit = {},
    flags: { isComposing?: boolean; repeat?: boolean } = {},
    to?: Element,
  ) => {
    const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, composed: true, ...init });
    for (const [n, value] of Object.entries(flags)) Object.defineProperty(ev, n, { value });
    Object.defineProperty(ev, "isTrusted", { value: true }); // a key the user pressed
    (to ?? root.activeElement ?? region).dispatchEvent(ev);
    return ev;
  };
  return { parent, host, root, region, live, panel, calls, rowBtns, moreBtn, press };
}

/** A click the browser made for the user: happy-dom cannot make one, so the flag is set on the instance. */
function userClick(el: Element | null | undefined): void {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  el?.dispatchEvent(e);
}

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("panel states and ARIA", () => {
  const cases: [string, UsagesResult, string, string, string][] = [
    ["loading", { status: "loading" }, "loading", "true", "Looking up usages"],
    ["usages", U("usages", 2, 0, rows(2)), "usages", "false", "2 usages shown"],
    ["partial", U("partial", 2, 0, rows(2)), "partial", "false", "Partial results, 2 shown"],
    ["none", U("none", 0, 0, []), "none", "false", "No usages found in this snapshot"],
    ["unknown", U("unknown", 0, 0, []), "unknown", "false", "Usages could not be determined"],
    [
      "earlier-not-loaded",
      U("usages", 45, 1, rows(20, 21)),
      "earlier-not-loaded",
      "false",
      "Earlier results are not loaded",
    ],
    ["unindexed", { status: "unindexed" }, "unindexed", "false", "This version isn't indexed"],
    ["unavailable", { status: "unavailable" }, "unavailable", "false", "Navigation isn't available"],
    ["stale", { status: "stale" }, "stale", "false", "Results are for another version"],
    ["needs-reload", { status: "needs-reload" }, "needs-reload", "false", "Page is out of date, reload to navigate"],
  ];
  it.each(cases)("%s: data-state, aria-busy and the live announcement", (_n, result, state, busy, say) => {
    const { region, live, panel } = setup();
    panel.render(result);
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-label")).toBe("Code navigation: usages");
    expect([region.dataset.state, region.getAttribute("aria-busy"), live.textContent]).toEqual([state, busy, say]);
    expect([live.getAttribute("aria-live"), live.getAttribute("aria-atomic"), live.getAttribute("role")]).toEqual([
      "polite",
      "true",
      "status",
    ]);
  });

  it("the live region is a sibling of the region, outside the aria-busy subtree", () => {
    const { root, region, live, panel } = setup();
    panel.render({ status: "loading" });
    expect([region.getAttribute("aria-busy"), live.textContent]).toEqual(["true", "Looking up usages"]);
    expect([live.parentNode === root, region.contains(live), live.closest("[aria-busy]")]).toEqual([true, false, null]);
  });

  it("the none text appears for none only, in the panel text as well", () => {
    const { root, panel } = setup();
    for (const r of [
      U("partial", 1, 0, rows(1)),
      U("unknown", 0, 0, []),
      U("none", 2, 0, rows(2)),
      { status: "unindexed" } as const,
      { status: "unavailable" } as const,
      { status: "stale" } as const,
    ])
      panel.render(r);
    expect(root.textContent).not.toMatch(/no usages found/i);
    panel.render(U("none", 0, 0, []));
    expect(root.textContent).toContain("No usages found in this snapshot");
    expect(root.querySelectorAll("button")).toHaveLength(0);
  });

  it("replaces the announcement instead of appending, and clears busy", () => {
    const { region, live, panel } = setup();
    panel.render({ status: "loading" });
    panel.render(U("none", 0, 0, []));
    expect([live.textContent, region.getAttribute("aria-busy")]).toEqual(["No usages found in this snapshot", "false"]);
  });

  it("labels each group and heading with the path and its shown count", () => {
    const { root, panel } = setup();
    panel.render(U("usages", 3, 0, [...rows(2), ...rows(1, 1, "b/c.py")]));
    const groups = [...root.querySelectorAll("[role=group]")];
    expect(groups.map((g) => [g.getAttribute("aria-label"), g.querySelector(".h")?.textContent])).toEqual([
      ["a.py", "a.py (2 shown)"],
      ["b/c.py", "b/c.py (1 shown)"],
    ]);
  });

  it("gives groups with an equal display string distinct accessible names, from the view's labels", () => {
    const { root, panel, calls, rowBtns } = setup();
    const mk = (mid: string) => `${"x".repeat(99)}${mid}${"y".repeat(100)}`;
    const shown = `${"x".repeat(99)}\u2026${"y".repeat(100)}`;
    panel.render(U("usages", 2, 0, [...rows(1, 1, mk("AB")), ...rows(1, 2, mk("CB"))]));
    const groups = [...root.querySelectorAll("[role=group]")];
    expect(groups.map((g) => [g.getAttribute("aria-label"), g.querySelector(".h")?.textContent])).toEqual([
      [shown, `${shown} (1 shown)`],
      [`${shown} (2)`, `${shown} (2) (1 shown)`],
    ]);
    userClick(rowBtns()[1]);
    expect(calls.jump.map((r) => r.path)).toEqual([mk("CB")]);
    panel.render(U("usages", 1, 0, rows(1)));
    expect(root.querySelector("[role=group]")?.getAttribute("aria-label")).toBe("a.py");
  });

  it("has a style element and renders hostile paths as text only", () => {
    const { root, panel } = setup();
    const evil = '<img src=x onerror=x><script>x()</script>"';
    panel.render(U("usages", 1, 0, rows(1, 3, evil)));
    expect(root.querySelector("style")).not.toBeNull();
    expect(root.querySelectorAll("img, script")).toHaveLength(0);
    expect(root.querySelector("button")?.textContent).toBe(`${evil} line 3`);
  });
});

describe("keyboard", () => {
  const three = () => {
    const s = setup();
    s.panel.render(U("usages", 3, 0, rows(3)));
    s.panel.focus();
    return s;
  };

  it("roving tabindex: ArrowDown/ArrowUp wrap, Home/End jump, handled keys are prevented, one tab stop", () => {
    const { rowBtns, root, press } = three();
    const b = rowBtns();
    expect(b.map((x) => x.tabIndex)).toEqual([0, -1, -1]);
    expect(root.activeElement).toBe(b[0]);
    const prevented = [press("ArrowDown").defaultPrevented];
    expect([root.activeElement, b.map((x) => x.tabIndex)]).toEqual([b[1], [-1, 0, -1]]);
    press("ArrowDown");
    prevented.push(press("ArrowDown").defaultPrevented);
    expect(root.activeElement).toBe(b[0]);
    prevented.push(press("ArrowUp").defaultPrevented);
    expect(root.activeElement).toBe(b[2]);
    prevented.push(press("Home").defaultPrevented);
    expect(root.activeElement).toBe(b[0]);
    prevented.push(press("End").defaultPrevented);
    expect(root.activeElement).toBe(b[2]);
    expect([b.map((x) => x.tabIndex), prevented]).toEqual([
      [-1, -1, 0],
      [true, true, true, true, true],
    ]);
  });

  it("Enter on the focused row calls onJump(row) once and prevents the synthetic click", () => {
    const { calls, press, panel } = setup();
    const rs = rows(3);
    panel.render(U("usages", 3, 0, rs));
    panel.focus();
    press("ArrowDown");
    expect([press("Enter").defaultPrevented, calls.jump]).toEqual([true, [rs[1]]]);
  });

  it("a script-made click or Enter on a row never calls onJump (isTrusted false), but a trusted one does", () => {
    const { rowBtns, calls, panel } = setup();
    panel.render(U("usages", 3, 0, rows(3)));
    const rs = rowBtns();
    rs[0]?.click();
    rs[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    rs[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
    expect(calls.jump).toEqual([]);
    userClick(rs[0]);
    expect(calls.jump).toHaveLength(1);
  });

  it("the root is CLOSED unless a caller asks for open: the page cannot reach the rows", () => {
    const parent = document.createElement("div");
    const p = mountPanel(parent, { onJump: () => undefined, onClose: () => undefined, onMore: () => undefined });
    expect(parent.firstElementChild?.shadowRoot).toBeNull();
    expect(p.host).toBe(parent.firstElementChild);
    p.destroy();
  });

  it("a row is bound to its data, not to its attribute: rewriting data-row changes nothing", () => {
    const { rowBtns, calls, panel } = setup();
    const rs = rows(3);
    panel.render(U("usages", 3, 0, rs));
    (rowBtns()[0] as HTMLElement).dataset.row = "2";
    userClick(rowBtns()[0]);
    expect(calls.jump).toEqual([rs[0]]);
  });

  it("a mouse click jumps only if its pointerdown started on the SAME row and was trusted", () => {
    const { rowBtns, calls, panel } = setup();
    panel.render(U("usages", 3, 0, rows(3)));
    const down = (el: Element | undefined, trusted = true) => {
      const e = new PointerEvent("pointerdown", { bubbles: true, composed: true });
      if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
      el?.dispatchEvent(e);
    };
    const click = (el: Element | undefined) => {
      const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 1 });
      Object.defineProperty(e, "isTrusted", { value: true });
      el?.dispatchEvent(e);
    };
    const [a, b] = rowBtns();
    click(a); // no pointerdown at all
    down(a);
    click(b); // pressed on one row, released on another
    down(a, false);
    click(a); // an untrusted pointerdown
    expect(calls.jump).toEqual([]);
    down(a);
    click(a);
    expect(calls.jump).toHaveLength(1);
    click(a); // the press is spent: a second click without a new pointerdown does not jump again
    expect(calls.jump).toHaveLength(1);
  });

  it("click on a row jumps and makes it the roving stop; click elsewhere does nothing", () => {
    const { panel, calls, rowBtns, region, root } = setup();
    const rs = rows(3);
    panel.render(U("usages", 3, 0, rs));
    userClick(rowBtns()[2]);
    expect([calls.jump, rowBtns().map((x) => x.tabIndex), root.activeElement]).toEqual([
      [rs[2]],
      [-1, -1, 0],
      rowBtns()[2],
    ]);
    (region.querySelector(".banner") as HTMLElement).click();
    region.click();
    expect([calls.jump.length, calls.more, calls.close]).toEqual([1, [], 0]);
  });

  it("Esc restores focus only to a connected element, then closes", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const spy = vi.spyOn(outside, "focus");
    const a = setup({ restoreFocus: outside });
    a.panel.render(U("usages", 1, 0, rows(1)));
    a.panel.focus();
    a.press("Escape");
    expect([spy.mock.calls.length, document.activeElement, a.calls.close]).toEqual([1, outside, 1]);
    const gone = document.createElement("button");
    const goneSpy = vi.spyOn(gone, "focus");
    const b = setup({ restoreFocus: gone });
    b.panel.render(U("usages", 1, 0, rows(1)));
    b.panel.focus();
    b.press("Escape");
    expect([goneSpy.mock.calls.length, b.calls.close]).toEqual([0, 1]);
  });
});

describe("paging", () => {
  it("Show more appears only while rows remain, appends pages in order and keeps focus where it is put", () => {
    const { panel, root, region, calls, rowBtns, moreBtn } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    expect([rowBtns().length, moreBtn()?.textContent]).toEqual([20, "Show 20 more"]);
    userClick(moreBtn());
    expect([calls.more, root.activeElement]).toEqual([[1], region]);
    panel.render(U("usages", 45, 1, rows(20, 21)));
    expect([rowBtns().length, moreBtn()?.textContent, rowBtns()[39]?.textContent, root.activeElement]).toEqual([
      40,
      "Show 5 more",
      "a.py line 40",
      region,
    ]);
    panel.render(U("usages", 45, 2, rows(5, 41)));
    expect([rowBtns().length, moreBtn()]).toEqual([45, null]);
    panel.render(U("usages", 45, 0, rows(20)));
    expect(rowBtns()).toHaveLength(20);
  });

  it("Show more asks for the next page only for the user's own click: a script's click does nothing", () => {
    const { panel, calls, moreBtn, rowBtns } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    moreBtn()?.click();
    moreBtn()?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(calls.more).toEqual([]);
    userClick(moreBtn());
    expect(calls.more).toEqual([1]);
    // a trusted press on a row released on Show more is not a click on Show more
    const down = new PointerEvent("pointerdown", { bubbles: true, composed: true });
    Object.defineProperty(down, "isTrusted", { value: true });
    rowBtns()[0]?.dispatchEvent(down);
    const up = new MouseEvent("click", { bubbles: true, composed: true, detail: 1 });
    Object.defineProperty(up, "isTrusted", { value: true });
    moreBtn()?.dispatchEvent(up);
    expect(calls.more).toEqual([1]);
  });

  it("a press that began before a re-render does not count for the new buttons", () => {
    const { panel, calls, moreBtn } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    const down = new PointerEvent("pointerdown", { bubbles: true, composed: true });
    Object.defineProperty(down, "isTrusted", { value: true });
    moreBtn()?.dispatchEvent(down); // pressed on Show more, dragged out, never released on it
    panel.render(U("usages", 45, 0, rows(20))); // the buttons are replaced
    const click = new MouseEvent("click", { bubbles: true, composed: true, detail: 1 });
    Object.defineProperty(click, "isTrusted", { value: true });
    moreBtn()?.dispatchEvent(click);
    expect(calls.more).toEqual([]);
  });

  it("a replayed page does not duplicate rows", () => {
    const { panel, rowBtns } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    panel.render(U("usages", 45, 1, rows(20, 21)));
    panel.render(U("usages", 45, 1, rows(20, 21)));
    expect(rowBtns()).toHaveLength(40);
  });

  it.each([
    ["a skipped page", U("usages", 65, 2, rows(20, 41))],
    ["another key", U("usages", 65, 1, rows(20, 21), "other")],
  ])("%s after page 0 is earlier-not-loaded with only its own rows", (_n, next) => {
    const { panel, region, rowBtns, live } = setup();
    panel.render(U("usages", 65, 0, rows(20)));
    panel.render(next);
    expect([region.dataset.state, rowBtns().length, live.textContent]).toEqual([
      "earlier-not-loaded",
      20,
      "Earlier results are not loaded",
    ]);
  });
});

describe("destroy and containment", () => {
  it("removes the host and both listeners: a retained region fires no callback even with its rows retained", () => {
    const { parent, root, region, calls, panel, rowBtns, moreBtn, press } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    const btn = rowBtns()[0] as HTMLButtonElement;
    const more = moreBtn() as HTMLButtonElement;
    panel.destroy();
    expect([parent.childElementCount, root.childElementCount]).toEqual([0, 0]);
    press("Escape", {}, {}, region);
    press("Enter", {}, {}, btn);
    btn.click();
    more.click();
    expect([calls.close, calls.jump.length, calls.more.length]).toEqual([0, 0, 0]);
  });

  it("creates no timers", () => {
    vi.useFakeTimers();
    const { panel, press } = setup();
    panel.render({ status: "loading" });
    panel.render(U("usages", 2, 0, rows(2)));
    panel.focus();
    press("ArrowDown");
    panel.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("action menu buttons (ADR-0019 D8)", () => {
  const actions = [
    { id: "definition", label: "Go to definition a.py:7" },
    { id: "usages", label: "Find usages" },
  ];
  const buttons = (root: ShadowRoot) => [...root.querySelectorAll("button")];
  const pointerdown = (el: Element, trusted = true) => {
    const e = new Event("pointerdown", { bubbles: true, composed: true });
    if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
    el.dispatchEvent(e);
  };
  const click = (el: Element, detail: number, trusted = true) => {
    const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail });
    if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
    el.dispatchEvent(e);
  };

  it("draws the header, the actions and Close; no actions means pending", () => {
    const t = setup({ onAction: () => undefined });
    t.panel.renderMenu("Looking up", []);
    expect(buttons(t.root).map((b) => b.textContent)).toEqual(["Close"]);
    expect(t.region.getAttribute("aria-busy")).toBe("true");
    t.panel.renderMenu("foo", actions);
    expect(buttons(t.root).map((b) => b.textContent)).toEqual(["Go to definition a.py:7", "Find usages", "Close"]);
    expect(t.region.getAttribute("aria-busy")).toBe("false");
  });

  it("an action or Close runs only for a click that began on that button, or a keyboard activation", () => {
    const ids: string[] = [];
    const t = setup({ onAction: (id) => ids.push(id) });
    t.panel.renderMenu("foo", actions);
    const [def, usages, close] = buttons(t.root) as unknown as [HTMLElement, HTMLElement, HTMLElement];
    click(def, 1); // the opening tap's compatibility click: no pointerdown on the button
    click(close, 1);
    pointerdown(usages);
    click(def, 1); // began on another button
    click(def, 1, false);
    pointerdown(def, false);
    click(def, 1);
    expect(ids).toEqual([]);
    expect(t.calls.close).toBe(0);
    pointerdown(def);
    click(def, 1);
    click(usages, 0); // Enter
    pointerdown(close);
    click(close, 1);
    expect(ids).toEqual(["definition", "usages"]);
    expect(t.calls.close).toBe(1);
  });

  it("a re-render under a pressed button cancels the press", () => {
    const ids: string[] = [];
    const t = setup({ onAction: (id) => ids.push(id) });
    t.panel.renderMenu("Looking up", []);
    pointerdown(buttons(t.root)[0] as Element);
    t.panel.renderMenu("foo", actions);
    click(buttons(t.root)[0] as Element, 1);
    expect(ids).toEqual([]);
  });
});
