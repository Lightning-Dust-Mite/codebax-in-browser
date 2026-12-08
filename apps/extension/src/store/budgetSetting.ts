// User-configurable cache budget (CIB-42, ADR-0007 addendum 2026-12-08). The user's chosen cap on the aggregate shard bytes lives in
// its own tiny IndexedDB database, so it needs no `storage` permission, works in the service worker and the options page alike, and
// never touches the shard database schema (a schema bump would wipe every stored index). No timers, no polling.

import { inTransaction, openDatabase, request } from "./idb";
import { DEFAULT_BUDGET_BYTES } from "./policy";

const MIB = 1024 * 1024;
/** PROVISIONAL bounds of the user setting: below the floor a single mid-size snapshot would never fit; above the cap the setting is not a limit. */
export const MIN_BUDGET_BYTES = 16 * MIB;
export const MAX_BUDGET_BYTES = 4096 * MIB;

export const SETTINGS_DB_NAME = "codebax-settings";
const SETTINGS_DB_VERSION = 1;
const STORE = "settings";
const BUDGET_KEY = "budgetBytes";

/** A stored or typed value usable as a budget: a finite integer inside the bounds. Anything else is not a budget. */
export function isValidBudget(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= MIN_BUDGET_BYTES && n <= MAX_BUDGET_BYTES;
}

export type ParsedBudget =
  | { ok: true; bytes: number }
  | { ok: false; reason: "not-a-number" | "too-small" | "too-large" };

/** Parses the MiB the user typed (a plain decimal number, fractions allowed) into whole bytes. Exact: no clamping, a bad value is refused. */
export function parseBudgetMiB(input: string): ParsedBudget {
  const text = input.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, reason: "not-a-number" };
  const bytes = Math.round(Number(text) * MIB);
  if (!Number.isFinite(bytes) || bytes > MAX_BUDGET_BYTES) return { ok: false, reason: "too-large" };
  if (bytes < MIN_BUDGET_BYTES) return { ok: false, reason: "too-small" };
  return { ok: true, bytes };
}

export type BudgetSetting = {
  /** The user's budget, or `DEFAULT_BUDGET_BYTES` when none is saved or the saved value is not a valid budget. */
  get(): Promise<number>;
  /** Saves a valid budget; resolves false (and saves nothing) for an invalid one. */
  set(bytes: number): Promise<boolean>;
  /** Forgets the user's choice: the default applies again. */
  reset(): Promise<void>;
  close(): void;
};

export type BudgetSettingOptions = { factory?: IDBFactory; dbName?: string };

export async function openBudgetSetting(options: BudgetSettingOptions = {}): Promise<BudgetSetting> {
  const db = await openDatabase(
    options.factory ?? indexedDB,
    options.dbName ?? SETTINGS_DB_NAME,
    SETTINGS_DB_VERSION,
    (d) => {
      d.createObjectStore(STORE);
    },
  );
  return {
    async get() {
      const v: unknown = await inTransaction(db, STORE, "readonly", (tx) =>
        request(tx.objectStore(STORE).get(BUDGET_KEY)),
      );
      return isValidBudget(v) ? v : DEFAULT_BUDGET_BYTES;
    },
    async set(bytes) {
      if (!isValidBudget(bytes)) return false;
      await inTransaction(db, STORE, "readwrite", (tx) => request(tx.objectStore(STORE).put(bytes, BUDGET_KEY)));
      return true;
    },
    async reset() {
      await inTransaction(db, STORE, "readwrite", (tx) => request(tx.objectStore(STORE).delete(BUDGET_KEY)));
    },
    close() {
      db.close();
    },
  };
}

/** One-shot read for a caller that opens the shard store: a missing or unreadable setting never blocks the store, it yields the default. */
export async function readBudgetOrDefault(options: BudgetSettingOptions = {}): Promise<number> {
  try {
    const s = await openBudgetSetting(options);
    try {
      return await s.get();
    } finally {
      s.close();
    }
  } catch {
    return DEFAULT_BUDGET_BYTES;
  }
}
