import { describe, expect, it } from "vitest";
import { classifyGesture, type GestureEvent } from "./gesture";

const ev = (over: Partial<GestureEvent> = {}): GestureEvent => ({
  isTrusted: true,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  ...over,
});

describe("classifyGesture: definition", () => {
  it("Cmd+click on mac, Ctrl+click elsewhere", () => {
    expect(classifyGesture(ev({ metaKey: true }), true)).toBe("definition");
    expect(classifyGesture(ev({ ctrlKey: true }), false)).toBe("definition");
  });

  it("the other platform's primary modifier does not count", () => {
    expect(classifyGesture(ev({ ctrlKey: true }), true)).toBeNull();
    expect(classifyGesture(ev({ metaKey: true }), false)).toBeNull();
  });

  it("any extra modifier refuses it", () => {
    for (const mac of [true, false]) {
      const primary = mac ? { metaKey: true } : { ctrlKey: true };
      const other = mac ? { ctrlKey: true } : { metaKey: true };
      expect(classifyGesture(ev({ ...primary, ...other }), mac)).toBeNull();
      expect(classifyGesture(ev({ ...primary, shiftKey: true }), mac)).toBeNull();
      expect(classifyGesture(ev({ ...primary, altKey: true }), mac)).toBeNull();
    }
  });
});

describe("classifyGesture: usages (candidate, ux-spec Q-4)", () => {
  it("Alt+click alone", () => {
    expect(classifyGesture(ev({ altKey: true }), true)).toBe("usages");
    expect(classifyGesture(ev({ altKey: true }), false)).toBe("usages");
  });

  it("Alt with Meta, Ctrl or Shift is refused", () => {
    for (const mac of [true, false]) {
      expect(classifyGesture(ev({ altKey: true, metaKey: true }), mac)).toBeNull();
      expect(classifyGesture(ev({ altKey: true, ctrlKey: true }), mac)).toBeNull();
      expect(classifyGesture(ev({ altKey: true, shiftKey: true }), mac)).toBeNull();
    }
  });
});

describe("classifyGesture: never acts on", () => {
  it.each([
    ["an untrusted (synthetic) event", { isTrusted: false }],
    ["an already-handled event", { defaultPrevented: true }],
    ["a middle button", { button: 1 }],
    ["a secondary button", { button: 2 }],
    ["a back button", { button: 3 }],
  ])("%s, for either gesture on either platform", (_name, over) => {
    for (const mac of [true, false]) {
      expect(classifyGesture(ev({ ...over, metaKey: mac, ctrlKey: !mac }), mac)).toBeNull();
      expect(classifyGesture(ev({ ...over, altKey: true }), mac)).toBeNull();
    }
  });

  it("a plain click and a shift click", () => {
    expect(classifyGesture(ev(), true)).toBeNull();
    expect(classifyGesture(ev({ shiftKey: true }), false)).toBeNull();
  });

  it("a malformed event (non-boolean flags) never matches", () => {
    expect(classifyGesture(ev({ isTrusted: 1 as never, metaKey: true }), true)).toBeNull();
    expect(classifyGesture(ev({ metaKey: 1 as never }), true)).toBeNull();
    expect(classifyGesture(ev({ altKey: 1 as never }), true)).toBeNull();
    expect(classifyGesture(ev({ defaultPrevented: undefined as never, metaKey: true }), true)).toBeNull();
  });
});
