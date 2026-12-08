// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { MAX_BUDGET_BYTES, MIN_BUDGET_BYTES } from "../store/budgetSetting";
import { DEFAULT_BUDGET_BYTES } from "../store/policy";
import { FAILURE_MESSAGES, type LimitControl, type OptionsStore, renderOptions } from "./view";

// The limit setting on the options page (CIB-42): shows the saved limit as the usage denominator, refuses invalid input without
// touching storage, saves + enforces a valid one, and shows a typed failure instead of a raw error.

const MIB = 1024 * 1024;
const store: OptionsStore = {
  list: async () => [],
  deleteRepository: async () => 0,
  deleteAll: async () => undefined,
  close: () => undefined,
};

function limitStub(initial = DEFAULT_BUDGET_BYTES, over: Partial<LimitControl> = {}) {
  let saved = initial;
  const log: string[] = [];
  const limit: LimitControl = {
    get: async () => saved,
    set: async (b) => {
      log.push(`set ${b}`);
      saved = b;
      return true;
    },
    reset: async () => {
      log.push("reset");
      saved = DEFAULT_BUDGET_BYTES;
    },
    enforce: async (b) => {
      log.push(`enforce ${b}`);
    },
    ...over,
  };
  return { limit, log };
}

function mount(): HTMLElement {
  document.body.replaceChildren();
  const root = document.createElement("main");
  document.body.append(root);
  return root;
}
const input = (root: HTMLElement): HTMLInputElement => {
  const i = root.querySelector("input");
  if (i === null) throw new Error("no limit input");
  return i;
};
const press = (root: HTMLElement, label: string): void => {
  const b = [...root.querySelectorAll("button")].find((x) => x.textContent === label);
  if (b === undefined) throw new Error(`no button ${label}`);
  b.click();
};
const alertText = (root: HTMLElement): string | null => root.querySelector("[role=alert]")?.textContent ?? null;

describe("cache limit setting", () => {
  it("shows no limit field without a limit control", async () => {
    const root = mount();
    await renderOptions(root, { openStore: async () => store, budgetBytes: DEFAULT_BUDGET_BYTES }).idle();
    expect(root.querySelector("input")).toBeNull();
  });

  it("shows the saved limit in the field and as the usage denominator", async () => {
    const { limit } = limitStub(64 * MIB);
    const root = mount();
    await renderOptions(root, { openStore: async () => store, budgetBytes: DEFAULT_BUDGET_BYTES, limit }).idle();
    expect(input(root).value).toBe("64");
    expect(root.textContent).toContain("of 64.0 MiB");
  });

  it("saves a valid limit, enforces it, and shows it", async () => {
    const { limit, log } = limitStub();
    const root = mount();
    const c = renderOptions(root, { openStore: async () => store, budgetBytes: DEFAULT_BUDGET_BYTES, limit });
    await c.idle();
    input(root).value = "32";
    press(root, "Save limit");
    await c.idle();
    expect(log).toEqual([`set ${32 * MIB}`, `enforce ${32 * MIB}`]);
    expect(root.textContent).toContain("of 32.0 MiB");
    expect(alertText(root)).toBeNull();
  });

  it("refuses an invalid limit with the typed message and touches nothing", async () => {
    const { limit, log } = limitStub();
    const root = mount();
    const c = renderOptions(root, { openStore: async () => store, budgetBytes: DEFAULT_BUDGET_BYTES, limit });
    await c.idle();
    for (const bad of ["abc", "1", String(MAX_BUDGET_BYTES / MIB + 1)]) {
      input(root).value = bad;
      press(root, "Save limit");
      await c.idle();
      expect(alertText(root)).toBe(FAILURE_MESSAGES["limit-invalid"]);
    }
    expect(log).toEqual([]);
    expect(MIN_BUDGET_BYTES).toBe(16 * MIB);
  });

  it("reset returns to the default and enforces it", async () => {
    const { limit, log } = limitStub(32 * MIB);
    const root = mount();
    const c = renderOptions(root, { openStore: async () => store, budgetBytes: DEFAULT_BUDGET_BYTES, limit });
    await c.idle();
    press(root, "Reset limit");
    await c.idle();
    expect(log).toEqual(["reset", `enforce ${DEFAULT_BUDGET_BYTES}`]);
    expect(input(root).value).toBe(String(DEFAULT_BUDGET_BYTES / MIB));
  });

  it("shows a fixed message, never the raw error, when saving fails", async () => {
    const SECRET = "boom-secret-path";
    const { limit } = limitStub(DEFAULT_BUDGET_BYTES, {
      set: async () => {
        throw new Error(SECRET);
      },
    });
    const root = mount();
    const c = renderOptions(root, { openStore: async () => store, budgetBytes: DEFAULT_BUDGET_BYTES, limit });
    await c.idle();
    input(root).value = "32";
    press(root, "Save limit");
    await c.idle();
    expect(alertText(root)).toBe(FAILURE_MESSAGES["limit-failed"]);
    expect(root.textContent).not.toContain(SECRET);
    expect(root.textContent).toContain(`of ${DEFAULT_BUDGET_BYTES / MIB}.0 MiB`);
  });

  it("falls back to the given budget and reports a typed failure when the saved limit cannot be read", async () => {
    const { limit } = limitStub(DEFAULT_BUDGET_BYTES, {
      get: async () => {
        throw new Error("x");
      },
    });
    const root = mount();
    await renderOptions(root, { openStore: async () => store, budgetBytes: 64 * MIB, limit }).idle();
    expect(root.textContent).toContain("of 64.0 MiB");
    expect(alertText(root)).toBe(FAILURE_MESSAGES["limit-failed"]);
  });
});
