// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStaleChip, STALE_CHIP_ACTION, STALE_CHIP_TEXT } from "./staleChip";

// MOCK/UNIT ONLY (happy-dom). Nothing here says anything about focus, scroll or selection in a real browser or in GitHub's DOM.

afterEach(() => {
  document.body.replaceChildren();
});

function setupPage() {
  const input = document.createElement("input");
  const code = document.createElement("p");
  code.textContent = "const answer = 42;";
  document.body.append(input, code);
  input.focus();
  window.scrollTo(0, 123);
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return { input, selection: selection?.toString() ?? "", scrollY: window.scrollY };
}

/** A click the browser produced for the user: happy-dom cannot make one, so the flag is set on the instance. */
function userClick(target: Element): void {
  const e = new MouseEvent("click", { bubbles: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
}

const button = (host: Element) => host.shadowRoot?.querySelector("button") as HTMLButtonElement;

describe("stale chip", () => {
  it("[mock port] shows the text and the action in a status region, text only", () => {
    const chip = createStaleChip({ parent: document.body, onRefresh: () => undefined });
    const root = chip.host.shadowRoot;
    expect(root?.querySelector('[role="status"] span')?.textContent).toBe(STALE_CHIP_TEXT);
    expect(button(chip.host).textContent).toBe(STALE_CHIP_ACTION);
    expect(button(chip.host).type).toBe("button");
    expect(root?.querySelectorAll("script, img, a, iframe")).toHaveLength(0);
    chip.destroy();
  });

  it("[mock port] mount and unmount leave scrollY, activeElement and selection unchanged and never call onRefresh", () => {
    const { input, selection, scrollY } = setupPage();
    const onRefresh = vi.fn();
    const chip = createStaleChip({ parent: document.body, onRefresh });
    expect(window.scrollY).toBe(scrollY);
    expect(document.activeElement).toBe(input);
    expect(window.getSelection()?.toString()).toBe(selection);
    chip.destroy();
    expect(window.scrollY).toBe(scrollY);
    expect(document.activeElement).toBe(input);
    expect(window.getSelection()?.toString()).toBe(selection);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("[mock port] other events (hover, focus, keys, text click) never refresh; each click refreshes once", () => {
    const onRefresh = vi.fn();
    const chip = createStaleChip({ parent: document.body, onRefresh });
    const b = button(chip.host);
    const text = chip.host.shadowRoot?.querySelector("span") as HTMLElement;
    for (const type of ["mouseover", "mousedown", "mouseup", "pointerdown"])
      b.dispatchEvent(new Event(type, { bubbles: true }));
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    b.focus();
    b.blur();
    text.click();
    chip.host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onRefresh).not.toHaveBeenCalled();
    userClick(b);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    userClick(b);
    expect(onRefresh).toHaveBeenCalledTimes(2);
    chip.destroy();
  });

  it("[mock port] destroy removes the host, is idempotent and a later click does nothing", () => {
    const onRefresh = vi.fn();
    const chip = createStaleChip({ parent: document.body, onRefresh });
    const b = button(chip.host);
    chip.destroy();
    chip.destroy();
    expect(document.body.contains(chip.host)).toBe(false);
    expect(document.body.children).toHaveLength(0);
    userClick(b);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("[mock port] a script's click is ignored: the button's click method and a dispatched click have isTrusted false", () => {
    const onRefresh = vi.fn();
    const chip = createStaleChip({ parent: document.body, onRefresh });
    const b = button(chip.host);
    b.click();
    b.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const forged = new MouseEvent("click", { bubbles: true });
    Object.defineProperty(forged, "isTrusted", { value: "true" }); // not the boolean true
    b.dispatchEvent(forged);
    expect(onRefresh).not.toHaveBeenCalled();
    userClick(b);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    chip.destroy();
  });

  it("[mock port] installs no timer and no observer", () => {
    const timers = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    const chip = createStaleChip({ parent: document.body, onRefresh: () => undefined });
    chip.destroy();
    for (const spy of [...timers, raf]) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
