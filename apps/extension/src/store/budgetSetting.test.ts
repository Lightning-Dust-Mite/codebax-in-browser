import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import {
  isValidBudget,
  MAX_BUDGET_BYTES,
  MIN_BUDGET_BYTES,
  openBudgetSetting,
  parseBudgetMiB,
  readBudgetOrDefault,
  SETTINGS_DB_NAME,
} from "./budgetSetting";
import { DEFAULT_BUDGET_BYTES } from "./policy";

const MIB = 1024 * 1024;
let factory: IDBFactory;
beforeEach(() => {
  factory = new IDBFactory();
});

describe("parseBudgetMiB", () => {
  it("parses whole and fractional MiB to exact bytes", () => {
    expect(parseBudgetMiB("256")).toEqual({ ok: true, bytes: 256 * MIB });
    expect(parseBudgetMiB(" 16.5 ")).toEqual({ ok: true, bytes: 16.5 * MIB });
  });
  it("accepts exactly the bounds", () => {
    expect(parseBudgetMiB("16")).toEqual({ ok: true, bytes: MIN_BUDGET_BYTES });
    expect(parseBudgetMiB("4096")).toEqual({ ok: true, bytes: MAX_BUDGET_BYTES });
  });
  it("refuses, without clamping, values outside the bounds", () => {
    expect(parseBudgetMiB("15.9")).toEqual({ ok: false, reason: "too-small" });
    expect(parseBudgetMiB("0")).toEqual({ ok: false, reason: "too-small" });
    expect(parseBudgetMiB("4097")).toEqual({ ok: false, reason: "too-large" });
    expect(parseBudgetMiB("1e400")).toEqual({ ok: false, reason: "not-a-number" });
    expect(parseBudgetMiB("9".repeat(400))).toEqual({ ok: false, reason: "too-large" });
  });
  it("refuses anything that is not a plain non-negative decimal", () => {
    for (const bad of ["", "  ", "abc", "-5", "1,5", "0x20", "NaN", "Infinity", "1e3", "12 MiB"]) {
      expect(parseBudgetMiB(bad)).toEqual({ ok: false, reason: "not-a-number" });
    }
  });
});

describe("isValidBudget", () => {
  it("accepts only integers inside the bounds", () => {
    expect(isValidBudget(MIN_BUDGET_BYTES)).toBe(true);
    expect(isValidBudget(MIN_BUDGET_BYTES - 1)).toBe(false);
    expect(isValidBudget(MAX_BUDGET_BYTES + 1)).toBe(false);
    expect(isValidBudget(MIN_BUDGET_BYTES + 0.5)).toBe(false);
    for (const bad of [NaN, Infinity, "300", null, undefined, {}]) expect(isValidBudget(bad)).toBe(false);
  });
});

describe("budget setting persistence", () => {
  it("defaults when nothing is saved", async () => {
    const s = await openBudgetSetting({ factory });
    expect(await s.get()).toBe(DEFAULT_BUDGET_BYTES);
    s.close();
  });

  it("persists a saved budget across close and reopen", async () => {
    const a = await openBudgetSetting({ factory });
    expect(await a.set(64 * MIB)).toBe(true);
    a.close();
    expect(await readBudgetOrDefault({ factory })).toBe(64 * MIB);
  });

  it("refuses an invalid budget and keeps the previous one", async () => {
    const s = await openBudgetSetting({ factory });
    await s.set(64 * MIB);
    expect(await s.set(1)).toBe(false);
    expect(await s.set(Number.NaN)).toBe(false);
    expect(await s.get()).toBe(64 * MIB);
    s.close();
  });

  it("reset restores the default", async () => {
    const s = await openBudgetSetting({ factory });
    await s.set(64 * MIB);
    await s.reset();
    expect(await s.get()).toBe(DEFAULT_BUDGET_BYTES);
    s.close();
  });

  it("treats a corrupt stored value as the default", async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = factory.open(SETTINGS_DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore("settings");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction("settings", "readwrite");
      tx.objectStore("settings").put("lots", "budgetBytes");
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    expect(await readBudgetOrDefault({ factory })).toBe(DEFAULT_BUDGET_BYTES);
  });

  it("readBudgetOrDefault yields the default when the database cannot be opened", async () => {
    const broken = {
      open() {
        throw new Error("no indexeddb");
      },
    } as unknown as IDBFactory;
    expect(await readBudgetOrDefault({ factory: broken })).toBe(DEFAULT_BUDGET_BYTES);
  });
});
