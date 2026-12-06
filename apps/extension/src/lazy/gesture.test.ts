import { describe, expect, it } from "vitest";
import { classifyGesture, type GestureEvent, isPlainActivation } from "./gesture";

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

describe("classifyGesture: malformed fields in every branch", () => {
  const bad = [1, "true", null, undefined, Number.NaN] as never[];
  it("shiftKey", () => {
    for (const shiftKey of bad) {
      expect(classifyGesture(ev({ metaKey: true, shiftKey }), true)).toBeNull();
      expect(classifyGesture(ev({ altKey: true, shiftKey }), true)).toBeNull();
    }
  });
  it("ctrlKey and metaKey in the definition branch", () => {
    for (const v of bad) {
      expect(classifyGesture(ev({ metaKey: true, ctrlKey: v }), true)).toBeNull();
      expect(classifyGesture(ev({ metaKey: v }), true)).toBeNull();
      expect(classifyGesture(ev({ ctrlKey: true, metaKey: v }), false)).toBeNull();
      expect(classifyGesture(ev({ ctrlKey: v }), false)).toBeNull();
    }
  });
  it("ctrlKey and metaKey in the usages branch", () => {
    for (const v of bad) {
      expect(classifyGesture(ev({ altKey: true, ctrlKey: v }), false)).toBeNull();
      expect(classifyGesture(ev({ altKey: true, metaKey: v }), true)).toBeNull();
    }
  });
  it.each([undefined, -1, Number.NaN, "0", null, 0.5, 1])("button %j", (button) => {
    expect(classifyGesture(ev({ metaKey: true, button: button as never }), true)).toBeNull();
    expect(classifyGesture(ev({ altKey: true, button: button as never }), true)).toBeNull();
  });
  it.each([undefined, null, 1, 0, "mac"])("non-boolean isMac %j", (isMac) => {
    expect(classifyGesture(ev({ metaKey: true }), isMac as never)).toBeNull();
    expect(classifyGesture(ev({ ctrlKey: true }), isMac as never)).toBeNull();
    expect(classifyGesture(ev({ altKey: true }), isMac as never)).toBeNull();
  });
  it("a null, undefined or non-object event returns null instead of throwing", () => {
    for (const e of [null, undefined, 5, "x"] as never[]) expect(classifyGesture(e, true)).toBeNull();
  });
});

describe("isPlainActivation", () => {
  it("accepts only a trusted, unhandled, primary, unmodified activation", () => {
    expect(isPlainActivation(ev())).toBe(true);
    for (const over of [
      { isTrusted: false },
      { isTrusted: 1 as never },
      { defaultPrevented: true },
      { button: 1 },
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { altKey: undefined as never },
    ])
      expect(isPlainActivation(ev(over))).toBe(false);
    expect(isPlainActivation(null as never)).toBe(false);
  });

  it("is never a definition or usages gesture", () => {
    expect(classifyGesture(ev(), true)).toBeNull();
    expect(classifyGesture(ev(), false)).toBeNull();
  });
});
