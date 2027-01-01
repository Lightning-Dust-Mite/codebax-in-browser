import { describe, expect, it } from "vitest";
import { CLOUD_STATES, isCloudMessage, parseCloudReply, parseCloudRequest, parseSessionBody } from "./cloudWire";

const PENDING = {
  ok: true,
  v: 1,
  state: "pending",
  userCode: "ABCD2345",
  verifyUrl: "https://api.example.test/auth/device",
  expiresAtSec: 1_800_000_300,
};

describe("parseCloudRequest", () => {
  it.each(["cloudSignIn", "cloudCheck", "cloudSignOut"])("accepts exactly {kind: %s, v: 1}", (kind) => {
    expect(parseCloudRequest({ kind, v: 1 })).toEqual({ kind, v: 1 });
  });

  it.each([
    ["an extra key", { kind: "cloudCheck", v: 1, token: "x" }],
    ["another version", { kind: "cloudCheck", v: 2 }],
    ["another kind", { kind: "optionsJob", v: 1 }],
    ["no version", { kind: "cloudCheck" }],
    ["an array", ["cloudCheck", 1]],
    ["null", null],
    ["a string", "cloudCheck"],
  ])("rejects %s", (_n, x) => {
    expect(parseCloudRequest(x)).toBeNull();
  });
});

describe("isCloudMessage", () => {
  it("routes a malformed message that names a cloud kind, and nothing else", () => {
    expect(isCloudMessage({ kind: "cloudSignIn", extra: 1 })).toBe(true);
    expect(isCloudMessage({ kind: "optionsJob", v: 1 })).toBe(false);
    expect(isCloudMessage("cloudSignIn")).toBe(false);
  });
});

describe("parseCloudReply", () => {
  it.each(CLOUD_STATES.filter((s) => s !== "pending"))("accepts the bare state %s", (state) => {
    expect(parseCloudReply({ ok: true, v: 1, state })).toEqual({ ok: true, v: 1, state });
  });

  it("accepts a pending reply with all three fields and the failure replies", () => {
    expect(parseCloudReply(PENDING)).toEqual(PENDING);
    expect(parseCloudReply({ ok: false, reason: "forbidden" })).toEqual({ ok: false, reason: "forbidden" });
  });

  it.each([
    ["a token next to a state", { ok: true, v: 1, state: "signed-in", sessionToken: "cbxs_x" }],
    ["a device code on a pending reply", { ...PENDING, deviceCode: "d" }],
    ["a verifier on a pending reply", { ...PENDING, verifier: "v" }],
    ["pending fields on another state", { ...PENDING, state: "signed-in" }],
    [
      "a pending reply without the approval address",
      { ok: true, v: 1, state: "pending", userCode: "ABCD2345", expiresAtSec: 1 },
    ],
    ["an unknown state", { ok: true, v: 1, state: "maybe" }],
    ["a relative approval address", { ...PENDING, verifyUrl: "/auth/device" }],
    ["a protocol-relative approval address", { ...PENDING, verifyUrl: "//evil.example.test" }],
    ["a javascript: approval address", { ...PENDING, verifyUrl: "javascript:alert(1)" }],
    ["a markup user code", { ...PENDING, userCode: "<b>x</b>" }],
    ["a fractional expiry", { ...PENDING, expiresAtSec: 1.5 }],
    ["an unknown failure reason", { ok: false, reason: "nope" }],
    ["a failure reply with extra data", { ok: false, reason: "forbidden", state: "off" }],
    ["another version", { ok: true, v: 2, state: "off" }],
  ])("rejects %s", (_n, x) => {
    expect(parseCloudReply(x)).toBeNull();
  });
});

const SESSION = {
  ok: true,
  v: 1,
  state: "session",
  expiresAtSec: 1_800_086_400,
  workspaces: [{ id: "ws_1", kind: "personal" }],
};

describe("the cloudSession request", () => {
  it("is accepted as exactly {kind, v: 1} and routed to the Cloud channel", () => {
    expect(parseCloudRequest({ kind: "cloudSession", v: 1 })).toEqual({ kind: "cloudSession", v: 1 });
    expect(parseCloudRequest({ kind: "cloudSession", v: 1, token: "x" })).toBeNull();
    expect(isCloudMessage({ kind: "cloudSession", extra: 1 })).toBe(true);
  });
});

describe("parseCloudReply: session", () => {
  it("accepts the exact session shape, with an empty workspace list too", () => {
    expect(parseCloudReply(SESSION)).toEqual(SESSION);
    expect(parseCloudReply({ ...SESSION, workspaces: [] })).toEqual({ ...SESSION, workspaces: [] });
  });

  it.each([
    ["an extra key on the reply", { ...SESSION, sessionToken: "cbxs_x" }],
    ["an extra key on a workspace", { ...SESSION, workspaces: [{ id: "ws_1", kind: "personal", role: "owner" }] }],
    ["a fractional expiry", { ...SESSION, expiresAtSec: 1.5 }],
    ["a string expiry", { ...SESSION, expiresAtSec: "1800086400" }],
    ["a negative expiry", { ...SESSION, expiresAtSec: -1 }],
    ["no workspace list", { ok: true, v: 1, state: "session", expiresAtSec: 1_800_086_400 }],
    ["a workspace list that is not an array", { ...SESSION, workspaces: { id: "ws_1" } }],
    [
      "too many workspaces",
      { ...SESSION, workspaces: Array.from({ length: 21 }, (_, i) => ({ id: `ws_${i}`, kind: "team" })) },
    ],
    ["a markup id", { ...SESSION, workspaces: [{ id: "<img src=x>", kind: "team" }] }],
    ["a markup kind", { ...SESSION, workspaces: [{ id: "ws_1", kind: "<b>team</b>" }] }],
    ["an overlong id", { ...SESSION, workspaces: [{ id: "a".repeat(65), kind: "team" }] }],
    ["a non-string id", { ...SESSION, workspaces: [{ id: 7, kind: "team" }] }],
  ])("rejects %s", (_n, x) => {
    expect(parseCloudReply(x)).toBeNull();
  });
});

describe("parseSessionBody", () => {
  it("keeps only the two wire fields of a valid server body", () => {
    expect(
      parseSessionBody({ userId: "u1", expiresAtSec: 1_800_086_400, workspaces: [{ id: "ws_1", kind: "team" }] }),
    ).toEqual({
      expiresAtSec: 1_800_086_400,
      workspaces: [{ id: "ws_1", kind: "team" }],
    });
  });

  it.each([
    ["undefined", undefined],
    ["a missing userId", { expiresAtSec: 1_800_086_400, workspaces: [] }],
    ["an extra top-level key", { userId: "u1", expiresAtSec: 1_800_086_400, workspaces: [], token: "x" }],
    ["a fractional expiry", { userId: "u1", expiresAtSec: 1.5, workspaces: [] }],
    [
      "a hostile workspace id",
      { userId: "u1", expiresAtSec: 1_800_086_400, workspaces: [{ id: "a b", kind: "team" }] },
    ],
    [
      "an extra workspace key",
      { userId: "u1", expiresAtSec: 1_800_086_400, workspaces: [{ id: "a", kind: "team", x: 1 }] },
    ],
  ])("rejects %s", (_n, body) => {
    expect(parseSessionBody(body)).toBeNull();
  });
});
