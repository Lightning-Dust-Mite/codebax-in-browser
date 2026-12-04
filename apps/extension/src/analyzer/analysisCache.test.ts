import { describe, expect, it, vi } from "vitest";
import { key } from "../../tests/support/analyzerPort";
import { cacheClientVerdict } from "./analysisCache";
import type { ClientVerdict } from "./client";

const shard = { path: "src/a.ts", bytes: Uint8Array.of(1, 2, 3) };
const coverage = { indexed: 1, skipped: 0 };
const store = () => ({ putSnapshot: vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 })) });

describe("cacheClientVerdict", () => {
  it("publishes the shards of a complete verdict under the given key", async () => {
    const s = store();
    const out = await cacheClientVerdict(s, key(), { status: "complete", shards: [shard], coverage });
    expect(out).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect(s.putSnapshot).toHaveBeenCalledWith(key(), new Map([["src/a.ts", shard.bytes]]));
  });

  it("publishes only the shards: refs on the verdict are never written (nothing stores CBXR yet)", async () => {
    const s = store();
    const refs = [{ path: "src/a.ts", bytes: Uint8Array.of(9) }];
    await cacheClientVerdict(s, key(), { status: "complete", shards: [shard], refs, coverage });
    expect(s.putSnapshot).toHaveBeenCalledWith(key(), new Map([["src/a.ts", shard.bytes]]));
  });

  it.each<[string, ClientVerdict]>([
    ["partial", { status: "partial", reasons: ["input-incomplete"], shards: [shard], coverage }],
    ["unavailable", { status: "unavailable", reason: "busy" }],
  ])("never writes a %s verdict", async (_n, verdict) => {
    const s = store();
    expect(await cacheClientVerdict(s, key(), verdict)).toEqual({ ok: false, reason: "not-cacheable" });
    expect(s.putSnapshot).not.toHaveBeenCalled();
  });
});
