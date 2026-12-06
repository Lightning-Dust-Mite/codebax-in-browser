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
});
