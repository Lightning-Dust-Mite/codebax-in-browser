import { describe, expect, it } from "vitest";
import { CLOUD_STATES, isCloudMessage, parseCloudReply, parseCloudRequest } from "./cloudWire";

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
