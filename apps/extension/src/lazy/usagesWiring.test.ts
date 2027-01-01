// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { virtualFile } from "../../tests/support/virtualFile";
import type { AdvancedDeps } from "./advancedController";
import type { NavigateRequest } from "./handle";
import { wireUsages } from "./usagesWiring";

// MOCK/UNIT ONLY. The advanced controller is replaced by a stub that hands the test the core handle, so `navigate` is called directly with
// events of the test's choosing: nothing here says anything about a real page, panel or worker.

const captured: { deps: AdvancedDeps | null } = { deps: null };
vi.mock("./advancedController", () => ({
  createAdvancedController: (deps: AdvancedDeps) => {
    captured.deps = deps;
    return {
      destroy: () => undefined,
      offerIndex: () => undefined,
      openUsagesAt: () => undefined,
      openMenuAt: () => undefined,
      closePanel: () => undefined,
    };
  },
}));

const SHA = "a".repeat(40);
const route = { owner: "o", repo: "r", key: `${SHA}/src/a.ts`, sha: SHA };
const hint = { sha: SHA, path: "src/a.ts" };
const request = (event: Event): NavigateRequest => ({
  binding: hint,
  target: { path: "src/b.ts", line: 7 },
  event,
});

let wiring: ReturnType<typeof wireUsages> | null = null;
const calls: string[] = [];

function boot(active = true) {
  const assign = vi.fn();
  vi.stubGlobal("location", {
    href: `https://github.com/o/r/blob/${SHA}/src/a.ts`,
    pathname: `/o/r/blob/${SHA}/src/a.ts`,
    assign,
  });
  wiring = wireUsages({
    send: () => Promise.resolve(undefined),
    chunk: { lookupAt: () => Promise.resolve({ kind: "no-token" }) },
    readHint: () => hint,
    readRoute: () => route,
    userActive: () => active,
    refresh: () => undefined,
    getHref: () => `https://github.com/o/r/blob/${SHA}/src/a.ts`,
    coarse: () => false,
  });
  const handle = captured.deps?.handle as { navigate(r: NavigateRequest): boolean };
  return { assign, handle, deps: captured.deps as AdvancedDeps };
}

/** A panel host with a CLOSED root and a row inside it; events dispatched on the row cross the host. */
function panelHostWithRow(): { host: HTMLElement; row: HTMLElement } {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  const row = document.createElement("button");
  root.appendChild(row);
  document.body.appendChild(host);
  return { host, row };
}

function trusted(target: Element, type = "click"): Event {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
  return e;
}

afterEach(() => {
  wiring?.destroy();
  wiring = null;
  captured.deps = null;
  calls.length = 0;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("core navigate for a usages row", () => {
  it("jumps for the very trusted event that passed through the panel host, once", () => {
    const { assign, handle, deps } = boot();
    const { host, row } = panelHostWithRow();
    deps.onPanelHost?.(host);
    const e = trusted(row);
    expect(handle.navigate(request(e))).toBe(true);
    expect(assign).toHaveBeenCalledWith(`/o/r/blob/${SHA}/src/b.ts#L7`);
    expect(handle.navigate(request(e))).toBe(false); // spent
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("F6: a trusted event that is NOT the captured one is refused (a different trusted click, a stale one, a fresh synthetic one)", () => {
    const { assign, handle, deps } = boot();
    const { host, row } = panelHostWithRow();
    deps.onPanelHost?.(host);
    const earlier = trusted(row);
    const later = trusted(row); // the core now holds `later`
    expect(handle.navigate(request(earlier))).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    // the refusal spent the activation: even the right event is gone now
    expect(handle.navigate(request(later))).toBe(false);
    const again = trusted(row);
    const synthetic = new MouseEvent("click", { bubbles: true });
    expect(handle.navigate(request(synthetic))).toBe(false);
    expect(handle.navigate(request(again))).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("a trusted click that did not pass through the panel host is refused, even when the request names it", () => {
    const { assign, handle, deps } = boot();
    const { host } = panelHostWithRow();
    deps.onPanelHost?.(host);
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    const e = trusted(outside);
    expect(handle.navigate(request(e))).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("with no panel host told to the core, nothing counts as in the panel", () => {
    const { assign, handle } = boot();
    const { row } = panelHostWithRow();
    const e = trusted(row);
    expect(handle.navigate(request(e))).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("after the panel host is cleared (panel closed) an old activation no longer counts", () => {
    const { assign, handle, deps } = boot();
    const { host, row } = panelHostWithRow();
    deps.onPanelHost?.(host);
    const e = trusted(row);
    deps.onPanelHost?.(null);
    expect(handle.navigate(request(e))).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("no live user activation: refused", () => {
    const { assign, handle, deps } = boot(false);
    const { host, row } = panelHostWithRow();
    deps.onPanelHost?.(host);
    expect(handle.navigate(request(trusted(row)))).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("Back while the target line is still being looked for", () => {
  it("a route change during the search closes the chip and the late frames scroll nothing", () => {
    boot();
    const file = virtualFile({ from: 626 });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      file.env.raf(() => cb(0));
      return 1;
    });
    vi.stubGlobal("innerHeight", 600);
    vi.spyOn(window, "scrollBy").mockImplementation(((o: ScrollToOptions) =>
      file.env.scrollBy(o.top ?? 0)) as typeof window.scrollBy);
    wiring?.pushJump({ line: 2, start: 0 });
    const host = document.body.lastElementChild as Element;
    const button = host.shadowRoot?.querySelector("button") as HTMLButtonElement;
    const click = new MouseEvent("click", { bubbles: true, composed: true });
    Object.defineProperty(click, "isTrusted", { value: true });
    button.dispatchEvent(click);
    expect(file.pendingFrames()).toBe(1);
    wiring?.onRoute("");
    expect(host.isConnected).toBe(false);
    for (let i = 0; i < 6; i++) file.tick();
    expect(file.scrolled).toEqual([]);
  });
});
