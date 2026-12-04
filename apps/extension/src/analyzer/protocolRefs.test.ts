// The optional `refs` (CBXR) entry array of a complete or partial verdict (ADR-0012). Mutation style: each negative changes ONE thing of
// an accepted verdict, and a positive control proves the base verdict is what is accepted.
import { describe, expect, it } from "vitest";
import { MAX_REF_SHARD_BYTES } from "../refShard";
import { CHANNEL, LIMITS, PROTOCOL_VERSION, parseOffscreenToSw } from "./protocol";

const ID = "req-0001-abcdef";
const bytes = (n = 3): Uint8Array => new Uint8Array(n);
const entry = (path: string, n = 3): { path: string; bytes: Uint8Array } => ({ path, bytes: bytes(n) });
const coverage = { indexed: 1, skipped: 0 };
const complete = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  status: "complete",
  shards: [entry("a.py")],
  coverage,
  ...extra,
});
const partial = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  status: "partial",
  reasons: ["files-skipped"],
  shards: [entry("a.py")],
  coverage: { indexed: 1, skipped: 1 },
  ...extra,
});
const parse = (verdict: Record<string, unknown>) =>
  parseOffscreenToSw({ channel: CHANNEL, v: PROTOCOL_VERSION, type: "result", id: ID, verdict });

describe("verdict refs: accepted shapes", () => {
  it("keeps a verdict without refs exactly as before (no refs key appears)", () => {
    const r = parse(complete());
    expect(r.ok && r.value.type === "result" && Object.hasOwn(r.value.verdict, "refs")).toBe(false);
  });

  it("accepts complete with refs, including an empty array, and returns them", () => {
    const refs = [entry("a.py"), entry("b/c.py")];
    const r = parse(complete({ refs }));
    expect(r.ok && r.value.type === "result" && "refs" in r.value.verdict && r.value.verdict.refs).toEqual(refs);
    expect(parse(complete({ refs: [] })).ok).toBe(true);
  });

  it("allows a ref name that is also a shard name (separate name spaces)", () => {
    expect(parse(complete({ refs: [entry("a.py")] })).ok).toBe(true);
  });

  it("pins the per-entry cap to the CBXR codec's", () => {
    expect(LIMITS.maxRefBytes).toBe(MAX_REF_SHARD_BYTES);
  });
});

describe("verdict refs: rejected shapes", () => {
  const unsafe = [
    ["traversal", "../a.py"],
    ["absolute", "/a.py"],
    ["backslash", "a\\b.py"],
    ["control character", "a\u0001.py"],
    ["not NFC", "café.py"],
    ["a prefixed name (not a declaring path)", "/r/a.py"],
    ["empty", ""],
  ] as const;
  it.each(unsafe)("rejects an unsafe ref path: %s", (_n, p) => {
    expect(parse(complete({ refs: [entry(p)] })).ok).toBe(false);
  });

  it("rejects refs on a partial verdict (a symbol with no rows would read as no usages), even an empty array", () => {
    expect(parse(partial()).ok).toBe(true); // positive control
    expect(parse(partial({ refs: [entry("a.py")] })).ok).toBe(false);
    expect(parse(partial({ refs: [] })).ok).toBe(false);
  });

  it("rejects a duplicate or case-colliding ref path", () => {
    expect(parse(complete({ refs: [entry("a.py"), entry("a.py")] })).ok).toBe(false);
    expect(parse(complete({ refs: [entry("A.py"), entry("a.py")] })).ok).toBe(false);
  });

  it.each([
    ["a non-array", { refs: new Map() }],
    ["undefined", { refs: undefined }],
    ["null", { refs: null }],
    ["entries with an extra key", { refs: [{ ...entry("a.py"), extra: 1 }] }],
    ["entries with string bytes", { refs: [{ path: "a.py", bytes: "xx" }] }],
    ["entries with a missing path", { refs: [{ bytes: bytes() }] }],
  ])("rejects refs that are %s", (_n, extra) => {
    expect(parse(complete(extra)).ok).toBe(false);
  });

  it("rejects an unknown sibling key next to refs", () => {
    expect(parse(complete({ refs: [], hovers: [] })).ok).toBe(false);
  });

  it("rejects refs on an unavailable verdict", () => {
    expect(parse({ status: "unavailable", reason: "analyzer-error", refs: [] }).ok).toBe(false);
  });

  it("rejects more refs than LIMITS.maxFiles", () => {
    const many = Array.from({ length: LIMITS.maxFiles + 1 }, (_, i) => entry(`f${i}.py`, 0));
    expect(parse(complete({ refs: many })).ok).toBe(false);
  });

  it("accepts a ref of exactly the per-entry cap and rejects one byte more", () => {
    expect(parse(complete({ refs: [entry("a.py", LIMITS.maxRefBytes)] })).ok).toBe(true);
    expect(parse(complete({ refs: [entry("a.py", LIMITS.maxRefBytes + 1)] })).ok).toBe(false);
  });

  it("counts refs and shards against one total byte budget", () => {
    const shard = entry("a.py", LIMITS.maxTotalBytes - LIMITS.maxRefBytes);
    expect(parse(complete({ shards: [shard], refs: [entry("a.py", LIMITS.maxRefBytes)] })).ok).toBe(true);
    expect(parse(complete({ shards: [shard], refs: [entry("a.py", LIMITS.maxRefBytes), entry("b.py", 1)] })).ok).toBe(
      false,
    );
  });
});
