// Bounded cache of DECODED immutable shard structures (CIB-24, ADR-0013). It exists only to avoid decoding the same bytes again: the
// store is still read on every request and the bytes are still in hand; a hit replaces `decodeShard` / `decodeRefShard` only.
//
// WHAT IS NEVER HERE: a branch tip or any heads/tags answer, a usages page, a reply object, a coverage record, or anything keyed by a
// branch name. Every caller has already passed the identity checks (observed-SHA hint equal to a freshly resolved tip, echo of sha and
// path) and found the exact snapshot in the store BEFORE this module is asked; the cache cannot weaken those and is never consulted
// earlier. A hit needs ALL of: the exact snapshot key (host, repository id, 40-hex commit, config fingerprint, analyzer id and version,
// schema version), the kind (definition shard or CBXR), the shard name, and the same byte length as the bytes just read.
//
// Memory: at most `maxEntries` entries (default 2) and `maxTotalBytes` of ESTIMATED size, least recently used evicted first. The
// estimate is the encoded byte length of the shard: an ESTIMATE, not a measurement. The decoded typed arrays are the same order of
// size, plus the path table. An entry larger than `maxEntryBytes` is never admitted. A failed decode is never stored. There are no
// timers: the cache lives in a service worker's memory and is dropped when the worker is suspended.

import type { SnapshotKey } from "../snapshot";

export const DECODED_CACHE_MAX_ENTRIES = 2;
export const DECODED_CACHE_MAX_ENTRY_BYTES = 1024 * 1024;
export const DECODED_CACHE_MAX_TOTAL_BYTES = 2 * 1024 * 1024;

export type DecodedKind = "def" | "ref";
export type DecodeResult<T> = { ok: true; shard: T } | { ok: false; reason: string };

/** Decode `bytes` through the cache. `run` is the real decoder; it is called on a miss only. */
export type DecodeVia = <R extends DecodeResult<object>>(
  kind: DecodedKind,
  key: SnapshotKey,
  name: string,
  bytes: Uint8Array,
  run: () => R,
) => R;

export interface DecodedCache {
  decode: DecodeVia;
  /** Entry count and ESTIMATED bytes held now (see above). */
  stats(): { entries: number; estimatedBytes: number };
}

export type DecodedCacheOptions = { maxEntries?: number; maxEntryBytes?: number; maxTotalBytes?: number };

type Entry = { size: number; value: object };

const SHA40 = /^[0-9a-f]{40}$/;

function cacheKey(kind: DecodedKind, key: SnapshotKey, name: string): string | undefined {
  if (key.host !== "github.com" || !SHA40.test(key.sha)) return undefined;
  return JSON.stringify([
    key.host,
    key.repoId,
    key.sha,
    key.configFingerprint,
    key.analyzer.id,
    key.analyzer.version,
    key.schemaVersion,
    kind,
    name,
  ]);
}

export function createDecodedCache(options: DecodedCacheOptions = {}): DecodedCache {
  const maxEntries = options.maxEntries ?? DECODED_CACHE_MAX_ENTRIES;
  const maxEntryBytes = options.maxEntryBytes ?? DECODED_CACHE_MAX_ENTRY_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DECODED_CACHE_MAX_TOTAL_BYTES;
  const entries = new Map<string, Entry>(); // insertion order = recency, oldest first
  let total = 0;

  const drop = (k: string): void => {
    const e = entries.get(k);
    if (e === undefined) return;
    total -= e.size;
    entries.delete(k);
  };

  const decode: DecodeVia = (kind, key, name, bytes, run) => {
    const k = cacheKey(kind, key, name);
    if (k === undefined) return run();
    const size = bytes.byteLength;
    const hit = entries.get(k);
    if (hit !== undefined && hit.size === size) {
      entries.delete(k);
      entries.set(k, hit); // most recently used
      return { ok: true, shard: hit.value } as unknown as ReturnType<typeof run>;
    }
    if (hit !== undefined) drop(k); // same key, different bytes: never trust it
    const result = run();
    if (result.ok && size <= maxEntryBytes) {
      entries.set(k, { size, value: result.shard });
      total += size;
      while (entries.size > maxEntries || total > maxTotalBytes) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        drop(oldest.value);
      }
    }
    return result;
  };

  return { decode, stats: () => ({ entries: entries.size, estimatedBytes: total }) };
}
