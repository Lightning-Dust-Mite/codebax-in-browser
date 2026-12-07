// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFixture, textNodeWith } from "../../tests/github-fixtures";
import { indexedReply, REPLY_SHA, sampleShard } from "../../tests/shard-fixtures";
import { encodeShard } from "../defShard";
import { BOOTED, bootChunk } from "./boot";
import { STALE_CHIP_ACTION, STALE_CHIP_TEXT } from "./staleChip";

// MOCK/UNIT ONLY (happy-dom): the real extension channel, layout (caretPositionFromPoint) and GitHub's live DOM are NOT exercised.
// The page-visible effects (the one message, the one hard load, the one reload) are recording fakes of the globals the chunk reads.

const A = "https://github.com/o/r/blob/main/a.py";
const B = "https://github.com/o/r/blob/main/b.py";
const OTHER_SHA = "f".repeat(40);

type Listener = (e: { isTrusted?: boolean }) => void;

function fakeNavigation() {
  let listener: Listener | null = null;
  const nav = {
    addEventListener: (_: string, l: Listener) => {
      listener = l;
    },
    removeEventListener: () => {
      listener = null;
    },
  };
  Object.defineProperty(window, "navigation", { value: nav, configurable: true });
  return { fire: (e: { isTrusted?: boolean }) => listener?.(e) };
}

/** The page: location, navigator and chrome are recording fakes; the DOM is the code-view fixture plus embedded data. */
function world(over: { href?: string; hintSha?: string | null; reply?: () => unknown; active?: boolean } = {}) {
  const href = over.href ?? A;
  const url = new URL(href);
  const assign = vi.fn();
  const reload = vi.fn();
  vi.stubGlobal("location", { href, pathname: url.pathname, assign, reload });
  vi.stubGlobal("navigator", { platform: "Linux", userActivation: { isActive: over.active ?? true } });
  const send = vi.fn(() => Promise.resolve((over.reply ?? (() => indexedReply(encodeShard(sampleShard()))))()));
  vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
  const d = loadFixture("blob-python.html");
  const sha = over.hintSha === undefined ? REPLY_SHA : over.hintSha;
  if (sha !== null) {
    const s = document.createElement("script");
    s.setAttribute("type", "application/json");
    s.setAttribute("data-target", "react-app.embeddedData");
    s.textContent = JSON.stringify({
      payload: {
        codeViewLayoutRoute: {
          path: url.pathname.split("/").slice(5).join("/"),
          refInfo: { currentOid: sha, name: "main" },
        },
      },
    });
    document.head.appendChild(s);
  }
  const node = textNodeWith(d.querySelector("#LC2") as Element, "total");
  Object.defineProperty(document, "caretPositionFromPoint", {
    value: () => ({ offsetNode: node, offset: 1 }),
    configurable: true,
  });
  return { assign, reload, send, node, token: node.parentElement as Element };
}

/** A click as the browser makes it (isTrusted true needs an own property in happy-dom), by default Ctrl (the platform is Linux). */
function click(target: Element, init: MouseEventInit = {}, trusted = true): MouseEvent {
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true, ...init });
  if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
  target.dispatchEvent(e);
  return e;
}
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const chips = () =>
  Array.from(document.body.children).filter((c) => c.shadowRoot?.textContent?.includes(STALE_CHIP_TEXT));

/** Every document listener a boot installed, so one test's chunk cannot answer the next test's click. */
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
  Reflect.deleteProperty(window, "navigation");
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("bootChunk: load", () => {
  it("sends exactly one shard message for the route, leaks no global, navigates and reloads nothing, ignores forged navigation events", async () => {
    const w = world();
    const nav = fakeNavigation();
    const before = new Set(Object.getOwnPropertyNames(globalThis));
    bootChunk();
    expect(Object.getOwnPropertyNames(globalThis).filter((k) => !before.has(k))).toEqual([]);
    await settle();
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(w.send).toHaveBeenCalledWith({ kind: "shard", href: A, observed: REPLY_SHA });
    nav.fire({ isTrusted: false }); // a page script's synthetic event is not a navigation
    await settle();
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(w.assign).not.toHaveBeenCalled();
    expect(w.reload).not.toHaveBeenCalled();
  });

  it("a soft navigation and a trusted intent re-arm the trigger; the page hint has not caught up with the new route, so nothing is sent and nothing navigates", async () => {
    const w = world();
    const nav = fakeNavigation();
    bootChunk();
    const keydown = () => installed.filter(([type]) => type === "keydown").map(([, l]) => l as unknown as Listener);
    await settle();
    expect(w.send).toHaveBeenCalledTimes(1);
    (location as { href: string }).href = B;
    nav.fire({ isTrusted: true });
    expect(keydown()).toHaveLength(2); // the core's activation capture, then the re-armed intent trigger
    expect(w.send).toHaveBeenCalledTimes(1); // armed, not yet asked
    (keydown()[1] as unknown as (e: object) => void)({ type: "keydown", key: "Control", isTrusted: true });
    await settle();
    expect(w.send).toHaveBeenCalledTimes(1); // the embedded data still describes the previous route: no hint, so nothing is asked
    expect(w.assign).not.toHaveBeenCalled();
    expect(w.reload).not.toHaveBeenCalled();
  });

  it("with no extension channel the first request is simply unavailable (no throw)", async () => {
    world();
    vi.stubGlobal("chrome", undefined);
    expect(() => bootChunk()).not.toThrow();
    await settle();
  });

  it("on a page that is not a blob route it sends nothing and a Ctrl-click is left alone", async () => {
    const w = world({ href: "https://github.com/o/r" });
    bootChunk();
    const e = click(w.token);
    await settle();
    expect(w.send).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("installs no timer", async () => {
    const spies = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    const w = world();
    bootChunk();
    click(w.token);
    await settle();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe("bootChunk: Go to Definition", () => {
  it("a trusted Ctrl-click on a token does one hard load of the permalink at the verified commit", async () => {
    const w = world();
    bootChunk();
    const e = click(w.token);
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(w.assign).toHaveBeenCalledTimes(1);
    expect(w.assign).toHaveBeenCalledWith(`/o/r/blob/${REPLY_SHA}/b.py#L7`);
    expect(w.send).toHaveBeenCalledTimes(1); // the click was answered from the held shard
    expect(w.reload).not.toHaveBeenCalled();
  });

  it("a second click is answered from memory: one message in all, one load per click", async () => {
    const w = world();
    bootChunk();
    click(w.token);
    await settle();
    click(w.token);
    await settle();
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(w.assign).toHaveBeenCalledTimes(2);
  });

  it("a target in the same file scrolls to the line and never loads a page", async () => {
    const same = { ...sampleShard(), targets: Uint32Array.of(0, 3, 0, 0, 0, 0, 0, 0, 0) };
    const w = world({ reply: () => indexedReply(encodeShard(same)) });
    const scrolled = vi.fn();
    (document.querySelector('.react-file-line[data-line-number="3"]') as Element).scrollIntoView = scrolled;
    bootChunk();
    click(w.token);
    await settle();
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(w.assign).not.toHaveBeenCalled();
  });

  it("a reply for another commit than the page shows never navigates and says so", async () => {
    const w = world({ reply: () => indexedReply(encodeShard(sampleShard()), "a.py", undefined, OTHER_SHA) });
    bootChunk();
    click(w.token);
    await settle();
    expect(w.assign).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("b.py");
  });

  it("a reply for another file than the page shows never navigates", async () => {
    const w = world({ reply: () => indexedReply(encodeShard(sampleShard("b.py")), "b.py") });
    bootChunk();
    click(w.token);
    await settle();
    expect(w.assign).not.toHaveBeenCalled();
  });

  it("a stale refusal from the worker shows the chip and never navigates", async () => {
    const w = world({ reply: () => ({ ok: false, reason: "stale" }) });
    bootChunk();
    click(w.token);
    await settle();
    expect(w.assign).not.toHaveBeenCalled();
    expect(chips()).toHaveLength(1);
  });

  it("a page that shows no commit sends nothing for the click and offers Refresh, never a navigation", async () => {
    const w = world({ hintSha: null });
    bootChunk();
    click(w.token);
    await settle();
    expect(w.assign).not.toHaveBeenCalled();
    expect(w.reload).not.toHaveBeenCalled();
    expect(chips()).toHaveLength(1);
  });

  it("an untrusted (script-made) click is not prevented and does nothing", async () => {
    const w = world();
    bootChunk();
    const e = click(w.token, {}, false);
    await settle();
    expect(e.defaultPrevented).toBe(false);
    expect(w.assign).not.toHaveBeenCalled();
  });

  it("a Ctrl-click outside the code lines (a link, the file tree) is not prevented", async () => {
    const w = world();
    const link = document.createElement("a");
    document.body.appendChild(link);
    bootChunk();
    const e = click(link);
    await settle();
    expect(e.defaultPrevented).toBe(false);
    expect(w.assign).not.toHaveBeenCalled();
    expect(w.token).toBeTruthy();
  });

  it("a Ctrl-click on a link inside the code lines (or on its child) is the page's own and is not prevented", async () => {
    const w = world();
    const link = document.createElement("a");
    const child = document.createElement("span");
    link.appendChild(child);
    w.token.appendChild(link);
    bootChunk();
    const onLink = click(link);
    const onChild = click(child);
    await settle();
    expect(onLink.defaultPrevented).toBe(false);
    expect(onChild.defaultPrevented).toBe(false);
    expect(w.assign).not.toHaveBeenCalled();
  });

  it("a second evaluation of the chunk installs no second listener and sends no second request", async () => {
    const w = world();
    const first = bootChunk();
    const clickListeners = installed.filter(([t]) => t === "click").length;
    const second = bootChunk();
    expect(second).toBe(first);
    expect(installed.filter(([t]) => t === "click")).toHaveLength(clickListeners);
    click(w.token);
    await settle();
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(w.assign).toHaveBeenCalledTimes(1); // one controller answered the click, not two
  });

  it("a plain click is left alone and never navigates", async () => {
    const w = world();
    bootChunk();
    const plain = click(w.token, { ctrlKey: false });
    await settle();
    expect(plain.defaultPrevented).toBe(false);
    expect(w.assign).not.toHaveBeenCalled();
  });
});

describe("bootChunk: the next click after indexing (CIB-99)", () => {
  const J = "00000000-0000-4000-8000-000000000001";
  const trusted = (b: Element) => {
    const e = new MouseEvent("click", { bubbles: true, composed: true });
    Object.defineProperty(e, "isTrusted", { value: true });
    b.dispatchEvent(e);
  };
  const button = (label: string) =>
    Array.from(document.body.children)
      .flatMap((c) => Array.from(c.shadowRoot?.querySelectorAll("button") ?? []))
      .find((b) => b.textContent === label);

  it.each(["complete", "partial"])(
    "a %s job re-asks the worker, so the very next Ctrl-click answers without a reload",
    async (phase) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let stored = false;
        const w = world({
          reply: () => undefined,
        });
        w.send.mockImplementation(((m: { kind: string }) => {
          if (m.kind === "shard")
            return Promise.resolve(
              stored ? indexedReply(encodeShard(sampleShard())) : { ok: true, status: "unindexed" },
            );
          if (m.kind === "index")
            return Promise.resolve({ ok: true, status: "started", jobId: J, sha: REPLY_SHA, path: "a.py" });
          stored = true;
          return Promise.resolve({ ok: true, status: "job", jobId: J, phase, unit: "none" });
        }) as never);
        bootChunk();
        click(w.token);
        await settle();
        trusted(button("Index this version") as Element);
        trusted(button("Start indexing") as Element);
        await settle();
        vi.advanceTimersByTime(500);
        await settle();
        expect(button("Dismiss")).toBeDefined();
        click(w.token);
        await settle();
        expect(w.assign).toHaveBeenCalledTimes(1);
        expect(w.assign).toHaveBeenCalledWith(`/o/r/blob/${REPLY_SHA}/b.py#L7`);
        expect(w.reload).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe("bootChunk: stale chip Refresh", () => {
  async function staleWorld(over: { active?: boolean } = {}) {
    const w = world({ hintSha: null, ...over });
    bootChunk();
    click(w.token);
    await settle();
    const host = chips()[0] as Element;
    const button = host.shadowRoot?.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toBe(STALE_CHIP_ACTION);
    return { w, button };
  }
  const trusted = (b: Element) => {
    const e = new MouseEvent("click", { bubbles: true, composed: true });
    Object.defineProperty(e, "isTrusted", { value: true });
    b.dispatchEvent(e);
  };

  it("reloads once on a trusted click with user activation, and never by itself", async () => {
    const { w, button } = await staleWorld();
    expect(w.reload).not.toHaveBeenCalled();
    trusted(button);
    expect(w.reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload for a script's click or without user activation", async () => {
    const { w, button } = await staleWorld();
    button.click();
    expect(w.reload).not.toHaveBeenCalled();
    const idle = await staleWorld({ active: false });
    trusted(idle.button);
    expect(idle.w.reload).not.toHaveBeenCalled();
  });
});
