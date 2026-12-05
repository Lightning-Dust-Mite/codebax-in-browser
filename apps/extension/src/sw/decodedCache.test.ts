// Decoded-shard cache (CIB-24, ADR-0013): a hit only for the EXACT snapshot key, kind, name and byte length; a hard bound on entries and
// ESTIMATED size (the encoded byte length stands in for decoded size: an estimate, not a measurement); a failed decode is never kept.
// Pure unit tests: no clock, no timers, no store.

import { describe, expect, it, vi } from "vitest";
import { TS_ANALYZER } from "../analyzer/analysisKey";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import { createDecodedCache, DECODED_CACHE_MAX_ENTRIES, type DecodeResult } from "./decodedCache";

const SHA = "a".repeat(40);
const KEY: SnapshotKey = {
  host: "github.com",
  repoId: 42,
  sha: SHA,
  configFingerprint: "fp-1",
  analyzer: { ...TS_ANALYZER },
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
};
const BYTES = new Uint8Array(100);

type Shard = { n: number };
const okRun = (n: number) => vi.fn((): DecodeResult<Shard> => ({ ok: true, shard: { n } }));

describe("exact key", () => {
  it("serves the same decoded object for the same key, kind, name and size, and decodes once", () => {
    const cache = createDecodedCache();
    const run = okRun(1);
    const first = cache.decode("def", KEY, "src/x.ts", BYTES, run);
    const second = cache.decode("def", KEY, "src/x.ts", BYTES, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    if (first.ok && second.ok) expect(second.shard).toBe(first.shard);
  });

  const variants: [string, SnapshotKey][] = [
    ["commit", { ...KEY, sha: "b".repeat(40) }],
    ["repository id", { ...KEY, repoId: 43 }],
    ["analyzer id", { ...KEY, analyzer: { ...KEY.analyzer, id: `${KEY.analyzer.id}-x` } }],
    ["analyzer version", { ...KEY, analyzer: { ...KEY.analyzer, version: `${KEY.analyzer.version}.1` } }],
    ["schema version", { ...KEY, schemaVersion: KEY.schemaVersion + 1 }],
    ["config fingerprint", { ...KEY, configFingerprint: "fp-2" }],
  ];
  it.each(variants)("misses (and decodes again) for a different %s", (_label, other) => {
    const cache = createDecodedCache();
    const run = okRun(1);
    cache.decode("def", KEY, "src/x.ts", BYTES, run);
    cache.decode("def", other, "src/x.ts", BYTES, run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("misses for a different shard name, a different kind, or different bytes length under the same key", () => {
    const cache = createDecodedCache();
    const run = okRun(1);
    cache.decode("def", KEY, "src/x.ts", BYTES, run);
    cache.decode("def", KEY, "src/y.ts", BYTES, run);
    cache.decode("ref", KEY, "src/x.ts", BYTES, run);
    expect(run).toHaveBeenCalledTimes(3);
    cache.decode("def", KEY, "src/x.ts", new Uint8Array(101), run); // same key, other bytes: never trusted
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("same key and same length but different bytes is a miss and decodes afresh, replacing the entry", () => {
    const cache = createDecodedCache();
    const run = okRun(1);
    const a = new Uint8Array(100);
    const b = new Uint8Array(100);
    b[57] = 1;
    cache.decode("def", KEY, "src/x.ts", a, run);
    cache.decode("def", KEY, "src/x.ts", b, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(cache.stats().entries).toBe(1);
    cache.decode("def", KEY, "src/x.ts", b, run); // the replacement now hits
    expect(run).toHaveBeenCalledTimes(2);
    cache.decode("def", KEY, "src/x.ts", a, run); // and the old content no longer does
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("bypasses the cache for a host other than github.com", () => {
    const cache = createDecodedCache();
    const run = okRun(1);
    const other = { ...KEY, host: "example.com" } as unknown as SnapshotKey;
    cache.decode("def", other, "src/x.ts", BYTES, run);
    cache.decode("def", other, "src/x.ts", BYTES, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(cache.stats().entries).toBe(0);
  });

  it("never caches a key whose commit is not 40 lowercase hex", () => {
    const cache = createDecodedCache();
    const run = okRun(1);
    for (const sha of ["main", "A".repeat(40), "a".repeat(39)]) {
      cache.decode("def", { ...KEY, sha }, "src/x.ts", BYTES, run);
      cache.decode("def", { ...KEY, sha }, "src/x.ts", BYTES, run);
    }
    expect(run).toHaveBeenCalledTimes(6);
    expect(cache.stats().entries).toBe(0);
  });
});

describe("bounds", () => {
  it("holds at most the default 2 entries and evicts the least recently used", () => {
    expect(DECODED_CACHE_MAX_ENTRIES).toBe(2);
    const cache = createDecodedCache();
    const run = okRun(1);
    cache.decode("def", KEY, "a", BYTES, run);
    cache.decode("def", KEY, "b", BYTES, run);
    cache.decode("def", KEY, "a", BYTES, run); // a is now the most recent
    cache.decode("def", KEY, "c", BYTES, run); // evicts b
    expect(cache.stats().entries).toBe(2);
    expect(run).toHaveBeenCalledTimes(3);
    cache.decode("def", KEY, "a", BYTES, run); // still held
    expect(run).toHaveBeenCalledTimes(3);
    cache.decode("def", KEY, "b", BYTES, run); // was evicted
    expect(run).toHaveBeenCalledTimes(4);
    expect(cache.stats().entries).toBe(2);
  });

  it("never admits an entry above the per-entry estimate and keeps the total estimate under its cap", () => {
    const cache = createDecodedCache({ maxEntries: 8, maxEntryBytes: 150, maxTotalBytes: 250 });
    const run = okRun(1);
    cache.decode("def", KEY, "big", new Uint8Array(151), run);
    expect(cache.stats()).toEqual({ entries: 0, estimatedBytes: 0 });
    for (const name of ["a", "b", "c"]) cache.decode("def", KEY, name, new Uint8Array(100), run);
    expect(cache.stats()).toEqual({ entries: 2, estimatedBytes: 200 }); // 300 > 250: the oldest left
  });
});

describe("failures", () => {
  it("does not cache a failed decode: the next request decodes again and can succeed", () => {
    const cache = createDecodedCache();
    const bad = vi.fn((): DecodeResult<Shard> => ({ ok: false, reason: "bad-magic" }));
    expect(cache.decode("def", KEY, "src/x.ts", BYTES, bad)).toEqual({ ok: false, reason: "bad-magic" });
    expect(cache.stats().entries).toBe(0);
    const good = okRun(2);
    expect(cache.decode("def", KEY, "src/x.ts", BYTES, good)).toMatchObject({ ok: true });
    expect(bad).toHaveBeenCalledTimes(1);
    expect(good).toHaveBeenCalledTimes(1);
  });

  it("a different-length (corrupted) read of a cached key is decoded fresh and replaces the entry", () => {
    const cache = createDecodedCache();
    cache.decode("def", KEY, "src/x.ts", BYTES, okRun(1));
    const bad = vi.fn((): DecodeResult<Shard> => ({ ok: false, reason: "truncated" }));
    expect(cache.decode("def", KEY, "src/x.ts", new Uint8Array(99), bad).ok).toBe(false);
    expect(cache.stats().entries).toBe(0); // the stale entry was dropped, nothing was stored
  });
});
