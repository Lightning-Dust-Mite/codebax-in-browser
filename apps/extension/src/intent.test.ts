import { describe, expect, it, vi } from "vitest";
import { createIntentTrigger, type IntentEvent, MODIFIER_KEYS } from "./intent";
import type { BlobRoute } from "./route";
import { type NavigationEventLike, watchRoute } from "./routeWatch";

const ROUTE: BlobRoute = { owner: "o", repo: "r", refAndPath: "main/a.py" };
const INSIDE = { inside: true };

function setup(loadChunk: () => Promise<unknown> = () => Promise.resolve()) {
  const listeners = new Map<string, Set<(e: IntentEvent) => void>>();
  const captures: boolean[] = [];
  const target = {
    addEventListener: (t: string, l: (e: IntentEvent) => void, capture: boolean) => {
      captures.push(capture);
      listeners.set(t, (listeners.get(t) ?? new Set()).add(l));
    },
    removeEventListener: (t: string, l: (e: IntentEvent) => void) => void listeners.get(t)?.delete(l),
  };
  const load = vi.fn(loadChunk);
  const trigger = createIntentTrigger({
    target,
    isCodeRegion: (t) => t === INSIDE,
    loadChunk: load,
  });
  const fire = (type: string, e: Omit<IntentEvent, "type"> = {}) => {
    for (const l of [...(listeners.get(type) ?? [])]) l({ type, isTrusted: true, ...e });
  };
  // Delivers the event exactly as given (no isTrusted default): for events that lack the property.
  const fireRaw = (type: string, e: Omit<IntentEvent, "type">) => {
    for (const l of [...(listeners.get(type) ?? [])]) l({ type, ...e });
  };
  const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  return { trigger, load, fire, fireRaw, count, captures };
}

describe("intent trigger", () => {
  it("registers nothing until a supported route is reported, and nothing for an unsupported one", () => {
    const { trigger, count } = setup();
    expect(count()).toBe(0);
    trigger.setRoute(null);
    expect(count()).toBe(0);
    trigger.setRoute(ROUTE);
    expect(count()).toBe(2);
  });
  it("registers once for repeated route reports and uses capture listeners", () => {
    const { trigger, count, captures } = setup();
    trigger.setRoute(ROUTE);
    trigger.setRoute({ ...ROUTE, refAndPath: "main/b.py" });
    expect(count()).toBe(2);
    expect(captures.every(Boolean)).toBe(true);
  });
  it("removes the listeners when navigating to an unsupported route, and re-adds them on return", () => {
    const { trigger, count, load, fire } = setup();
    trigger.setRoute(ROUTE);
    trigger.setRoute(null);
    expect(count()).toBe(0);
    fire("keydown", { key: "Control" });
    expect(load).not.toHaveBeenCalled();
    trigger.setRoute(ROUTE);
    expect(count()).toBe(2);
  });
  it.each([...MODIFIER_KEYS])("modifier key %s loads the chunk", (key) => {
    const { trigger, load, fire } = setup();
    trigger.setRoute(ROUTE);
    fire("keydown", { key });
    expect(load).toHaveBeenCalledTimes(1);
  });
  it.each(["a", "Shift", "Enter", "Tab"])("key %s is not intent", (key) => {
    const { trigger, load, fire } = setup();
    trigger.setRoute(ROUTE);
    fire("keydown", { key });
    expect(load).not.toHaveBeenCalled();
  });
  it("pointer over the code lines loads the chunk; pointer elsewhere does not", () => {
    const { trigger, load, fire } = setup();
    trigger.setRoute(ROUTE);
    fire("pointerover", { target: { inside: false } });
    fire("pointerover", { target: null });
    expect(load).not.toHaveBeenCalled();
    fire("pointerover", { target: INSIDE });
    expect(load).toHaveBeenCalledTimes(1);
  });
  describe("forged (synthetic) events never count as intent (ADR-0009 T-L3)", () => {
    it.each([
      ["keydown Control, isTrusted false", "keydown", { key: "Control", isTrusted: false }],
      ["keydown Meta, isTrusted false", "keydown", { key: "Meta", isTrusted: false }],
      ["keydown Alt, isTrusted absent", "keydown", { key: "Alt" }],
      ["pointerover in the code, isTrusted false", "pointerover", { target: INSIDE, isTrusted: false }],
      ["pointerover in the code, isTrusted absent", "pointerover", { target: INSIDE }],
    ])("%s does not load the chunk", (_n, type, e) => {
      const { trigger, load, fireRaw, count } = setup();
      trigger.setRoute(ROUTE);
      fireRaw(type, e);
      expect(load).not.toHaveBeenCalled();
      expect(count()).toBe(2); // still armed: a forged event neither loads nor disarms
    });
    it("a real event after forged ones still loads the chunk, once", () => {
      const { trigger, load, fire } = setup();
      trigger.setRoute(ROUTE);
      fire("keydown", { key: "Control", isTrusted: false });
      fire("pointerover", { target: INSIDE, isTrusted: false });
      expect(load).not.toHaveBeenCalled();
      fire("keydown", { key: "Control", isTrusted: true });
      fire("keydown", { key: "Control", isTrusted: true });
      expect(load).toHaveBeenCalledTimes(1);
    });
  });
  it("loads at most once per page lifetime, even across navigation away and back", () => {
    const { trigger, load, fire, count } = setup();
    trigger.setRoute(ROUTE);
    fire("keydown", { key: "Meta" });
    fire("pointerover", { target: INSIDE });
    expect(count()).toBe(0); // detached once intent was seen
    trigger.setRoute(null);
    trigger.setRoute(ROUTE);
    expect(count()).toBe(0);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("a failed (rejected or throwing) load is not retried and does not escape", async () => {
    for (const loader of [
      () => Promise.reject(new Error("chunk")),
      () => {
        throw new Error("sync");
      },
    ]) {
      const { trigger, load, fire } = setup(loader);
      trigger.setRoute(ROUTE);
      fire("keydown", { key: "Alt" });
      await Promise.resolve();
      trigger.setRoute(ROUTE);
      fire("keydown", { key: "Alt" });
      expect(load).toHaveBeenCalledTimes(1);
    }
  });
  it("sets no timers", () => {
    vi.useFakeTimers();
    try {
      const { trigger, fire } = setup();
      trigger.setRoute(ROUTE);
      fire("keydown", { key: "Control" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("route watcher wiring (as in entrypoints/content.ts)", () => {
  it("watchRoute drives setRoute: listeners on a blob page, removed on leaving, intent loads once", () => {
    const { trigger, count, load, fire } = setup();
    const navListeners = new Set<(event: NavigationEventLike) => void>();
    const nav = {
      addEventListener: (_t: "currententrychange", l: (event: NavigationEventLike) => void) => void navListeners.add(l),
      removeEventListener: (_t: "currententrychange", l: (event: NavigationEventLike) => void) =>
        void navListeners.delete(l),
    };
    let href = "https://github.com/o/r";
    watchRoute(
      nav,
      () => href,
      (route) => trigger.setRoute(route),
    );
    expect(count()).toBe(0);
    href = "https://github.com/o/r/blob/main/a.py";
    for (const l of navListeners) l({ isTrusted: true });
    expect(count()).toBe(2);
    href = "https://github.com/o/r/issues";
    for (const l of navListeners) l({ isTrusted: true });
    expect(count()).toBe(0);
    href = "https://github.com/o/r/blob/main/a.py";
    for (const l of navListeners) l({ isTrusted: true });
    fire("keydown", { key: "Control" });
    expect(load).toHaveBeenCalledTimes(1);
  });
});
