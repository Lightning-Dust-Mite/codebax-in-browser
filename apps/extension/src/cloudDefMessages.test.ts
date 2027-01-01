import { describe, expect, it } from "vitest";
import { CLOUD_POSITION_BASE, isCloudDefQuery, parseCloudDefReply, parseCloudDefRequest } from "./cloudDefMessages";

const SHA = "a".repeat(40);
const HREF = `https://github.com/o/r/blob/${SHA}/src/a.ts`;
const REQ = { kind: "cloudDef", href: HREF, observed: SHA, line: 3, col: 4 };
const REPLY = {
  ok: true,
  status: "cloud",
  sha: SHA,
  path: "src/a.ts",
  target: { path: "src/b.ts", line: 7, column: 2 },
};

describe("position convention", () => {
  // NOT_VERIFIED against the server (its line and column base is undocumented): this is the local definition target's own convention,
  // a 1-based line and a 0-based UTF-16 column (definitionController.ts accepts token.line >= 1 and token.start >= 0).
  it("is the convention the local definition target uses", () => {
    expect(CLOUD_POSITION_BASE).toEqual({ line: 1, column: 0 });
  });
});

describe("parseCloudDefRequest", () => {
  it("accepts exactly {kind, href, observed, line, col}", () => {
    expect(isCloudDefQuery(REQ)).toBe(true);
    expect(parseCloudDefRequest(REQ)?.request).toEqual(REQ);
  });

  it.each([
    ["an extra key", { ...REQ, path: "x" }],
    ["a missing observed hint", { kind: "cloudDef", href: HREF, line: 3, col: 4 }],
    ["a malformed observed hint", { ...REQ, observed: "ABC" }],
    ["a line below the base", { ...REQ, line: 0 }],
    ["a negative column", { ...REQ, col: -1 }],
    ["a fractional line", { ...REQ, line: 1.5 }],
    ["a huge column", { ...REQ, col: 1_000_001 }],
    ["a string line", { ...REQ, line: "3" }],
    ["a non-blob href", { ...REQ, href: "https://github.com/o/r" }],
    ["another kind", { ...REQ, kind: "shard" }],
    ["an array", [REQ]],
  ])("rejects %s", (_n, msg) => {
    expect(parseCloudDefRequest(msg)).toBeNull();
  });

  it("names its kind even when malformed, so the worker routes it", () => {
    expect(isCloudDefQuery({ kind: "cloudDef" })).toBe(true);
    expect(isCloudDefQuery({ kind: "shard" })).toBe(false);
  });
});

describe("parseCloudDefReply (status cloud)", () => {
  it("accepts the exact shape", () => {
    expect(parseCloudDefReply(REPLY)).toEqual(REPLY);
    expect(parseCloudDefReply({ ok: true, status: "unindexed" })).toEqual({ ok: true, status: "unindexed" });
    expect(parseCloudDefReply({ ok: false, reason: "forbidden" })).toEqual({ ok: false, reason: "forbidden" });
  });

  it.each([
    ["an extra key", { ...REPLY, extra: 1 }],
    ["an extra target key", { ...REPLY, target: { ...REPLY.target, sha: SHA } }],
    ["a missing sha", { ok: true, status: "cloud", path: "src/a.ts", target: REPLY.target }],
    ["a bad sha", { ...REPLY, sha: "abc" }],
    ["a control character in the path", { ...REPLY, path: "src/a\n.ts" }],
    ["a control character in the target path", { ...REPLY, target: { ...REPLY.target, path: "a\u0000" } }],
    ["a non-integer line", { ...REPLY, target: { ...REPLY.target, line: 1.5 } }],
    ["a line below the base", { ...REPLY, target: { ...REPLY.target, line: 0 } }],
    ["a negative column", { ...REPLY, target: { ...REPLY.target, column: -1 } }],
    ["a string column", { ...REPLY, target: { ...REPLY.target, column: "2" } }],
    ["a missing target", { ok: true, status: "cloud", sha: SHA, path: "src/a.ts" }],
    ["an unknown status", { ok: true, status: "indexed" }],
    ["an unknown refusal", { ok: false, reason: "teapot" }],
    ["unindexed with a key", { ok: true, status: "unindexed", sha: SHA }],
    ["null", null],
  ])("rejects %s", (_n, reply) => {
    expect(parseCloudDefReply(reply)).toBeNull();
  });
});
