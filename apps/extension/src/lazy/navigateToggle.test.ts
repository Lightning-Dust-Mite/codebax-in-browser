// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { showNavigateToggle, TOGGLE_LABEL } from "./navigateToggle";

// MOCK/UNIT ONLY (happy-dom): nothing here says anything about a real phone, its touch events or layout.

afterEach(() => document.body.replaceChildren());

const button = (host: Element) => host.shadowRoot?.querySelector("button") as HTMLButtonElement;
function userClick(target: Element): void {
  const e = new MouseEvent("click", { bubbles: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
}

describe("navigate toggle", () => {
  it("is a labelled, unpressed button that only a trusted click flips, and each flip is reported", () => {
    const onChange = vi.fn();
    const t = showNavigateToggle(document.body, onChange);
    const host = document.body.lastElementChild as Element;
    expect(button(host).textContent).toBe(TOGGLE_LABEL);
    expect(button(host).getAttribute("aria-pressed")).toBe("false");
    button(host).click();
    expect(onChange).not.toHaveBeenCalled();
    userClick(button(host));
    expect(button(host).getAttribute("aria-pressed")).toBe("true");
    expect(t.on).toBe(true);
    userClick(button(host));
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    expect(t.on).toBe(false);
  });

  it("a throwing listener keeps the state; destroy removes it, turns it off and disarms the button", () => {
    const t = showNavigateToggle(document.body, () => {
      throw new Error("x");
    });
    const host = document.body.lastElementChild as Element;
    const b = button(host);
    expect(() => userClick(b)).not.toThrow();
    expect(t.on).toBe(true);
    t.destroy();
    t.destroy();
    expect(t.on).toBe(false);
    userClick(b);
    expect(t.on).toBe(false);
    expect(document.body.children).toHaveLength(0);
  });

  it("installs no timer and takes no focus", () => {
    const spies = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    const before = document.activeElement;
    const t = showNavigateToggle(document.body, () => undefined);
    expect(document.activeElement).toBe(before);
    t.destroy();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  describe("visual viewport anchoring (ADR-0019 D5, U7)", () => {
    function fakeViewport(init: { w: number; h: number; left: number; top: number }) {
      const vv = Object.assign(new EventTarget(), {
        width: init.w,
        height: init.h,
        offsetLeft: init.left,
        offsetTop: init.top,
      });
      const add = vi.spyOn(vv, "addEventListener");
      const remove = vi.spyOn(vv, "removeEventListener");
      vi.stubGlobal("visualViewport", vv);
      Object.defineProperty(document.documentElement, "clientWidth", { value: 980, configurable: true });
      Object.defineProperty(document.documentElement, "clientHeight", { value: 1200, configurable: true });
      return { vv, add, remove };
    }
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      Reflect.deleteProperty(document.documentElement, "clientWidth");
      Reflect.deleteProperty(document.documentElement, "clientHeight");
    });

    it("places the toggle inside a visual viewport smaller than an overflowing layout viewport, and follows resize and scroll", () => {
      const { vv } = fakeViewport({ w: 390, h: 844, left: 0, top: 0 });
      const t = showNavigateToggle(document.body, () => undefined);
      const b = button(document.body.lastElementChild as Element);
      // right edge = layout width - right = 980 - 606 = 374 = 390 - 16; bottom edge = 1200 - 452 = 748 = 844 - 96
      expect(b.style.right).toBe("606px");
      expect(b.style.bottom).toBe("452px");
      vv.offsetLeft = 100;
      vv.offsetTop = 300;
      vv.dispatchEvent(new Event("scroll"));
      expect(b.style.right).toBe("506px");
      expect(b.style.bottom).toBe("152px");
      vv.width = 300;
      vv.height = 500;
      vv.dispatchEvent(new Event("resize"));
      expect(b.style.right).toBe("596px");
      expect(b.style.bottom).toBe("496px");
      t.destroy();
    });

    it("keeps the default offsets when the visual viewport is larger than the layout viewport", () => {
      fakeViewport({ w: 1200, h: 1500, left: 0, top: 0 });
      showNavigateToggle(document.body, () => undefined);
      const b = button(document.body.lastElementChild as Element);
      expect(b.style.right).toBe("16px");
      expect(b.style.bottom).toBe("96px");
    });

    it("never goes closer to the edge than the default CSS offsets", () => {
      fakeViewport({ w: 980, h: 1200, left: 0, top: 0 });
      showNavigateToggle(document.body, () => undefined);
      const b = button(document.body.lastElementChild as Element);
      expect(b.style.right).toBe("16px");
      expect(b.style.bottom).toBe("96px");
    });

    it("registers passive listeners only while mounted and removes every one on destroy (listener spies balance, no timer)", () => {
      const timers = [
        vi.spyOn(globalThis, "setTimeout"),
        vi.spyOn(globalThis, "setInterval"),
        vi.spyOn(globalThis, "requestAnimationFrame"),
      ];
      const { vv, add, remove } = fakeViewport({ w: 390, h: 844, left: 0, top: 0 });
      const t = showNavigateToggle(document.body, () => undefined);
      expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(["resize", "scroll"]);
      for (const c of add.mock.calls) expect((c[2] as AddEventListenerOptions).passive).toBe(true);
      t.destroy();
      t.destroy();
      expect(remove.mock.calls.map((c) => [c[0], c[1]]).sort()).toEqual(add.mock.calls.map((c) => [c[0], c[1]]).sort());
      vv.offsetTop = 50;
      expect(() => vv.dispatchEvent(new Event("scroll"))).not.toThrow();
      expect(document.body.children).toHaveLength(0);
      for (const s of timers) expect(s).not.toHaveBeenCalled();
    });

    it("keeps the CSS position when visualViewport is absent", () => {
      vi.stubGlobal("visualViewport", undefined);
      showNavigateToggle(document.body, () => undefined);
      const b = button(document.body.lastElementChild as Element);
      expect(b.style.right).toBe("");
      expect(b.style.bottom).toBe("");
    });
  });
});
