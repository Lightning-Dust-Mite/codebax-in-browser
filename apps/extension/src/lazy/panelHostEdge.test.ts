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
    flags: { isComposing?: boolean; repeat?: boolean; keyCode?: number } = {},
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
    const closed = vi.fn(() => {
      throw new Error("close");
    });
    const jumped = vi.fn(() => {
      throw new Error("jump");
    });
    const { panel, press, rowBtns, region, root } = setup({ restoreFocus: outside, onClose: closed, onJump: jumped });
    panel.render(U("usages", 2, 0, rows(2)));
    panel.focus();
    press("Escape");
    userClick(rowBtns()[0]);
    press("Enter");
    expect([closed.mock.calls.length, jumped.mock.calls.length]).toEqual([1, 2]);
    press("ArrowDown");
    expect(root.activeElement).toBe(rowBtns()[1]);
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

  it("keyCode 229 (Safari IME) is ignored like a composition", () => {
    const { calls, press } = three();
    const evs = [press("Enter", {}, { keyCode: 229 }), press("ArrowDown", {}, { keyCode: 229 })];
    expect([evs.map((e) => e.defaultPrevented), calls.jump]).toEqual([[false, false], []]);
  });

  it("Escape is prevented and closes once; a held Escape is consumed and closes nothing", () => {
    const { calls, press } = three();
    const held = press("Escape", {}, { repeat: true });
    expect([held.defaultPrevented, calls.close]).toEqual([true, 0]);
    expect([press("Escape").defaultPrevented, calls.close]).toEqual([true, 1]);
  });

  it("a throwing onMore is swallowed and the panel keeps working", () => {
    const more = vi.fn(() => {
      throw new Error("more");
    });
    const { panel, moreBtn, region, root, rowBtns } = setup({ onMore: more });
    panel.render(U("usages", 45, 0, rows(20)));
    userClick(moreBtn());
    expect([more.mock.calls.length, root.activeElement]).toEqual([1, region]);
    panel.render(U("usages", 45, 1, rows(20, 21)));
    expect(rowBtns()).toHaveLength(40);
  });
});

describe("render robustness", () => {
  it("a throw while building the view renders unknown, replacing rows, announcement and carry", () => {
    const { panel, region, live, rowBtns } = setup();
    panel.render(U("usages", 45, 0, rows(20)));
    const boom = {
      get status(): string {
        throw new Error("boom");
      },
    } as unknown as UsagesResult;
    expect(() => panel.render(boom)).not.toThrow();
    expect([region.dataset.state, rowBtns().length, live.textContent]).toEqual([
      "unknown",
      0,
      "Usages could not be determined",
    ]);
    panel.render(U("usages", 45, 1, rows(20, 21)));
    expect(region.dataset.state).toBe("earlier-not-loaded");
  });

  it("the carry survives loading for the same key only; any other view resets it", () => {
    const run = (middle: UsagesResult, key: string) => {
      const { panel, region, rowBtns } = setup();
      panel.render(U("usages", 45, 0, rows(20)));
      panel.render(middle);
      panel.render(U("usages", 45, 1, rows(20, 21), key));
      return [region.dataset.state, rowBtns().length];
    };
    expect(run({ status: "loading" }, "k")).toEqual(["usages", 40]);
    expect(run({ status: "loading" }, "other")).toEqual(["earlier-not-loaded", 20]);
    expect(run({ status: "unavailable" }, "k")).toEqual(["earlier-not-loaded", 20]);
    expect(run({ status: "stale" }, "k")).toEqual(["earlier-not-loaded", 20]);
  });

  it("repeats the announcement when the key changes even if the text is equal, not when nothing changed", () => {
    const { panel, live } = setup();
    panel.render(U("usages", 2, 0, rows(2), "k1"));
    const first = live.firstChild;
    panel.render(U("usages", 2, 0, rows(2), "k1"));
    expect(live.firstChild).toBe(first);
    panel.render(U("usages", 2, 0, rows(2), "k2"));
    expect([live.firstChild === first, live.textContent]).toEqual([false, "2 usages shown"]);
  });

  describe("host contract", () => {
    const ownerOf = (name: string) => {
      let proto: object | null = Object.getPrototypeOf(document.createElement("div"));
      while (proto && !Object.hasOwn(proto, name)) proto = Object.getPrototypeOf(proto);
      return proto as EventTarget;
    };

    it("registers exactly three listeners and destroy removes those same three", () => {
      const add = vi.spyOn(ownerOf("addEventListener"), "addEventListener");
      const rem = vi.spyOn(ownerOf("removeEventListener"), "removeEventListener");
      try {
        const { panel } = setup();
        panel.render(U("usages", 45, 0, rows(20)));
        panel.render({ status: "loading" });
        panel.destroy();
        const pairs = (calls: unknown[][]) => calls.map((c) => [c[0], c[1]]);
        expect(add.mock.calls.map((c) => c[0])).toEqual(["keydown", "click", "pointerdown"]);
        expect(pairs(rem.mock.calls)).toEqual(pairs(add.mock.calls));
      } finally {
        add.mockRestore();
        rem.mockRestore();
      }
    });

    it("restores focus before calling onClose", () => {
      const log: string[] = [];
      const outside = document.createElement("button");
      document.body.append(outside);
      vi.spyOn(outside, "focus").mockImplementation(() => {
        log.push("focus");
      });
      const { panel, press } = setup({
        restoreFocus: outside,
        onClose: () => {
          log.push("close");
        },
      });
      panel.render(U("usages", 1, 0, rows(1)));
      panel.focus();
      press("Escape");
      expect(log).toEqual(["focus", "close"]);
    });

    it("onJump receives a fresh plain copy of the row each time", () => {
      const rs = rows(2);
      const got: UsageRow[] = [];
      const { panel, rowBtns } = setup({ onJump: (r) => got.push(r) });
      panel.render(U("usages", 2, 0, rs));
      userClick(rowBtns()[0]);
      userClick(rowBtns()[0]);
      const [a, b] = got as [UsageRow, UsageRow];
      expect([a === rs[0], a === b, a]).toEqual([false, false, rs[0]]);
      a.path = "evil";
      userClick(rowBtns()[0]);
      expect(got[2]).toEqual(rs[0]);
    });
  });
});
