import { describe, expect, it } from "vitest";
import { decodeShardData, MAX_SHARD_BYTES, parseShardReply } from "./messages";

// ADR-0016 section 6 wire: `partial` is a hit served from a tagged partial index. Strict, exact keys, same constraints as `indexed`.
const SHA = "a".repeat(40);
const good = { ok: true, status: "partial", sha: SHA, path: "src/a.ts", size: 3, data: "AQID" };

describe("parseShardReply: the `partial` reply", () => {
  it("accepts exactly {ok, status, sha, path, size, data} and returns exactly those fields", () => {
    expect(parseShardReply(good)).toEqual(good);
    expect(parseShardReply({ ...good, size: 0, data: "" })).toEqual({ ...good, size: 0, data: "" });
  });

  it.each([
    ["an extra key", { ...good, serving: 1 }],
    ["a missing sha", { ok: true, status: "partial", path: "src/a.ts", size: 3, data: "AQID" }],
    ["a missing path", { ok: true, status: "partial", sha: SHA, size: 3, data: "AQID" }],
    ["a missing size", { ok: true, status: "partial", sha: SHA, path: "src/a.ts", data: "AQID" }],
    ["a missing data", { ok: true, status: "partial", sha: SHA, path: "src/a.ts", size: 3 }],
    ["the incomplete shape", { ok: true, status: "partial", sha: SHA, path: "src/a.ts" }],
    ["an upper-case sha", { ...good, sha: "A".repeat(40) }],
    ["a short sha", { ...good, sha: "a".repeat(39) }],
    ["a non-string sha", { ...good, sha: 1 }],
    ["an empty path", { ...good, path: "" }],
    ["a control character in the path", { ...good, path: "a\u0000b.ts" }],
    ["DEL in the path", { ...good, path: "a\u007fb.ts" }],
    ["an over-long path", { ...good, path: "a".repeat(4097) }],
    ["a non-string path", { ...good, path: 3 }],
    ["a negative size", { ...good, size: -1 }],
    ["a fractional size", { ...good, size: 1.5 }],
    ["a NaN size", { ...good, size: Number.NaN }],
    ["a string size", { ...good, size: "3" }],
    ["a size over the shard limit", { ...good, size: MAX_SHARD_BYTES + 1 }],
    ["data over the base64 limit", { ...good, data: "A".repeat(4 * Math.ceil(MAX_SHARD_BYTES / 3) + 1) }],
    ["non-string data", { ...good, data: [1, 2, 3] }],
    ["ok false", { ...good, ok: false }],
    ["an array", [good]],
  ])("refuses %s", (_n, reply) => {
    expect(parseShardReply(reply)).toBeNull();
  });

  it("keeps `incomplete` and `indexed` as they were", () => {
    expect(parseShardReply({ ok: true, status: "incomplete", sha: SHA, path: "src/a.ts" })).not.toBeNull();
    expect(parseShardReply({ ...good, status: "indexed" })).toEqual({ ...good, status: "indexed" });
    expect(parseShardReply({ ...good, status: "partials" })).toBeNull();
  });

  it("decodeShardData accepts a `partial` reply: exactly `size` bytes of base64, else null", () => {
    const p = parseShardReply(good);
    if (p === null || !p.ok || p.status !== "partial") throw new Error("expected partial");
    expect(Array.from(decodeShardData(p) ?? [])).toEqual([1, 2, 3]);
    expect(decodeShardData({ ...p, size: 4 })).toBeNull();
    expect(decodeShardData({ ...p, data: "!!!!" })).toBeNull();
  });
});
