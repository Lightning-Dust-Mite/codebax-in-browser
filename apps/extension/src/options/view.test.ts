// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SnapshotKey } from "../snapshot";
import type { StoreEntry } from "../store/shardStore";
import {
  clip,
  FAILURE_MESSAGES,
  formatBytes,
  groupByRepository,
  type OptionsController,
  type OptionsStore,
  renderOptions,
  shortSha,
} from "./view";

const MIB = 1024 * 1024;
const BUDGET = 256 * MIB;
const sha = (n: number): string => n.toString(16).padEnd(40, "0");

function entry(n: number, over: Partial<StoreEntry> = {}, keyOver: Partial<SnapshotKey> = {}): StoreEntry {
  const key: SnapshotKey = {
    host: "github.com",
    repoId: 100,
    sha: sha(n),
    configFingerprint: "cfg",
    analyzer: { id: "ts", version: "1.2.3" },
    schemaVersion: 1,
    ...keyOver,
  };
  return {
    id: `id-${n}`,
    key,
    repoId: key.repoId,
    bytes: MIB,
    shardCount: 3,
    createdAt: 1,
    lastUsed: n,
    completeness: "complete",
    ...over,
  };
}

type Calls = {
  open: number;
  close: number;
  list: number;
  listArgs: unknown[];
  deleteAll: number;
  deleteRepository: number[];
};

function stub(initial: StoreEntry[]) {
  let entries = [...initial];
  const calls: Calls = { open: 0, close: 0, list: 0, listArgs: [], deleteAll: 0, deleteRepository: [] };
  const store: OptionsStore = {
    list: async (opts) => {
      calls.list++;
      calls.listArgs.push(opts);
      return [...entries];
    },
    deleteRepository: async (id) => {
      calls.deleteRepository.push(id);
      const before = entries.length;
      entries = entries.filter((e) => e.repoId !== id);
      return before - entries.length;
    },
    deleteAll: async () => {
      calls.deleteAll++;
      entries = [];
    },
    close: () => {
      calls.close++;
    },
  };
  const deps = {
    openStore: async () => {
      calls.open++;
      return store;
    },
    budgetBytes: BUDGET,
  };
  return { calls, store, deps };
}

function mount(): HTMLElement {
  document.body.replaceChildren();
  const root = document.createElement("main");
  document.body.append(root);
  return root;
}

const buttons = (root: HTMLElement): HTMLButtonElement[] => [...root.querySelectorAll("button")];
function button(root: HTMLElement, label: string): HTMLButtonElement {
  const b = buttons(root).find((x) => x.textContent === label);
  if (b === undefined) throw new Error(`no button "${label}"; have ${buttons(root).map((x) => x.textContent)}`);
  return b;
}
async function click(root: HTMLElement, c: OptionsController, label: string): Promise<void> {
  button(root, label).click();
  await c.idle();
}
const items = (root: HTMLElement): string[] => [...root.querySelectorAll("li")].map((li) => li.textContent ?? "");
const alertText = (root: HTMLElement): string | null => root.querySelector("[role=alert]")?.textContent ?? null;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [-5, "0 B"],
    [Number.NaN, "0 B"],
    [Number.POSITIVE_INFINITY, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KiB"],
    [1536, "1.5 KiB"],
    [12 * MIB, "12.0 MiB"],
    [256 * MIB, "256.0 MiB"],
    [3 * 1024 * MIB, "3.0 GiB"],
  ])("%s -> %s", (n, text) => {
    expect(formatBytes(n)).toBe(text);
  });
});

describe("shortSha, clip, groupByRepository", () => {
  it("shortens to 7 characters and bounds long strings with an ellipsis", () => {
    expect(shortSha(sha(255))).toBe("ff00000");
    expect(clip("abc", 5)).toBe("abc");
    expect(clip("abcdef", 5)).toBe("abcde…");
  });
  it("groups by repository id keeping the store order", () => {
    const g = groupByRepository([entry(3, { repoId: 2 }), entry(2), entry(1, { repoId: 2 })]);
    expect(g.map((x) => [x.repoId, x.entries.map((e) => e.lastUsed)])).toEqual([
      [2, [3, 1]],
      [100, [2]],
    ]);
  });
});

describe("renderOptions: listing", () => {
  it("shows each snapshot (short sha, analyzer, shards, size) and the total against the budget", async () => {
    const s = stub([entry(2, { bytes: 3 * MIB, shardCount: 1 }), entry(1, { repoId: 7 })]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    expect(root.textContent).toContain("2 snapshots in 2 repositories: 4.0 MiB of 256.0 MiB (1.6%)");
    expect(items(root)).toEqual(["2000000 · ts 1.2.3 · 1 shard · 3.0 MiB", "1000000 · ts 1.2.3 · 3 shards · 1.0 MiB"]);
    expect([...root.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Repository 100", "Repository 7"]);
    expect(root.querySelector("progress")?.value).toBeCloseTo(1.56, 1);
  });

  it("asks the store for partial entries too and marks them with a `· partial` suffix (ADR-0007 A3)", async () => {
    const s = stub([entry(2, { completeness: "partial" }), entry(1)]);
    const root = mount();
    await renderOptions(root, s.deps).idle();
    expect(s.calls.listArgs).toEqual([{ includePartial: true }]);
    expect(items(root)).toEqual([
      "2000000 · ts 1.2.3 · 3 shards · 1.0 MiB · partial",
      "1000000 · ts 1.2.3 · 3 shards · 1.0 MiB",
    ]);
    expect(root.textContent).toContain("2 snapshots in 1 repository: 2.0 MiB");
  });

  it("says so when nothing is stored, and disables Clear all", async () => {
    const root = mount();
    const c = renderOptions(root, stub([]).deps);
    await c.idle();
    expect(root.textContent).toContain("No indexes are stored.");
    expect(root.textContent).toContain("0 snapshots in 0 repositories");
    expect(button(root, "Clear all").disabled).toBe(true);
  });

  it("closes the store after the load", async () => {
    const s = stub([entry(1)]);
    const c = renderOptions(mount(), s.deps);
    await c.idle();
    expect([s.calls.open, s.calls.close]).toEqual([1, 1]);
  });

  it("renders hostile stored strings as text, never as elements (negative control)", async () => {
    const hostile = entry(
      1,
      {},
      {
        sha: "<img src=x onerror=alert(1)>",
        analyzer: { id: "<script>alert(1)</script>", version: '"><svg onload=alert(1)>' },
      },
    );
    const root = mount();
    const c = renderOptions(root, stub([hostile]).deps);
    await c.idle();
    expect(root.querySelector("img, script, svg, iframe, a")).toBeNull();
    expect(root.querySelectorAll("li")).toHaveLength(1);
    const text = items(root)[0] ?? "";
    expect(text).toContain("<img sr"); // the sha is clipped to 7 characters, still text
    expect(text).toContain("<script>alert(1)</script>");
    expect(text).toContain('"><svg onload=alert(1)>');
    expect(root.innerHTML).not.toContain("<script>");
  });

  it("bounds a huge hostile analyzer string", async () => {
    const huge = entry(1, {}, { analyzer: { id: "x".repeat(100_000), version: "1" } });
    const root = mount();
    const c = renderOptions(root, stub([huge]).deps);
    await c.idle();
    expect((root.textContent ?? "").length).toBeLessThan(2000);
  });
});

describe("renderOptions: clearing", () => {
  it("clears one repository only, then shows what is left", async () => {
    const s = stub([entry(2), entry(1, { repoId: 7 })]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    await click(root, c, "Clear this repository"); // the first group is repository 100
    expect(s.calls.deleteRepository).toEqual([100]);
    expect(s.calls.deleteAll).toBe(0);
    expect(items(root)).toEqual(["1000000 · ts 1.2.3 · 3 shards · 1.0 MiB"]);
    expect(alertText(root)).toBeNull();
  });

  it("does not delete everything on one click of Clear all: a confirmation step comes first", async () => {
    const s = stub([entry(1), entry(2, { repoId: 7 })]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    const opens = s.calls.open;
    await click(root, c, "Clear all");
    expect(s.calls.deleteAll).toBe(0);
    expect(s.calls.open).toBe(opens); // the store is not even opened for the first click
    expect(alertText(root)).toContain("Clear all 2 stored snapshots?");
    expect(items(root)).toHaveLength(2);
  });

  it("Cancel returns to the normal view without deleting", async () => {
    const s = stub([entry(1)]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    await click(root, c, "Clear all");
    await click(root, c, "Cancel");
    expect(s.calls.deleteAll).toBe(0);
    expect(alertText(root)).toBeNull();
    expect(buttons(root).map((b) => b.textContent)).toContain("Clear all");
    expect(items(root)).toHaveLength(1);
  });

  it("Confirm clear all deletes everything once and empties the list", async () => {
    const s = stub([entry(1), entry(2, { repoId: 7 })]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    await click(root, c, "Clear all");
    await click(root, c, "Confirm clear all");
    expect(s.calls.deleteAll).toBe(1);
    expect(items(root)).toEqual([]);
    expect(root.textContent).toContain("No indexes are stored.");
    expect(s.calls.open).toBe(s.calls.close); // every handle opened was closed
  });

  it("never opens a browser dialog", async () => {
    const dialogs = { confirm: vi.fn(() => true), alert: vi.fn(), prompt: vi.fn() };
    vi.stubGlobal("confirm", dialogs.confirm);
    vi.stubGlobal("alert", dialogs.alert);
    vi.stubGlobal("prompt", dialogs.prompt);
    const root = mount();
    const c = renderOptions(root, stub([entry(1)]).deps);
    await c.idle();
    await click(root, c, "Clear all");
    await click(root, c, "Confirm clear all");
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(dialogs.alert).not.toHaveBeenCalled();
    expect(dialogs.prompt).not.toHaveBeenCalled();
  });

  it("Refresh reads the store again", async () => {
    const s = stub([entry(1)]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    await click(root, c, "Refresh");
    expect(s.calls.list).toBe(2);
  });

  it("ignores a second click while an action is running, and disables the buttons meanwhile", async () => {
    let release: (v: StoreEntry[]) => void = () => undefined;
    const slow = new Promise<StoreEntry[]>((r) => {
      release = r;
    });
    const s = stub([entry(1)]);
    let first = true;
    const store: OptionsStore = {
      ...s.store,
      list: () => {
        if (first) {
          first = false;
          return Promise.resolve([entry(1)]);
        }
        s.calls.list++;
        return slow;
      },
    };
    const root = mount();
    const c = renderOptions(root, { openStore: async () => store, budgetBytes: BUDGET });
    await c.idle();
    button(root, "Refresh").click();
    expect(buttons(root).every((b) => b.disabled)).toBe(true);
    buttons(root)[0]?.click();
    release([entry(1)]);
    await c.idle();
    expect(s.calls.list).toBe(1);
    expect(buttons(root).some((b) => b.disabled && b.textContent === "Refresh")).toBe(false);
  });

  it("starts no timer: it loads once and then only reacts to clicks", async () => {
    vi.useFakeTimers();
    const s = stub([entry(1)]);
    const root = mount();
    const c = renderOptions(root, s.deps);
    await c.idle();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    await c.idle();
    expect(s.calls.list).toBe(1);
  });
});

describe("renderOptions: failures show a typed message", () => {
  const SECRET = "boom <b>raw</b> /secret/path";

  it("open failure on load", async () => {
    const root = mount();
    const c = renderOptions(root, {
      openStore: () => Promise.reject(new Error(SECRET)),
      budgetBytes: BUDGET,
    });
    await c.idle();
    expect(alertText(root)).toBe(FAILURE_MESSAGES["open-failed"]);
    expect(root.textContent).not.toContain("boom");
    expect(root.querySelector("b")).toBeNull();
    expect(button(root, "Clear all").disabled).toBe(true);
  });

  it("read failure on load closes the store and shows no stale list", async () => {
    const s = stub([entry(1)]);
    const store: OptionsStore = { ...s.store, list: () => Promise.reject(new Error(SECRET)) };
    const root = mount();
    const c = renderOptions(root, {
      openStore: async () => {
        s.calls.open++;
        return store;
      },
      budgetBytes: BUDGET,
    });
    await c.idle();
    expect(alertText(root)).toBe(FAILURE_MESSAGES["read-failed"]);
    expect(root.textContent).not.toContain("boom");
    expect(items(root)).toEqual([]);
    expect(root.textContent).not.toContain("No indexes are stored.");
    expect(s.calls.close).toBe(1);
  });

  it("clear failure shows the clear message and reloads the real contents", async () => {
    const s = stub([entry(1)]);
    const store: OptionsStore = { ...s.store, deleteAll: () => Promise.reject(new Error(SECRET)) };
    const root = mount();
    const c = renderOptions(root, {
      openStore: async () => {
        s.calls.open++;
        return store;
      },
      budgetBytes: BUDGET,
    });
    await c.idle();
    await click(root, c, "Clear all");
    await click(root, c, "Confirm clear all");
    expect(alertText(root)).toBe(FAILURE_MESSAGES["clear-failed"]);
    expect(root.textContent).not.toContain("boom");
    expect(items(root)).toHaveLength(1);
    expect(s.calls.open).toBe(s.calls.close);
  });

  it("a later successful refresh clears the failure", async () => {
    const s = stub([entry(1)]);
    let fail = true;
    const root = mount();
    const c = renderOptions(root, {
      openStore: () => (fail ? Promise.reject(new Error("x")) : s.deps.openStore()),
      budgetBytes: BUDGET,
    });
    await c.idle();
    expect(alertText(root)).toBe(FAILURE_MESSAGES["open-failed"]);
    fail = false;
    await click(root, c, "Refresh");
    expect(alertText(root)).toBeNull();
    expect(items(root)).toHaveLength(1);
  });

  it("a store whose close throws does not break the page", async () => {
    const s = stub([entry(1)]);
    const store: OptionsStore = {
      ...s.store,
      close: () => {
        throw new Error("close failed");
      },
    };
    const root = mount();
    const c = renderOptions(root, { openStore: async () => store, budgetBytes: BUDGET });
    await c.idle();
    expect(alertText(root)).toBeNull();
    expect(items(root)).toHaveLength(1);
  });
});
