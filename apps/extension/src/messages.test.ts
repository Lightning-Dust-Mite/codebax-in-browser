import { describe, expect, it } from "vitest";
import {
  decodeShardData,
  isShardQuery,
  MAX_SHARD_BYTES,
  parseRequest,
  parseShardReply,
  parseShardRequest,
  validateSender,
} from "./messages";

const HREF = "https://github.com/o/r/blob/main/src/a.ts";
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const ID = "extension-id";
const sender = { id: ID, url: HREF, frameId: 0, tab: { id: 1 } };

describe("parseRequest", () => {
  it("accepts exactly the one request shape and returns the parsed route", () => {
    const parsed = parseRequest({ kind: "defShard", href: HREF });
    expect(parsed?.request).toEqual({ kind: "defShard", href: HREF });
    expect(parsed?.route.owner).toBe("o");
  });

  it("rejects extra fields, so a request cannot carry its own key, SHA or analyzer", () => {
    for (const extra of ["sha", "key", "snapshotKey", "analyzer", "__proto__"]) {
      expect(parseRequest(JSON.parse(`{"kind":"defShard","href":"${HREF}","${extra}":"x"}`))).toBeNull();
    }
    expect(parseRequest({ kind: "defShard" })).toBeNull();
    expect(parseRequest({ href: HREF })).toBeNull();
  });

  it("rejects wrong types, unknown kinds, non-GitHub or non-blob URLs and oversized hrefs", () => {
    for (const bad of [
      null,
      undefined,
      1,
      "x",
      [],
      [HREF],
      { kind: "other", href: HREF },
      { kind: "defShard", href: 3 },
    ]) {
      expect(parseRequest(bad)).toBeNull();
    }
    expect(parseRequest({ kind: "defShard", href: "https://evil.example/o/r/blob/main/a.ts" })).toBeNull();
    expect(parseRequest({ kind: "defShard", href: "https://github.com/o/r/tree/main" })).toBeNull();
    expect(parseRequest({ kind: "defShard", href: `${HREF}?${"a".repeat(3000)}` })).toBeNull();
  });
});

describe("validateSender", () => {
  it("accepts this extension's top-frame content script on the page it names, ignoring the fragment", () => {
    expect(validateSender(sender, ID, HREF)).toBe(true);
    expect(validateSender({ ...sender, url: `${HREF}#L10` }, ID, `${HREF}#L3`)).toBe(true);
  });

  it("rejects another extension, a missing or empty id, a subframe, and a sender without a tab", () => {
    expect(validateSender({ ...sender, id: "other" }, ID, HREF)).toBe(false);
    expect(validateSender({ ...sender, id: undefined }, ID, HREF)).toBe(false);
    expect(validateSender(sender, "", HREF)).toBe(false);
    expect(validateSender({ ...sender, frameId: 3 }, ID, HREF)).toBe(false);
    expect(validateSender({ ...sender, frameId: undefined }, ID, HREF)).toBe(false);
    expect(validateSender({ id: ID, url: HREF, frameId: 0 }, ID, HREF)).toBe(false);
  });

  it("rejects userinfo, a different port, a query difference and a null tab", () => {
    const u = (url: string) => ({ ...sender, url });
    expect(validateSender(u("https://github.com@evil.example/o/r/blob/main/src/a.ts"), ID, HREF)).toBe(false);
    expect(
      validateSender(
        u("https://github.com:8443/o/r/blob/main/src/a.ts"),
        ID,
        "https://github.com:8443/o/r/blob/main/src/a.ts",
      ),
    ).toBe(false);
    expect(validateSender(u(`${HREF}?plain=1`), ID, HREF)).toBe(false);
    expect(validateSender({ ...sender, tab: undefined }, ID, HREF)).toBe(false);
  });

  it("rejects a request that names a different page than the sender is on, or a non-github sender", () => {
    expect(validateSender(sender, ID, "https://github.com/o/r/blob/main/src/b.ts")).toBe(false);
    expect(validateSender(sender, ID, "https://github.com/x/y/blob/main/src/a.ts")).toBe(false);
    expect(
      validateSender(
        { ...sender, url: "https://evil.example/o/r/blob/main/src/a.ts" },
        ID,
        "https://evil.example/o/r/blob/main/src/a.ts",
      ),
    ).toBe(false);
    expect(validateSender({ ...sender, url: undefined }, ID, HREF)).toBe(false);
    expect(validateSender({ ...sender, url: "not a url" }, ID, HREF)).toBe(false);
  });
});

describe("parseShardRequest", () => {
  it("accepts exactly {kind: shard, href} and returns the route; the defShard parser refuses it and vice versa", () => {
    const parsed = parseShardRequest({ kind: "shard", href: HREF });
    expect(parsed?.request).toEqual({ kind: "shard", href: HREF });
    expect(parsed?.route.owner).toBe("o");
    expect(parseRequest({ kind: "shard", href: HREF })).toBeNull();
    expect(parseShardRequest({ kind: "defShard", href: HREF })).toBeNull();
  });

  it("rejects extra fields, wrong types, foreign or non-blob URLs and oversized hrefs", () => {
    for (const extra of ["sha", "key", "path", "analyzer", "__proto__"]) {
      expect(parseShardRequest(JSON.parse(`{"kind":"shard","href":"${HREF}","${extra}":"x"}`))).toBeNull();
    }
    for (const bad of [
      null,
      undefined,
      1,
      "x",
      [],
      [HREF],
      { kind: "shard" },
      { href: HREF },
      { kind: "shard", href: 3 },
    ]) {
      expect(parseShardRequest(bad)).toBeNull();
    }
    expect(parseShardRequest({ kind: "shard", href: "https://evil.example/o/r/blob/main/a.ts" })).toBeNull();
    expect(parseShardRequest({ kind: "shard", href: "https://github.com/o/r/tree/main" })).toBeNull();
    expect(parseShardRequest({ kind: "shard", href: `${HREF}?${"a".repeat(3000)}` })).toBeNull();
  });

  it("accepts the optional observed hint only as a 40 lower-case hex SHA and echoes it on the request", () => {
    const parsed = parseShardRequest({ kind: "shard", href: HREF, observed: SHA });
    expect(parsed?.request).toEqual({ kind: "shard", href: HREF, observed: SHA });
    expect(parsed?.route.owner).toBe("o");
    expect(parseShardRequest({ kind: "shard", href: HREF })?.request).toEqual({ kind: "shard", href: HREF });
  });

  it("treats a present but malformed observed hint as unparseable, never as a missing hint", () => {
    for (const observed of [
      "",
      SHA.slice(1),
      `${SHA}0`,
      SHA.toUpperCase(),
      ` ${SHA}`,
      `${SHA}\n`,
      `${SHA.slice(0, 39)}g`,
      "main",
      1,
      null,
      undefined,
      true,
      [SHA],
      { sha: SHA },
    ]) {
      expect(parseShardRequest({ kind: "shard", href: HREF, observed })).toBeNull();
    }
  });

  it("keeps the key set exact with the hint: no extra key, no hint without an href, no hint on defShard", () => {
    for (const extra of ["sha", "key", "path", "analyzer", "__proto__"]) {
      const text = `{"kind":"shard","href":"${HREF}","observed":"${SHA}","${extra}":"x"}`;
      expect(parseShardRequest(JSON.parse(text))).toBeNull();
    }
    expect(parseShardRequest({ kind: "shard", observed: SHA })).toBeNull();
    expect(parseShardRequest({ kind: "shard", href: 3, observed: SHA })).toBeNull();
    expect(parseRequest({ kind: "defShard", href: HREF, observed: SHA })).toBeNull();
    expect(parseRequest({ kind: "defShard", href: HREF })?.request).toEqual({ kind: "defShard", href: HREF });
  });

  it("isShardQuery routes by kind alone, so a malformed shard request is still answered by the shard handler", () => {
    expect(isShardQuery({ kind: "shard" })).toBe(true);
    expect(isShardQuery({ kind: "shard", href: HREF })).toBe(true);
    for (const other of [null, undefined, "shard", [], { kind: "defShard", href: HREF }, {}]) {
      expect(isShardQuery(other)).toBe(false);
    }
  });
});

describe("parseShardReply and decodeShardData", () => {
  const data = btoa("abc");
  const indexed = { ok: true, status: "indexed", sha: SHA, path: "src/a.ts", size: 3, data };

  it("accepts exactly the three documented reply shapes", () => {
    expect(parseShardReply(indexed)).toEqual(indexed);
    expect(parseShardReply({ ok: true, status: "unindexed" })).toEqual({ ok: true, status: "unindexed" });
    const reasons = [
      "bad-href",
      "forbidden",
      "identity-unverifiable",
      "stale",
      "unsupported-language",
      "too-large",
      "rate-limited",
      "too-many-requests",
      "unavailable",
    ];
    for (const reason of reasons) {
      expect(parseShardReply({ ok: false, reason })).toEqual({ ok: false, reason });
    }
  });

  it("rejects extra fields, unknown reasons and statuses, and malformed indexed replies", () => {
    for (const bad of [
      null,
      "x",
      [],
      {},
      { ok: true },
      { ok: true, status: "other" },
      { ok: true, status: "unindexed", path: "a.ts" },
      { ok: false },
      { ok: false, reason: "nope" },
      { ok: false, reason: "unavailable", detail: "https://github.com/o/r" },
      { ...indexed, extra: 1 },
      { ...indexed, path: "" },
      { ok: true, status: "indexed", path: "src/a.ts", size: 3, data },
      { ...indexed, sha: undefined },
      { ...indexed, sha: SHA.toUpperCase() },
      { ...indexed, sha: SHA.slice(1) },
      { ...indexed, sha: `${SHA}0` },
      { ...indexed, sha: "" },
      { ...indexed, sha: 1 },
      { ...indexed, sha: null },
      { ...indexed, path: 1 },
      { ...indexed, size: -1 },
      { ...indexed, size: 1.5 },
      { ...indexed, size: MAX_SHARD_BYTES + 1 },
      { ...indexed, data: [1, 2, 3] },
      { ...indexed, data: "A".repeat(2_796_204 + 1) },
      { ok: "yes", status: "unindexed" },
    ]) {
      expect(parseShardReply(bad)).toBeNull();
    }
  });

  it("bounds the replied path: at most 4096 units, no control characters, no DEL", () => {
    expect(parseShardReply({ ...indexed, path: "a".repeat(4096) })).not.toBeNull();
    for (const path of ["a".repeat(4097), "a\nb", "a\u0000b", "a\u007fb", "\tx"]) {
      expect(parseShardReply({ ...indexed, path })).toBeNull();
    }
  });

  it("accepts data up to the base64 length of the size cap and no further", () => {
    expect(parseShardReply({ ...indexed, data: "A".repeat(2_796_204) })).not.toBeNull();
  });

  it("decodes the base64 data to exactly size bytes and refuses a length mismatch or invalid base64", () => {
    const reply = parseShardReply(indexed);
    if (reply === null || !reply.ok || reply.status !== "indexed") throw new Error("setup");
    expect(Array.from(decodeShardData(reply) ?? [])).toEqual([97, 98, 99]);
    expect(decodeShardData({ ...reply, size: 4 })).toBeNull();
    expect(decodeShardData({ ...reply, data: "***" })).toBeNull();
  });
});
