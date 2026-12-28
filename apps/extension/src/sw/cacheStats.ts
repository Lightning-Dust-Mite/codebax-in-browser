// Cache diagnostics counters (CIB-230 first cut, ADR-0011 addendum "CIB-230 first cut"): a FIXED set of integers held in the service worker's
// memory and nothing else. No per-event record, no repository id, path, sha or source ever enters this module; the only free-form value is
// the failure reason, and it is the worker's own short machine code (the pattern the wire parser accepts), never an error message.
//
// Window: since this worker started. The counters are NOT persisted: a worker restart (MV3 suspends and restarts it) resets them, and so does
// the user's explicit "Reset counters". Reset zeroes these counters only; it never deletes stored data.
// Hit denominator: hits + misses of the reads that consulted the index store for the commit a page displays (sw/shardQuery.ts, usagesQuery.ts).
// A read that was refused before the store, or that met a partial entry (never served), is neither. Zero samples is "no samples", not 0%.
// Counts saturate at COUNTER_MAX (the wire's own bound), so they are never negative, fractional, NaN or unbounded.

import type { CacheStatsView } from "../options/jobWire";
import type { JobStatus } from "./indexMessages";

export const COUNTER_MAX = 2 ** 31 - 1;
const REASON = /^[a-z][a-z0-9-]{0,39}$/;

export interface CacheStats {
  hit(): void;
  miss(): void;
  /** Snapshots the store evicted while this worker held it (a put that made room). */
  evicted(count: number): void;
  /** Call when a build starts; the returned function takes its terminal status. A cancelled or never-finished build records nothing. */
  startBuild(): (final: JobStatus) => void;
  snapshot(): CacheStatsView;
  reset(): void;
}

const bump = (n: number, by: number): number =>
  Number.isSafeInteger(by) && by > 0 ? Math.min(COUNTER_MAX, n + by) : n;

export function createCacheStats(now: () => number = () => Date.now()): CacheStats {
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let lastBuildMs: number | null = null;
  let lastFailure: string | null = null;
  return {
    hit: () => {
      hits = bump(hits, 1);
    },
    miss: () => {
      misses = bump(misses, 1);
    },
    evicted: (count) => {
      evictions = bump(evictions, count);
    },
    startBuild() {
      const t0 = now();
      return (final) => {
        if (final.phase === "complete" || final.phase === "partial") {
          const ms = Math.round(now() - t0);
          lastBuildMs = Number.isFinite(ms) ? Math.min(COUNTER_MAX, Math.max(0, ms)) : null;
          lastFailure = null;
        } else if (final.phase === "failed") {
          lastFailure = final.reason !== undefined && REASON.test(final.reason) ? final.reason : "unavailable";
          lastBuildMs = null;
        }
      };
    },
    snapshot: () => ({ hits, misses, evictions, lastBuildMs, lastFailure }),
    reset() {
      hits = 0;
      misses = 0;
      evictions = 0;
      lastBuildMs = null;
      lastFailure = null;
    },
  };
}
