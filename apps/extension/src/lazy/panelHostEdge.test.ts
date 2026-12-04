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
    (to ?? root.activeElement ?? region).dispatchEvent(ev);
    return ev;
  };
  return { parent, host, root, region, live, panel, calls, rowBtns, moreBtn, press };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("keyboard edge cases", () => {
  const three = () => {
    const s = setup();
    s.panel.render(U("usages", 3, 0, rows(3)));
    s.panel.focus();
    return s;
  };

  it.each([["ctrlKey"], ["altKey"], ["metaKey"], ["shiftKey"]])(
    "%s held: ArrowDown, Enter and Escape are ignored",
    (mod) => {
      const { calls, press, root, rowBtns } = three();
      const leaked = vi.fn();
      document.addEventListener("keydown", leaked);
      const evs = ["ArrowDown", "Enter", "Escape"].map((k) => press(k, { [mod]: true } as KeyboardEventInit));
      document.removeEventListener("keydown", leaked);
      expect([evs.map((e) => e.defaultPrevented), root.activeElement, calls.jump, calls.close]).toEqual([
        [false, false, false],
        rowBtns()[0],
        [],
        0,
      ]);
      expect(leaked).toHaveBeenCalledTimes(3);
    },
  );

  it("an IME composition is ignored; a held Enter is consumed but jumps nothing", () => {
    const { calls, press } = three();
    const comp = [
      press("Enter", {}, { isComposing: true }),
      press("Escape", {}, { isComposing: true }),
      press("ArrowDown", {}, { isComposing: true }),
    ];
    expect([comp.map((e) => e.defaultPrevented), calls.jump, calls.close]).toEqual([[false, false, false], [], 0]);
    const held = press("Enter", {}, { repeat: true });
    expect([held.defaultPrevented, calls.jump]).toEqual([true, []]);
    press("Enter");
    expect(calls.jump).toHaveLength(1);
  });

  it("acts on rows only: arrows and Enter do nothing on Show more or on the region, Escape works anywhere", () => {
    const { panel, root, region, moreBtn, calls, press } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    const more = moreBtn() as HTMLButtonElement;
    more.focus();
    const evs = [press("ArrowDown"), press("End"), press("Enter")];
    expect([evs.map((e) => e.defaultPrevented), root.activeElement, calls.jump]).toEqual([
      [false, false, false],
      more,
      [],
    ]);
    region.focus();
    expect([press("ArrowDown").defaultPrevented, root.activeElement]).toEqual([false, region]);
    more.focus();
    press("Escape");
    expect(calls.close).toBe(1);
  });

  it("handled keys do not reach the page, unhandled keys do", () => {
    const { press } = three();
    const leaked = vi.fn();
    document.addEventListener("keydown", leaked);
    for (const k of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"]) press(k);
    expect(leaked).not.toHaveBeenCalled();
    press("a");
    document.removeEventListener("keydown", leaked);
    expect(leaked).toHaveBeenCalledTimes(1);
  });

  it("a throwing callback is swallowed: onClose still runs, the panel stays usable", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    vi.spyOn(outside, "focus").mockImplementation(() => {
      throw new Error("focus");
    });
    const errors = vi.fn();
    window.addEventListener("error", errors);
    const closed = vi.fn(() => {
      throw new Error("close");
    });
    const jumped = vi.fn(() => {
      throw new Error("jump");
    });
    const { panel, press, rowBtns, region } = setup({ restoreFocus: outside, onClose: closed, onJump: jumped });
    panel.render(U("usages", 2, 0, rows(2)));
    panel.focus();
    press("Escape");
    rowBtns()[0]?.click();
    press("Enter");
    window.removeEventListener("error", errors);
    expect([closed.mock.calls.length, jumped.mock.calls.length, errors.mock.calls.length]).toEqual([1, 2, 0]);
    panel.render({ status: "stale" });
    expect(region.dataset.state).toBe("stale");
  });

  it("keeps focus on the same row across a re-render, clamps when the list shrank, and falls back to the region", () => {
    const { panel, rowBtns, root, region, press } = three();
    press("End");
    panel.render(U("usages", 3, 0, rows(3)));
    expect(root.activeElement).toBe(rowBtns()[2]);
    panel.render(U("usages", 1, 0, rows(1), "other"));
    expect([rowBtns().length, root.activeElement]).toEqual([1, rowBtns()[0]]);
    panel.render(U("none", 0, 0, []));
    expect(root.activeElement).toBe(region);
  });

  it("destroy twice is harmless and render after destroy is a no-op", () => {
    const { parent, root, live, panel } = setup();
    panel.render(U("usages", 2, 0, rows(2)));
    panel.destroy();
    expect(() => panel.destroy()).not.toThrow();
    panel.render(U("none", 0, 0, []));
    expect([parent.childElementCount, root.childElementCount, live.textContent]).toEqual([0, 0, "2 usages shown"]);
  });
});
