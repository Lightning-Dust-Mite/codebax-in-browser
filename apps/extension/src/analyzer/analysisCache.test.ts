import { describe, expect, it, vi } from "vitest";
import { key } from "../../tests/support/analyzerPort";
import { cacheClientVerdict } from "./analysisCache";
import { PY_ANALYZER, TS_ANALYZER } from "./analysisKey";
import type { ClientVerdict } from "./client";
import type { PartialReason } from "./protocol";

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

  it("refs on a verdict that disagrees with its coverage are not written: CBXS only", async () => {
    const s = store();
    const refs = [{ path: "src/a.ts", bytes: Uint8Array.of(9) }];
    await cacheClientVerdict(s, key(), { status: "complete", shards: [shard], refs, coverage });
    expect(s.putSnapshot).toHaveBeenCalledWith(key(), new Map([["src/a.ts", shard.bytes]]));
  });

  it("never writes an unavailable verdict", async () => {
    const s = store();
    expect(await cacheClientVerdict(s, key(), { status: "unavailable", reason: "busy" })).toEqual({
      ok: false,
      reason: "not-cacheable",
    });
    expect(s.putSnapshot).not.toHaveBeenCalled();
  });
});

describe("cacheClientVerdict: a TypeScript or JavaScript partial verdict is published flagged partial (ADR-0007 A5)", () => {
  const tsKey = () => ({ ...key(), analyzer: { ...TS_ANALYZER } });
  const partial = (reasons: PartialReason[]): ClientVerdict => ({
    status: "partial",
    reasons,
    shards: [shard],
    coverage,
  });

  it.each<PartialReason[]>([
    ["input-incomplete"],
    ["index-partial"],
    ["files-skipped"],
    ["index-partial", "files-skipped"],
  ])("publishes the CBXS of a %s verdict with completeness partial, and nothing else", async (...reasons) => {
    const s = store();
    const out = await cacheClientVerdict(s, tsKey(), partial(reasons.flat()));
    expect(out).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect(s.putSnapshot).toHaveBeenCalledTimes(1);
    expect(s.putSnapshot).toHaveBeenCalledWith(tsKey(), new Map([["src/a.ts", shard.bytes]]), {
      completeness: "partial",
    });
  });

  it("a partial publish that does not fit is not retried with a withheld bundle: the store's refusal is returned", async () => {
    const s = { putSnapshot: vi.fn(async () => ({ ok: false as const, reason: "over-budget" as const })) };
    expect(await cacheClientVerdict(s, tsKey(), partial(["index-partial"]))).toEqual({
      ok: false,
      reason: "over-budget",
    });
    expect(s.putSnapshot).toHaveBeenCalledTimes(1);
  });

  it("a verdict tagged serving 1 is published with the tag; an untagged one without it", async () => {
    const s = store();
    await cacheClientVerdict(s, tsKey(), { ...partial(["index-partial"]), serving: 1 } as ClientVerdict);
    expect(s.putSnapshot).toHaveBeenLastCalledWith(tsKey(), new Map([["src/a.ts", shard.bytes]]), {
      completeness: "partial",
      serving: 1,
    });
    await cacheClientVerdict(s, tsKey(), partial(["index-partial"]));
    expect(s.putSnapshot).toHaveBeenLastCalledWith(tsKey(), new Map([["src/a.ts", shard.bytes]]), {
      completeness: "partial",
    });
  });

  it("Python stays not cacheable when partial", async () => {
    const s = store();
    const pyKey = { ...key(), analyzer: { ...PY_ANALYZER } };
    expect(await cacheClientVerdict(s, pyKey, partial(["index-partial"]))).toEqual({
      ok: false,
      reason: "not-cacheable",
    });
    expect(s.putSnapshot).not.toHaveBeenCalled();
  });

  it("a complete verdict is still published without the partial flag", async () => {
    const s = store();
    await cacheClientVerdict(s, tsKey(), { status: "complete", shards: [shard], coverage });
    expect(s.putSnapshot).toHaveBeenCalledWith(tsKey(), new Map([["src/a.ts", shard.bytes]]));
  });
});
