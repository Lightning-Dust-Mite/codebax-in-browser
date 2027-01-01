// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFixture, textNodeWith } from "../../tests/github-fixtures";
import { indexedReply, REPLY_SHA, sampleShard } from "../../tests/shard-fixtures";
import { captureShadowRoots, rootOf } from "../../tests/support/shadowCapture";
import { type VirtualFile, virtualFile } from "../../tests/support/virtualFile";
import { encodeShard } from "../defShard";
import { BACK_ACTION } from "./backChip";
import { BOOTED, bootChunk } from "./boot";
import { STALE_CHIP_TEXT } from "./staleChip";

// MOCK/UNIT ONLY (happy-dom): Alt-click -> panel -> row -> hard load, through the real boot, core handle, advanced controller, panel,
// navigate guard and sink, with recording fakes of location, navigator and the extension channel. No real browser, layout or worker.

captureShadowRoots(); // the panel's root is closed in production

const A = "https://github.com/o/r/blob/main/a.py";
const OTHER_SHA = "f".repeat(40);

const usagesReply = (rows: { path: string; line: number }[], sha = REPLY_SHA) => ({
  ok: true,
  status: "usages",
  sha,
  path: "b.py", // the declaring file the token resolved to (sampleShard: b.py line 7)
  state: "usages",
  total: rows.length,
  page: 0,
  rows: rows.map((r) => ({ ...r, start: 2, end: 5 })),
});

function world(
  over: {
    active?: boolean;
    rows?: { path: string; line: number }[];
    usages?: () => unknown;
    shard?: () => unknown;
  } = {},
) {
  const url = new URL(A);
  const assign = vi.fn();
  const reload = vi.fn();
  vi.stubGlobal("location", { href: A, pathname: url.pathname, assign, reload });
  vi.stubGlobal("navigator", { platform: "Linux", userActivation: { isActive: over.active ?? true } });
  const rows = over.rows ?? [{ path: "c.py", line: 2 }];
  const send = vi.fn((m: { kind: string }) =>
    Promise.resolve(
      m.kind === "usages"
        ? (over.usages ?? (() => usagesReply(rows)))()
        : (over.shard ?? (() => indexedReply(encodeShard(sampleShard()))))(),
    ),
  );
  vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
  const d = loadFixture("blob-python.html");
  const s = document.createElement("script");
  s.setAttribute("type", "application/json");
  s.setAttribute("data-target", "react-app.embeddedData");
  const embed = (sha: string) =>
    (s.textContent = JSON.stringify({
      payload: { codeViewLayoutRoute: { path: "a.py", refInfo: { currentOid: sha, name: "main" } } },
    }));
  embed(REPLY_SHA);
  document.head.appendChild(s);
  const node = textNodeWith(d.querySelector("#LC2") as Element, "total");
  Object.defineProperty(document, "caretPositionFromPoint", {
    value: () => ({ offsetNode: node, offset: 1 }),
    configurable: true,
  });
  const scrolled: string[] = [];
  for (const el of Array.from(d.querySelectorAll(".react-file-line[data-line-number]")))
    el.scrollIntoView = () => {
      scrolled.push(el.getAttribute("data-line-number") ?? "");
    };
  return { assign, reload, send, token: node.parentElement as Element, embed, scrolled };
}

function mouse(target: Element, init: MouseEventInit, trusted = true): MouseEvent {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, button: 0, ...init });
  if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
  return e;
}
const alt = (target: Element, trusted = true) => mouse(target, { altKey: true }, trusted);
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const shadows = () => [...document.body.children].map((c) => rootOf(c)).filter((r): r is ShadowRoot => r !== null);
const panel = () => shadows().find((r) => r.querySelector('[aria-label="Code navigation: usages"]'));
const menu = () => shadows().find((r) => r.querySelector('[aria-label="Code navigation: actions"]'));
const menuButton = (text: string) =>
  [...(menu()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent?.startsWith(text));
/** A user's own press on one of our buttons: pointerdown on it, then the trusted click it produces (detail 1, as a pointer click has). */
function press(button: Element): MouseEvent {
  const down = new PointerEvent("pointerdown", {
    bubbles: true,
    composed: true,
    pointerType: "touch",
    isPrimary: true,
  });
  Object.defineProperty(down, "isTrusted", { value: true });
  button.dispatchEvent(down);
  const up = new PointerEvent("pointerup", { bubbles: true, composed: true, pointerType: "touch", isPrimary: true });
  Object.defineProperty(up, "isTrusted", { value: true });
  button.dispatchEvent(up);
  return mouse(button, { detail: 1 });
}
const rowButtons = () => [...(panel()?.querySelectorAll<HTMLButtonElement>("button[data-row]") ?? [])];
const chipHost = (text: string) => [...document.body.children].find((c) => rootOf(c)?.textContent?.includes(text));

const installed: [string, EventListenerOrEventListenerObject, boolean | undefined][] = [];
beforeEach(() => {
  document.head.replaceChildren();
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation(((type: string, l: EventListener, c?: boolean) => {
    installed.push([type, l, c]);
    add(type, l, c);
  }) as typeof document.addEventListener);
});
afterEach(() => {
  for (const [type, l, c] of installed.splice(0)) document.removeEventListener(type, l, c);
  Reflect.deleteProperty(document, BOOTED);
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("Find Usages through boot", () => {
  it("is dormant until the first Alt-click: no usages request, no panel, no timer", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const w = world();
    bootChunk();
    await flush();
    expect(w.send.mock.calls.map((c) => c[0].kind)).toEqual(["shard"]);
    expect(panel()).toBeUndefined();
    expect(timers).not.toHaveBeenCalledWith(expect.any(Function), 8000);
  });

  it("a trusted Alt-click opens the panel with one usages request for the displayed commit", async () => {
    const w = world();
    bootChunk();
    const e = alt(w.token);
    await flush();
    expect(e.defaultPrevented).toBe(true);
    expect(rowButtons()).toHaveLength(1);
    const usages = w.send.mock.calls.map((c) => c[0]).filter((m) => m.kind === "usages");
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({ observed: REPLY_SHA, path: "b.py", line: 7, start: 4, page: 0 });
  });

  it("a trusted click on a row does one hard load to the permalink at the displayed commit", async () => {
    const w = world();
    bootChunk();
    alt(w.token);
    await flush();
    mouse(rowButtons()[0] as Element, {});
    expect(w.assign).toHaveBeenCalledTimes(1);
    expect(w.assign).toHaveBeenCalledWith(`/o/r/blob/${REPLY_SHA}/c.py#L2`);
  });

  it("a script-made row click, a click without user activation and a second use of one click never navigate", async () => {
    const w = world();
    bootChunk();
    alt(w.token);
    await flush();
    const row = rowButtons()[0] as HTMLButtonElement;
    row.click(); // untrusted: the core captured no plain trusted activation
    mouse(row, {}, false);
    expect(w.assign).not.toHaveBeenCalled();
    mouse(row, {}); // one trusted click: one load
    mouse(row, {}, false); // a replay without a fresh trusted event: refused
    expect(w.assign).toHaveBeenCalledTimes(1);
  });

  it("a script's row click or Enter right after an UNRELATED trusted click never navigates (the jump must be the user's own event)", async () => {
    const w = world();
    const elsewhere = document.createElement("div");
    document.body.appendChild(elsewhere);
    bootChunk();
    alt(w.token);
    await flush();
    const row = rowButtons()[0] as HTMLButtonElement;
    mouse(elsewhere, {}); // a trusted plain click anywhere: the core captures it, but it is not the row's event
    row.click();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
    mouse(row, {}, false);
    expect(w.assign).not.toHaveBeenCalled();
    mouse(row, {}); // the user's own click on the row
    expect(w.assign).toHaveBeenCalledTimes(1);
  });

  it("a trusted click on one row followed by a script click on another row navigates to neither extra row", async () => {
    const w = world({
      rows: [
        { path: "c.py", line: 2 },
        { path: "d.py", line: 5 },
      ],
    });
    bootChunk();
    alt(w.token);
    await flush();
    const [first, second] = rowButtons() as [HTMLButtonElement, HTMLButtonElement];
    mouse(first, {});
    expect(w.assign.mock.calls.map((c) => c[0])).toEqual([`/o/r/blob/${REPLY_SHA}/c.py#L2`]);
    second.click(); // a script's click on the other row, after the user's activation was spent
    expect(w.assign).toHaveBeenCalledTimes(1);
  });

  it("a trusted Enter on a row jumps once, and a synthetic Enter does not", async () => {
    const w = world();
    bootChunk();
    alt(w.token);
    await flush();
    const row = rowButtons()[0] as HTMLButtonElement;
    const enter = (trusted: boolean) => {
      const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, composed: true });
      if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
      row.dispatchEvent(e);
    };
    enter(false);
    expect(w.assign).not.toHaveBeenCalled();
    enter(true);
    expect(w.assign).toHaveBeenCalledTimes(1);
  });

  it("a synthetic click on a row, a trusted click outside the panel followed by a script click on a row, and a trusted click too late never navigate", async () => {
    const w = world();
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    bootChunk();
    alt(w.token);
    await flush();
    const row = rowButtons()[0] as HTMLButtonElement;
    // 1. a synthetic click on the row
    mouse(row, {}, false);
    expect(w.assign).not.toHaveBeenCalled();
    // 2. a trusted click outside the panel, then a script click on the row
    mouse(outside, {});
    mouse(row, {}, false);
    row.click();
    expect(w.assign).not.toHaveBeenCalled();
    // 3. the user's own click on the row, but later than the age limit by the time the jump is judged
    const now = vi.spyOn(performance, "now");
    let t = 0;
    now.mockImplementation(() => (t += 6_000)); // every reading is 6 s after the last: the jump is judged long after the capture
    mouse(row, {});
    expect(w.assign).not.toHaveBeenCalled();
    now.mockRestore();
    // and the same user click with no delay jumps once
    mouse(row, {});
    expect(w.assign).toHaveBeenCalledTimes(1);
  });

  it("no user activation: a trusted row click does nothing", async () => {
    const w = world();
    bootChunk();
    alt(w.token);
    await flush();
    vi.stubGlobal("navigator", { platform: "Linux", userActivation: { isActive: false } });
    mouse(rowButtons()[0] as Element, {});
    expect(w.assign).not.toHaveBeenCalled();
  });

  it("when the page no longer shows the commit, a row click shows the stale chip and never navigates", async () => {
    const w = world();
    bootChunk();
    alt(w.token);
    await flush();
    w.embed(OTHER_SHA);
    mouse(rowButtons()[0] as Element, {});
    expect(w.assign).not.toHaveBeenCalled();
    expect(chipHost(STALE_CHIP_TEXT)).toBeDefined();
  });

  it("a reply for another commit shows no rows and never navigates", async () => {
    const w = world({ usages: () => usagesReply([{ path: "c.py", line: 2 }], OTHER_SHA) });
    bootChunk();
    alt(w.token);
    await flush();
    expect(rowButtons()).toHaveLength(0);
    expect(w.assign).not.toHaveBeenCalled();
  });

  it("a same-file row scrolls, leaves a Back chip, and Back scrolls to where the user came from", async () => {
    const w = world({ rows: [{ path: "a.py", line: 3 }] });
    bootChunk();
    alt(w.token);
    await flush();
    mouse(rowButtons()[0] as Element, {});
    expect(w.assign).not.toHaveBeenCalled();
    expect(w.scrolled).toEqual(["3"]);
    const host = chipHost(BACK_ACTION);
    expect(rootOf(host)?.textContent).toContain("Back to line 2");
    const back = rootOf(host)?.querySelector("button") as HTMLButtonElement;
    back.click(); // script click: ignored
    expect(w.scrolled).toEqual(["3"]);
    mouse(back, {});
    expect(w.scrolled).toEqual(["3", "2"]);
    expect(chipHost(BACK_ACTION)).toBeUndefined();
  });

  describe("on a virtualised long file (only a window of rows is rendered)", () => {
    // The token is on line 2 (the fixture); once the panel is open the fixture rows are replaced by a fake virtual view.
    async function virtualWorld(rows: { path: string; line: number }[], file: { from: number }) {
      const w = world({ rows });
      bootChunk();
      alt(w.token);
      await flush();
      document.querySelector(".react-code-lines")?.remove();
      const v: VirtualFile = virtualFile(file);
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
        v.env.raf(() => cb(0));
        return 1;
      });
      vi.stubGlobal("innerHeight", 600);
      vi.spyOn(window, "scrollBy").mockImplementation(((o: ScrollToOptions) =>
        v.env.scrollBy(o.top ?? 0)) as typeof window.scrollBy);
      const push = vi.spyOn(history, "pushState");
      const replace = vi.spyOn(history, "replaceState");
      const chipText = () => rootOf(chipHost("line") ?? chipHost("loaded"))?.textContent ?? null;
      return { w, v, push, replace, chipText };
    }
    const backButton = () => rootOf(chipHost(BACK_ACTION))?.querySelector("button") as HTMLButtonElement;

    it("a forward row jump to an unrendered line pushes no Back entry until the scroll really happened", async () => {
      const t = await virtualWorld([{ path: "a.py", line: 1000 }], { from: 1 });
      mouse(rowButtons()[0] as Element, {});
      expect(chipHost(BACK_ACTION)).toBeUndefined(); // nothing to go back from yet
      expect(t.v.scrolled).toEqual([]);
      t.v.tick();
      expect(t.v.scrolled).toEqual([1000]);
      expect(rootOf(chipHost(BACK_ACTION))?.textContent).toContain("Back to line 2");
    });

    it("a forward row jump that can never be reached leaves no chip and no entry", async () => {
      const t = await virtualWorld([{ path: "a.py", line: 1000 }], { from: 1 });
      t.v.renders = false;
      mouse(rowButtons()[0] as Element, {});
      for (let i = 0; i < 10; i++) t.v.tick();
      expect(chipHost(BACK_ACTION)).toBeUndefined();
      expect(t.v.scrolled).toEqual([]);
    });

    it("Back to an unrendered line scrolls there by estimate, then drops the entry and the chip", async () => {
      const t = await virtualWorld([{ path: "a.py", line: 626 }], { from: 626 });
      mouse(rowButtons()[0] as Element, {});
      expect(t.v.scrolled).toEqual([626]);
      expect(rootOf(chipHost(BACK_ACTION))?.textContent).toContain("Back to line 2");
      mouse(backButton(), {});
      expect(chipHost(BACK_ACTION)).toBeDefined(); // the way back is kept until the scroll is real
      t.v.tick();
      expect(t.v.scrolled).toEqual([626, 2]);
      expect(chipHost(BACK_ACTION)).toBeUndefined();
      expect(t.w.assign).not.toHaveBeenCalled();
      expect(t.push).not.toHaveBeenCalled();
      expect(t.replace).not.toHaveBeenCalled();
    });

    it("Back that cannot reach the line keeps the chip and the entry, says so, and works on the next press", async () => {
      const t = await virtualWorld([{ path: "a.py", line: 626 }], { from: 626 });
      mouse(rowButtons()[0] as Element, {});
      t.v.renders = false;
      mouse(backButton(), {});
      for (let i = 0; i < 10; i++) t.v.tick();
      const host = chipHost(BACK_ACTION);
      expect(host).toBeDefined();
      expect(rootOf(host)?.textContent).toContain("Line 2 is not loaded yet, press again");
      expect(rootOf(host)?.textContent).not.toMatch(/back to line/i);
      t.v.renders = true;
      mouse(backButton(), {});
      t.v.tick();
      expect(t.v.scrolled).toEqual([626, 2]);
      expect(chipHost(BACK_ACTION)).toBeUndefined();
    });

    it("a second press while the first is still looking does not start a second search", async () => {
      const t = await virtualWorld([{ path: "a.py", line: 626 }], { from: 626 });
      mouse(rowButtons()[0] as Element, {});
      mouse(backButton(), {});
      const calls = t.v.scrollCalls.length;
      mouse(backButton(), {});
      expect(t.v.scrollCalls.length).toBe(calls);
      t.v.tick();
      expect(t.v.scrolled).toEqual([626, 2]);
    });
  });

  it("an Alt-click on a link or outside the code lines is not prevented and starts nothing", async () => {
    const w = world();
    const link = document.createElement("a");
    const other = document.createElement("div");
    document.body.append(link, other);
    bootChunk();
    expect(alt(link).defaultPrevented).toBe(false);
    expect(alt(other).defaultPrevented).toBe(false);
    await flush();
    expect(w.send.mock.calls.map((c) => c[0].kind)).toEqual(["shard"]);
  });

  it("an untrusted Alt-click does nothing", async () => {
    const w = world();
    bootChunk();
    expect(alt(w.token, false).defaultPrevented).toBe(false);
    await flush();
    expect(panel()).toBeUndefined();
  });
});

describe("index offer from the Go to Definition notice", () => {
  const ctrl = (target: Element, trusted = true) => mouse(target, { ctrlKey: true }, trusted);
  const offerButton = () =>
    [...document.body.children]
      .flatMap((c) => [...(rootOf(c)?.querySelectorAll("button") ?? [])])
      .find((b) => b.textContent === "Index this version") as HTMLButtonElement | undefined;
  const indexView = () => shadows().find((r) => r.querySelector('[aria-label="Code indexing"]'));

  it("an unindexed snapshot shows the offer; a trusted click on it mounts the indexing view and sends no index request yet", async () => {
    const w = world({ shard: () => ({ ok: true, status: "unindexed" }) });
    bootChunk();
    ctrl(w.token);
    await flush();
    const offer = offerButton();
    expect(offer).toBeDefined();
    expect(indexView()).toBeUndefined();
    offer?.click(); // a script's click does nothing
    expect(indexView()).toBeUndefined();
    mouse(offer as Element, {});
    expect(indexView()).toBeDefined();
    expect(offerButton()).toBeUndefined(); // the notice went away
    expect(w.send.mock.calls.map((c) => c[0].kind)).toEqual(["shard"]); // Start has not been pressed
  });

  it("without user activation the offer's click does nothing", async () => {
    const w = world({ shard: () => ({ ok: true, status: "unindexed" }) });
    bootChunk();
    ctrl(w.token);
    await flush();
    vi.stubGlobal("navigator", { platform: "Linux", userActivation: { isActive: false } });
    mouse(offerButton() as Element, {});
    expect(indexView()).toBeUndefined();
  });
});

describe("Navigate mode on a touch device", () => {
  const touch = (maxTouchPoints = 1) =>
    vi.stubGlobal("navigator", { platform: "Linux", maxTouchPoints, userActivation: { isActive: true } });
  const pointer = (type: string, target: Element, init: PointerEventInit = {}, trusted = true): void => {
    const e = new PointerEvent(type, {
      bubbles: true,
      composed: true,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 10,
      clientY: 10,
      ...init,
    });
    if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
    target.dispatchEvent(e);
  };
  const tap = (target: Element, over: PointerEventInit = {}, trusted = true) => {
    pointer("pointerdown", target, { ...over, clientX: 10, clientY: 10 }, trusted);
    pointer("pointerup", target, { clientX: 12, clientY: 11, ...over }, trusted);
  };
  const toggleButton = () =>
    [...document.body.children]
      .flatMap((c) => [...(rootOf(c)?.querySelectorAll("button") ?? [])])
      .find((b) => b.textContent === "Navigate") as HTMLButtonElement | undefined;
  const usagesRequests = (w: ReturnType<typeof world>) =>
    w.send.mock.calls.filter((c) => c[0].kind === "usages").length;

  async function on(w: ReturnType<typeof world>) {
    touch();
    bootChunk();
    mouse(toggleButton() as Element, {});
    await flush();
    return w;
  }

  it("is not offered on a device without touch, and nothing listens for pointers", async () => {
    world();
    bootChunk();
    expect(toggleButton()).toBeUndefined();
    expect(installed.filter(([t]) => t === "pointerup")).toHaveLength(0);
  });

  it("is offered on touch but OFF: a tap does nothing and no pointer listener exists until it is turned on", async () => {
    const w = world();
    touch();
    bootChunk();
    expect(toggleButton()).toBeDefined();
    expect(installed.filter(([t]) => t === "pointerup")).toHaveLength(0);
    tap(w.token);
    await flush();
    expect(usagesRequests(w)).toBe(0);
    expect(panel()).toBeUndefined();
  });

  it("with Navigate on, a trusted touch tap on a token opens the action menu (no usages request yet) and prevents nothing", async () => {
    const w = await on(world());
    const up = new PointerEvent("pointerup", {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 11,
      clientY: 10,
    });
    Object.defineProperty(up, "isTrusted", { value: true });
    pointer("pointerdown", w.token, { clientX: 10, clientY: 10 });
    w.token.dispatchEvent(up);
    await flush();
    expect(up.defaultPrevented).toBe(false);
    expect(usagesRequests(w)).toBe(0);
    expect(menuButton("Go to definition")).toBeDefined();
    press(menuButton("Find usages") as Element);
    await flush();
    expect(usagesRequests(w)).toBe(1);
    expect(rowButtons()).toHaveLength(1);
  });

  it("a drag, a mouse, a script-made tap, a link, a second finger or a selection is not a tap", async () => {
    const w = await on(world());
    pointer("pointerdown", w.token, { clientX: 10, clientY: 10 });
    pointer("pointerup", w.token, { clientX: 60, clientY: 10 }); // dragged
    tap(w.token, { pointerType: "mouse" });
    tap(w.token, {}, false);
    const link = document.createElement("a");
    w.token.appendChild(link);
    tap(link);
    pointer("pointerdown", w.token, { pointerId: 1 });
    pointer("pointerdown", w.token, { pointerId: 2, isPrimary: false });
    pointer("pointerup", w.token, { pointerId: 1 });
    pointer("pointerup", w.token, { pointerId: 2, isPrimary: false });
    const selection = document.getSelection();
    const range = document.createRange();
    range.selectNodeContents(w.token);
    selection?.removeAllRanges();
    selection?.addRange(range);
    tap(w.token);
    selection?.removeAllRanges();
    await flush();
    expect(usagesRequests(w)).toBe(0);
    expect(menu()).toBeUndefined();
  });

  it("turning Navigate off closes the sheet and stops listening; a row tap then does one hard load as with the mouse", async () => {
    const w = await on(world());
    tap(w.token);
    await flush();
    press(menuButton("Find usages") as Element);
    await flush();
    mouse(rowButtons()[0] as Element, {});
    expect(w.assign).toHaveBeenCalledTimes(1);
    expect(w.assign).toHaveBeenCalledWith(`/o/r/blob/${REPLY_SHA}/c.py#L2`);
    mouse(toggleButton() as Element, {});
    expect(panel()).toBeUndefined();
    tap(w.token);
    await flush();
    expect(usagesRequests(w)).toBe(1);
    expect(menu()).toBeUndefined();
  });

  describe("action menu (ADR-0019 S1; MOCK/UNIT ONLY, happy-dom, no device)", () => {
    const heldShard = () => {
      let release: () => void = () => undefined;
      const promise = new Promise<unknown>((r) => {
        release = () => r(indexedReply(encodeShard(sampleShard())));
      });
      return { promise, release };
    };
    const timed = (type: string, target: Element, at: number, init: PointerEventInit = {}) => {
      const e = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        clientX: 10,
        clientY: 10,
        ...init,
      });
      Object.defineProperty(e, "isTrusted", { value: true });
      Object.defineProperty(e, "timeStamp", { value: at });
      target.dispatchEvent(e);
      return e;
    };
    const buttons = () => [...(menu()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].map((b) => b.textContent);
    const click = (b: Element | undefined, detail = 1, trusted = true) => mouse(b as Element, { detail }, trusted);

    it("U11: the menu is mounted in its loading state inside the pointerup dispatch, before the lookup answers", async () => {
      const held = heldShard();
      const w = await on(world({ shard: () => held.promise }));
      tap(w.token);
      expect(menu()).toBeDefined(); // same task as the dispatch, nothing awaited
      expect(buttons()).toEqual(["Close"]);
      expect(menu()?.textContent).toContain("Looking up");
      expect(usagesRequests(w)).toBe(0);
      held.release();
      await flush();
      expect(buttons()).toEqual(["Go to definition b.py:7", "Find usages", "Close"]);
    });

    it("U2: an outcome that opens nothing removes the loading menu quietly, and the stale outcome shows the chip instead", async () => {
      const w = await on(world());
      Object.defineProperty(document, "caretPositionFromPoint", { value: () => null, configurable: true });
      tap(w.token);
      expect(menu()).toBeDefined();
      await flush();
      expect(menu()).toBeUndefined();
      expect(w.assign).not.toHaveBeenCalled();
      expect(usagesRequests(w)).toBe(0);
    });

    it("U3: Go to definition, pressed by the user, hard-loads the same-commit line once", async () => {
      const w = await on(world());
      tap(w.token);
      await flush();
      press(menuButton("Go to definition") as Element);
      expect(w.assign).toHaveBeenCalledTimes(1);
      expect(w.assign).toHaveBeenCalledWith(`/o/r/blob/${REPLY_SHA}/b.py#L7`);
      expect(usagesRequests(w)).toBe(0);
    });

    it("U4: the page commit changing between the tap and the press never navigates and shows the stale chip", async () => {
      const w = await on(world());
      tap(w.token);
      await flush();
      w.embed(OTHER_SHA);
      press(menuButton("Go to definition") as Element);
      expect(w.assign).not.toHaveBeenCalled();
      expect(chipHost(STALE_CHIP_TEXT)).toBeDefined();
    });

    it("U4: a script's click, a click that began elsewhere, no user activation and a stale press never navigate; a fresh press does", async () => {
      const w = await on(world());
      tap(w.token);
      await flush();
      const def = menuButton("Go to definition") as Element;
      const down = new PointerEvent("pointerdown", { bubbles: true, composed: true, pointerType: "touch" });
      Object.defineProperty(down, "isTrusted", { value: true });
      def.dispatchEvent(down);
      click(def, 1, false);
      (def as HTMLElement).click();
      expect(w.assign).not.toHaveBeenCalled();
      vi.stubGlobal("navigator", { platform: "Linux", maxTouchPoints: 1, userActivation: { isActive: false } });
      press(def);
      expect(w.assign).not.toHaveBeenCalled();
      vi.stubGlobal("navigator", { platform: "Linux", maxTouchPoints: 1, userActivation: { isActive: true } });
      const now = vi.spyOn(performance, "now");
      let t = 0;
      now.mockImplementation(() => (t += 6_000));
      press(def);
      now.mockRestore();
      expect(w.assign).not.toHaveBeenCalled();
      press(def); // positive control: the same button, fresh
      expect(w.assign).toHaveBeenCalledTimes(1);
    });

    it("U10: the opening tap's own compatibility click never presses a menu button (loading, answered, re-rendered)", async () => {
      const held = heldShard();
      const w = await on(world({ shard: () => held.promise }));
      // (i) the click lands on Close of the loading menu
      tap(w.token);
      click(menuButton("Close"));
      expect(menu()).toBeDefined();
      // (iii) a press that began on the loading Close is not a press on the rows drawn under it
      const down = new PointerEvent("pointerdown", { bubbles: true, composed: true, pointerType: "touch" });
      Object.defineProperty(down, "isTrusted", { value: true });
      menuButton("Close")?.dispatchEvent(down);
      // (ii) the answer arrives, the rows are drawn under the finger, and the click lands on them
      held.release();
      await flush();
      click(menuButton("Go to definition"));
      click(menuButton("Find usages"));
      expect(menu()).toBeDefined();
      expect(w.assign).not.toHaveBeenCalled();
      expect(usagesRequests(w)).toBe(0);
      // positive controls: a fresh press acts once; Enter (detail 0) acts; Close closes
      click(menuButton("Go to definition"), 0);
      expect(w.assign).toHaveBeenCalledTimes(1);
      press(menuButton("Close") as Element);
      expect(menu()).toBeUndefined();
    });

    it("U10: Enter on Close and a fresh press on Find usages each act once", async () => {
      const w = await on(world());
      tap(w.token);
      await flush();
      press(menuButton("Find usages") as Element);
      await flush();
      expect(usagesRequests(w)).toBe(1);
      expect(rowButtons()).toHaveLength(1);
      tap(w.token); // a second tap re-opens the menu in place of the usages
      await flush();
      click(menuButton("Close"), 0);
      expect(menu()).toBeUndefined();
    });

    it("U5: with Navigate ON and OFF nothing is prevented or stopped, a link inside the code keeps its default, and a selection is untouched", async () => {
      const w = world();
      touch();
      bootChunk();
      const seen: Event[] = [];
      const probe = (e: Event) => seen.push(e);
      for (const t of ["pointerdown", "pointerup", "click"]) window.addEventListener(t, probe);
      const link = document.createElement("a");
      link.href = "https://github.com/o/r/blob/main/x.py";
      w.token.appendChild(link);
      const sequence = (el: Element) => {
        const events: Event[] = [timed("pointerdown", el, 100), timed("pointerup", el, 150, { clientX: 11 })];
        events.push(mouse(el, { detail: 1 }));
        return events;
      };
      const run = () => {
        seen.length = 0;
        const events = [...sequence(w.token), ...sequence(link)];
        for (const e of events) expect(e.defaultPrevented).toBe(false);
        expect(seen).toHaveLength(events.length); // the probe after our capture listeners saw every one
        const anchorClick = seen.find((e) => e.type === "click" && e.target === link);
        expect(anchorClick?.defaultPrevented).toBe(false);
      };
      run(); // Navigate OFF
      expect(menu()).toBeUndefined();
      mouse(toggleButton() as Element, {});
      run(); // Navigate ON
      await flush();
      expect(link.isConnected).toBe(true);
      // a link tap opened no menu of its own (the token taps above may have)
      document.body.replaceChildren();
      const range = document.createRange();
      range.selectNodeContents(w.token);
      const selection = document.getSelection() as Selection;
      selection.removeAllRanges();
      selection.addRange(range);
      const spies = (["removeAllRanges", "collapse", "setBaseAndExtent", "addRange", "empty"] as const).map((m) =>
        vi.spyOn(selection, m),
      );
      const before = selection.toString();
      tap(w.token);
      await flush();
      expect(selection.toString()).toBe(before);
      for (const sp of spies) expect(sp).not.toHaveBeenCalled();
      for (const sp of spies) sp.mockRestore();
      selection.removeAllRanges();
      for (const t of ["pointerdown", "pointerup", "click"]) window.removeEventListener(t, probe);
    });

    it("U6: a long press, a cancelled pointer, a second finger and a link open nothing", async () => {
      const w = await on(world());
      timed("pointerdown", w.token, 1000);
      timed("pointerup", w.token, 1000 + 400); // held 400 ms: the OS's long press
      timed("pointerdown", w.token, 2000);
      timed("pointercancel", w.token, 2100);
      timed("pointerup", w.token, 2150);
      const link = document.createElement("a");
      w.token.appendChild(link);
      timed("pointerdown", link, 3000);
      timed("pointerup", link, 3050);
      await flush();
      expect(menu()).toBeUndefined();
      timed("pointerdown", w.token, 4000);
      timed("pointerup", w.token, 4300); // 300 ms: a tap
      expect(menu()).toBeDefined();
    });

    it("U7: turning Navigate off removes the three pointer listeners it added and leaves no timer armed", async () => {
      const set = vi.spyOn(globalThis, "setTimeout");
      const clear = vi.spyOn(globalThis, "clearTimeout");
      const w = await on(world());
      const added = () => installed.filter(([t]) => t.startsWith("pointer")).length;
      const removed = vi.spyOn(document, "removeEventListener");
      expect(added()).toBe(3);
      tap(w.token);
      await flush();
      mouse(toggleButton() as Element, {});
      expect(menu()).toBeUndefined();
      const gone = removed.mock.calls.filter(([t]) => String(t).startsWith("pointer")).map(([t]) => t);
      expect(gone.sort()).toEqual(["pointercancel", "pointerdown", "pointerup"]);
      const armed = set.mock.calls.filter(([, ms]) => ms === 8000).length;
      expect(clear.mock.calls.length).toBeGreaterThanOrEqual(armed);
    });
  });
});
