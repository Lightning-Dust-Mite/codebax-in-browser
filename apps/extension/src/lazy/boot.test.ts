// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootChunk } from "./boot";

const A = "https://github.com/o/r/blob/main/a.py";
const B = "https://github.com/o/r/blob/main/b.py";

type Listener = (e: { isTrusted?: boolean }) => void;
const setUrl = (u: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(u);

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

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "navigation");
  vi.restoreAllMocks();
});

describe("bootChunk", () => {
  it("sends one shard request for the current route, leaks no global, and ignores forged navigation events", async () => {
    setUrl(`${A}#L2`);
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, status: "unindexed" }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const nav = fakeNavigation();
    const before = new Set(Object.getOwnPropertyNames(globalThis));
    bootChunk();
    const leaked = Object.getOwnPropertyNames(globalThis).filter((k) => !before.has(k));
    expect(leaked).toEqual([]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({ kind: "shard", href: `${A}#L2` });

    setUrl(B);
    nav.fire({ isTrusted: false }); // a page script's synthetic event is not a navigation
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("a soft navigation sends nothing by itself; the new route is requested on the next trusted intent", async () => {
    setUrl(A);
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, status: "unindexed" }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const nav = fakeNavigation();
    const keydown: Listener[] = [];
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation(((type: string, l: unknown, c?: unknown) => {
      if (type === "keydown") keydown.push(l as Listener);
      add(type, l as EventListener, c as boolean);
    }) as typeof document.addEventListener);
    bootChunk();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    setUrl(B);
    nav.fire({ isTrusted: true });
    expect(sendMessage).toHaveBeenCalledTimes(1); // route changed: shard dropped, nothing asked yet
    expect(keydown).toHaveLength(1);
    (keydown[0] as unknown as (e: object) => void)({ type: "keydown", key: "Control", isTrusted: true });
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenLastCalledWith({ kind: "shard", href: B });
  });

  it("with no extension channel the first request is simply unavailable (no throw)", () => {
    setUrl(A);
    expect(() => bootChunk()).not.toThrow();
  });

  it("on a page that is not a blob route it sends nothing", () => {
    setUrl("https://github.com/o/r");
    const sendMessage = vi.fn(() => Promise.resolve(undefined));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    bootChunk();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
