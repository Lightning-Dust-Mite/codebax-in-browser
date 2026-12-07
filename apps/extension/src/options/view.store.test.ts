// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import type { SnapshotKey } from "../snapshot";
import { DEFAULT_DB_NAME, openShardStore } from "../store/shardStore";
import { renderOptions } from "./view";

// The page against the real shard store (fake IndexedDB): what a stored snapshot looks like on the page, what the buttons really delete,
// and that no connection is left open (an open connection would block a later schema upgrade or delete).

const BUDGET = 64 * 1024 * 1024;
const keyOf = (n: number, over: Partial<SnapshotKey> = {}): SnapshotKey => ({
  host: "github.com",
  repoId: 100,
  sha: n.toString(16).padEnd(40, "0"),
  configFingerprint: "cfg-1",
  analyzer: { id: "ts", version: "1.0.0" },
  schemaVersion: 1,
  ...over,
});
const shards = (n: number): ReadonlyMap<string, Uint8Array> =>
  new Map([
    ["a.ts", new Uint8Array(n)],
    ["b.ts", new Uint8Array(n)],
  ]);

let factory: IDBFactory;
beforeEach(() => {
  factory = new IDBFactory();
});

async function seed(entries: [SnapshotKey, number][]): Promise<void> {
  const store = await openShardStore({ factory, budgetBytes: BUDGET });
  for (const [key, size] of entries) expect((await store.putSnapshot(key, shards(size))).ok).toBe(true);
  store.close();
}
const mount = (): HTMLElement => {
  document.body.replaceChildren();
  const root = document.createElement("main");
  document.body.append(root);
  return root;
};
const deps = () => ({ openStore: () => openShardStore({ factory, budgetBytes: BUDGET }), budgetBytes: BUDGET });
const buttons = (root: HTMLElement) => [...root.querySelectorAll("button")];
const press = (root: HTMLElement, label: string): void => {
  const b = buttons(root).find((x) => x.textContent === label);
  if (b === undefined) throw new Error(`no button ${label}`);
  b.click();
};
const items = (root: HTMLElement): string[] => [...root.querySelectorAll("li")].map((li) => li.textContent ?? "");
const dbCanBeDeleted = (): Promise<void> =>
  new Promise((resolve, reject) => {
    const r = factory.deleteDatabase(DEFAULT_DB_NAME);
    r.onsuccess = () => {
      resolve();
    };
    r.onblocked = () => {
      reject(new Error("the options page left a connection open"));
    };
    r.onerror = () => {
      reject(r.error);
    };
  });

describe("options page over the real shard store", () => {
  it("lists stored snapshots with their byte totals", async () => {
    await seed([
      [keyOf(1), 100],
      [keyOf(2, { repoId: 7 }), 200],
    ]);
    const root = mount();
    await renderOptions(root, deps()).idle();
    expect(root.textContent).toContain("2 snapshots in 2 repositories: 600 B of 64.0 MiB");
    expect(items(root).sort()).toEqual(
      ["1000000 · ts 1.0.0 · 2 shards · 200 B", "2000000 · ts 1.0.0 · 2 shards · 400 B"].sort(),
    );
  });

  it("renders a hostile analyzer id that the store accepted as text only", async () => {
    await seed([[keyOf(1, { analyzer: { id: "<img src=x onerror=alert(1)>", version: "<b>1</b>" } }), 10]]);
    const root = mount();
    await renderOptions(root, deps()).idle();
    expect(root.querySelector("img, b, script")).toBeNull();
    expect(items(root)[0]).toContain("<img src=x onerror=alert(1)> <b>1</b>");
  });

  it("Clear this repository removes that repository's snapshots from the store", async () => {
    await seed([
      [keyOf(1), 10],
      [keyOf(2), 10],
      [keyOf(3, { repoId: 7 }), 10],
    ]);
    const root = mount();
    const c = renderOptions(root, deps());
    await c.idle();
    const target = root.querySelector('button[aria-label="Clear Repository 100"]');
    expect(target?.textContent).toBe("Clear this repository");
    (target as HTMLButtonElement).click();
    await c.idle();
    expect([...root.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Repository 7"]);
    const check = await openShardStore({ factory, budgetBytes: BUDGET });
    expect((await check.list()).map((e) => e.repoId)).toEqual([7]);
    check.close();
  });

  it("Clear all needs the confirmation, then empties the store and leaves no connection open", async () => {
    await seed([
      [keyOf(1), 10],
      [keyOf(2, { repoId: 7 }), 10],
    ]);
    const root = mount();
    const c = renderOptions(root, deps());
    await c.idle();
    press(root, "Clear all");
    await c.idle();
    const mid = await openShardStore({ factory, budgetBytes: BUDGET });
    expect(await mid.list()).toHaveLength(2); // nothing deleted before the confirmation
    mid.close();
    press(root, "Confirm clear all");
    await c.idle();
    expect(root.textContent).toContain("No indexes are stored.");
    const after = await openShardStore({ factory, budgetBytes: BUDGET });
    expect(await after.list()).toEqual([]);
    expect(await after.totalBytes()).toBe(0);
    after.close();
    await dbCanBeDeleted();
  });

  it("holds no connection between actions", async () => {
    await seed([[keyOf(1), 10]]);
    const c = renderOptions(mount(), deps());
    await c.idle();
    await dbCanBeDeleted();
  });

  it("an empty database shows the empty state", async () => {
    const root = mount();
    await renderOptions(root, deps()).idle();
    expect(root.textContent).toContain("No indexes are stored.");
  });

  it("a store that cannot be opened shows the typed open failure", async () => {
    const root = mount();
    const c = renderOptions(root, {
      openStore: () => openShardStore({ factory, budgetBytes: BUDGET, dbVersion: 0 }),
      budgetBytes: BUDGET,
    });
    await c.idle();
    expect(root.querySelector("[role=alert]")?.textContent).toContain("could not be opened");
  });
});

describe("options page and partial entries (ADR-0007 A3)", () => {
  const seedPartial = async (key: SnapshotKey, size: number): Promise<void> => {
    const store = await openShardStore({ factory, budgetBytes: BUDGET });
    expect((await store.putSnapshot(key, shards(size), { completeness: "partial" })).ok).toBe(true);
    store.close();
  };

  it("lists a partial entry with a `· partial` suffix and counts its bytes in the usage total", async () => {
    await seed([[keyOf(1), 100]]);
    await seedPartial(keyOf(2), 50);
    const root = mount();
    await renderOptions(root, deps()).idle();
    expect(root.textContent).toContain("2 snapshots in 1 repository: 300 B of 64.0 MiB");
    expect(items(root).sort()).toEqual(
      ["1000000 · ts 1.0.0 · 2 shards · 200 B", "2000000 · ts 1.0.0 · 2 shards · 100 B · partial"].sort(),
    );
  });

  it("a complete entry carries no suffix", async () => {
    await seed([[keyOf(1), 100]]);
    const root = mount();
    await renderOptions(root, deps()).idle();
    expect(items(root).join("\n")).not.toContain("partial");
  });

  it("Clear this repository and Clear all remove partial entries too", async () => {
    await seedPartial(keyOf(1), 10);
    await seedPartial(keyOf(2, { repoId: 7 }), 10);
    const root = mount();
    const c = renderOptions(root, deps());
    await c.idle();
    (root.querySelector('button[aria-label="Clear Repository 100"]') as HTMLButtonElement).click();
    await c.idle();
    expect([...root.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Repository 7"]);
    press(root, "Clear all");
    press(root, "Confirm clear all");
    await c.idle();
    const after = await openShardStore({ factory, budgetBytes: BUDGET });
    expect(await after.list({ includePartial: true })).toEqual([]);
    expect(await after.totalBytes()).toBe(0);
    after.close();
  });
});
