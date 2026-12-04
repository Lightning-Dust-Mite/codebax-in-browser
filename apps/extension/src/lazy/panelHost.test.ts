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
): UsagesResult => ({
  status: "usages",
  state,
  total,
  page,
  rows: rs,
});

function setup(extra: Partial<PanelOptions> = {}) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const calls = { jump: [] as UsageRow[], close: 0, more: [] as number[] };
  const panel = mountPanel(parent, {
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
  const key = (k: string) =>
    (root.activeElement ?? region).dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
    );
  return { parent, host, root, region, live, panel, calls, rowBtns, key };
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

  it("the none text appears for none only, in the panel text as well", () => {
    const { root, panel } = setup();
    for (const r of [
      U("partial", 1, 0, rows(1)),
      U("unknown", 0, 0, []),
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
  it("roving tabindex: ArrowDown/ArrowUp wrap, Home/End jump, one tab stop", () => {
    const { panel, rowBtns, root, key } = setup();
    panel.render(U("usages", 3, 0, rows(3)));
    const b = rowBtns();
    expect(b.map((x) => x.tabIndex)).toEqual([0, -1, -1]);
    panel.focus();
    expect(root.activeElement).toBe(b[0]);
    key("ArrowDown");
    expect([root.activeElement, b.map((x) => x.tabIndex)]).toEqual([b[1], [-1, 0, -1]]);
    key("ArrowDown");
    key("ArrowDown");
    expect(root.activeElement).toBe(b[0]);
    key("ArrowUp");
    expect(root.activeElement).toBe(b[2]);
    key("Home");
    expect(root.activeElement).toBe(b[0]);
    key("End");
    expect(root.activeElement).toBe(b[2]);
    expect(b.map((x) => x.tabIndex)).toEqual([-1, -1, 0]);
  });

  it("Enter on the focused row calls onJump(row) once and prevents the synthetic click", () => {
    const { panel, calls, key } = setup();
    const rs = rows(3);
    panel.render(U("usages", 3, 0, rs));
    panel.focus();
    key("ArrowDown");
    const notPrevented = key("Enter");
    expect([calls.jump, notPrevented]).toEqual([[rs[1]], false]);
  });

  it("click on a row jumps to that row", () => {
    const { panel, calls, rowBtns } = setup();
    const rs = rows(3);
    panel.render(U("usages", 3, 0, rs));
    rowBtns()[2]?.click();
    expect(calls.jump).toEqual([rs[2]]);
  });

  it("Esc restores focus to the injected element, then closes", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const { panel, calls, key } = setup({ restoreFocus: outside });
    panel.render(U("usages", 1, 0, rows(1)));
    panel.focus();
    key("Escape");
    expect([document.activeElement, calls.close]).toEqual([outside, 1]);
  });

  it("Esc with a disconnected restore element still closes and does not throw", () => {
    const gone = document.createElement("button");
    const { panel, calls, key } = setup({ restoreFocus: gone });
    panel.render(U("usages", 1, 0, rows(1)));
    panel.focus();
    key("Escape");
    expect([calls.close, document.activeElement === gone]).toEqual([1, false]);
  });

  it("keeps focus on the same row index across a re-render", () => {
    const { panel, rowBtns, root, key } = setup();
    panel.render(U("usages", 3, 0, rows(3)));
    panel.focus();
    key("End");
    panel.render(U("usages", 3, 0, rows(3)));
    expect(root.activeElement).toBe(rowBtns()[2]);
  });
});

describe("paging", () => {
  it("Show 20 more appears only while rows remain and appends pages in order", () => {
    const { panel, root, region, calls, rowBtns } = setup();
    const more = () => root.querySelector<HTMLButtonElement>("button[data-more]");
    panel.render(U("usages", 45, 0, rows(20)));
    expect([rowBtns().length, more()?.textContent]).toEqual([20, "Show 20 more"]);
    more()?.click();
    expect([calls.more, root.activeElement]).toEqual([[1], region]);
    panel.render(U("usages", 45, 1, rows(20, 21)));
    expect([rowBtns().length, more()?.textContent, rowBtns()[39]?.textContent]).toEqual([
      40,
      "Show 5 more",
      "a.py line 40",
    ]);
    panel.render(U("usages", 45, 2, rows(5, 41)));
    expect([rowBtns().length, more()]).toEqual([45, null]);
    panel.render(U("usages", 45, 0, rows(20)));
    expect(rowBtns()).toHaveLength(20);
  });
});

describe("destroy and containment", () => {
  it("removes the host, empties the shadow root and leaves no live listeners", () => {
    const { parent, root, region, calls, panel, rowBtns } = setup();
    panel.render(U("usages", 1, 0, rows(1)));
    const btn = rowBtns()[0] as HTMLButtonElement;
    panel.destroy();
    expect([parent.childElementCount, root.childElementCount]).toEqual([0, 0]);
    region.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect([calls.close, calls.jump.length]).toEqual([0, 0]);
  });

  it("creates no timers", () => {
    vi.useFakeTimers();
    const { panel, key } = setup();
    panel.render({ status: "loading" });
    panel.render(U("usages", 2, 0, rows(2)));
    panel.focus();
    key("ArrowDown");
    panel.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
