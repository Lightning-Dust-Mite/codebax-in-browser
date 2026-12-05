// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACK_ACTION, showBackChip } from "./backChip";

// MOCK/UNIT ONLY (happy-dom).

afterEach(() => document.body.replaceChildren());

const button = (host: Element) => host.shadowRoot?.querySelector("button") as HTMLButtonElement;
function userClick(target: Element): void {
  const e = new MouseEvent("click", { bubbles: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
}

describe("back chip", () => {
  it("shows text only, with one Back button", () => {
    const chip = showBackChip(document.body, "<b>x</b>", () => undefined);
    const host = document.body.lastElementChild as Element;
    expect(host.shadowRoot?.querySelector("span")?.textContent).toBe("<b>x</b>");
    expect(host.shadowRoot?.querySelectorAll("b, script, a, img")).toHaveLength(0);
    expect(button(host).textContent).toBe(BACK_ACTION);
    chip.destroy();
  });

  it("only a trusted click goes back, once per click", () => {
    const onBack = vi.fn();
    const chip = showBackChip(document.body, "Back to line 3", onBack);
    const host = document.body.lastElementChild as Element;
    button(host).click();
    host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onBack).not.toHaveBeenCalled();
    userClick(button(host));
    userClick(button(host));
    expect(onBack).toHaveBeenCalledTimes(2);
    chip.destroy();
  });

  it("setText replaces the label; destroy removes it, is idempotent and disarms the button", () => {
    const onBack = vi.fn();
    const chip = showBackChip(document.body, "a", onBack);
    const host = document.body.lastElementChild as Element;
    const b = button(host);
    chip.setText("b");
    expect(host.shadowRoot?.querySelector("span")?.textContent).toBe("b");
    chip.destroy();
    chip.destroy();
    chip.setText("c");
    userClick(b);
    expect(onBack).not.toHaveBeenCalled();
    expect(document.body.children).toHaveLength(0);
  });

  it("installs no timer and takes no focus", () => {
    const spies = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    const before = document.activeElement;
    const chip = showBackChip(document.body, "a", () => undefined);
    expect(document.activeElement).toBe(before);
    chip.destroy();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
