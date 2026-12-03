// Pure storage policy (CIB-30, ADR-0007): accounting and LRU eviction over snapshot entries. No IndexedDB, no clock, no I/O,
// so the rules are unit-tested on their own and the store only executes the plan it is handed.

/** PROVISIONAL (ADR-0007): default cap on the aggregate bytes of stored shards. Disk, not memory; see the ADR for the rationale. */
export const DEFAULT_BUDGET_BYTES = 256 * 1024 * 1024;

/** What the policy needs to know about one stored snapshot. `id` is the canonical `keyString` of its snapshot key. */
export type PolicyEntry = { id: string; repoId: number; bytes: number; lastUsed: number };

export type EvictionPlan = {
  /** Snapshot ids to delete, least recently used first. */
  evict: string[];
  /** Total bytes left after the plan runs. */
  remainingBytes: number;
  /** False when the budget cannot be met without touching in-use snapshots. */
  fits: boolean;
};

export function totalBytes(entries: readonly PolicyEntry[]): number {
  return entries.reduce((sum, e) => sum + e.bytes, 0);
}

export function bytesByRepository(entries: readonly PolicyEntry[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const e of entries) out.set(e.repoId, (out.get(e.repoId) ?? 0) + e.bytes);
  return out;
}

/**
 * Whole snapshots, least recently used first (ties broken by id so the plan is deterministic), until the total fits `budget`.
 * Snapshots in `inUse` are never planned for eviction. Stops as soon as the budget is met: it never evicts more than needed.
 * A negative budget is treated as 0.
 */
export function evictionPlan(
  entries: readonly PolicyEntry[],
  budget: number,
  inUse: ReadonlySet<string>,
): EvictionPlan {
  const limit = Math.max(0, budget);
  let remaining = totalBytes(entries);
  const evict: string[] = [];
  const candidates = entries
    .filter((e) => !inUse.has(e.id))
    .sort((a, b) => a.lastUsed - b.lastUsed || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const e of candidates) {
    if (remaining <= limit) break;
    evict.push(e.id);
    remaining -= e.bytes;
  }
  return { evict, remainingBytes: remaining, fits: remaining <= limit };
}
