// Options-page Cloud sign-in channel, wire shape (CIB-228). Pure and import-free, like jobWire.ts: the options page and the worker both load it.
// Three strictly parsed requests and one reply shape. A reply carries a state word and, while a sign-in is pending, the short code and the
// approval address to show; it never carries the session token, the device code or the verifier, and the strict reply parser enforces that by key set.

export const CLOUD_STATES = [
  "off",
  "signed-out",
  "pending",
  "signed-in",
  "denied",
  "expired",
  "try-later",
  "error",
] as const;
export type CloudState = (typeof CLOUD_STATES)[number];
export type CloudRequestKind = "cloudSignIn" | "cloudCheck" | "cloudSignOut";
export type CloudRequest = { kind: CloudRequestKind; v: 1 };
export type CloudReply =
  | { ok: true; v: 1; state: Exclude<CloudState, "pending"> }
  | { ok: true; v: 1; state: "pending"; userCode: string; verifyUrl: string; expiresAtSec: number }
  | { ok: false; reason: "forbidden" | "bad-request" };

const KINDS: readonly string[] = ["cloudSignIn", "cloudCheck", "cloudSignOut"];
const USER_CODE = /^[A-Za-z0-9-]{1,16}$/;
const MAX_URL = 2048;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** True when the message names one of this channel's kinds (so the worker routes it here even when it is malformed). */
export const isCloudMessage = (x: unknown): boolean =>
  isObject(x) && typeof x["kind"] === "string" && KINDS.includes(x["kind"]);

/** Accept exactly `{kind, v: 1}`; anything else (extra key, other `v`, other kind) is null. */
export function parseCloudRequest(x: unknown): CloudRequest | null {
  if (!isObject(x) || Object.keys(x).length !== 2 || x["v"] !== 1) return null;
  const kind = x["kind"];
  return kind === "cloudSignIn" || kind === "cloudCheck" || kind === "cloudSignOut" ? { kind, v: 1 } : null;
}

/** Strict check of a reply: exact key set per shape, the approval address is an https URL, the three pending fields travel together. */
export function parseCloudReply(x: unknown): CloudReply | null {
  if (!isObject(x)) return null;
  const keys = Object.keys(x);
  if (x["ok"] === false)
    return keys.length === 2 && (x["reason"] === "forbidden" || x["reason"] === "bad-request")
      ? { ok: false, reason: x["reason"] }
      : null;
  const { state, userCode, verifyUrl, expiresAtSec } = x;
  if (
    x["ok"] !== true ||
    x["v"] !== 1 ||
    typeof state !== "string" ||
    !(CLOUD_STATES as readonly string[]).includes(state)
  )
    return null;
  if (state !== "pending")
    return keys.length === 3 ? { ok: true, v: 1, state: state as Exclude<CloudState, "pending"> } : null;
  if (keys.length !== 6 || typeof userCode !== "string" || !USER_CODE.test(userCode)) return null;
  if (typeof verifyUrl !== "string" || verifyUrl.length > MAX_URL || !/^https:\/\/[^\s\\]+$/.test(verifyUrl))
    return null;
  if (typeof expiresAtSec !== "number" || !Number.isSafeInteger(expiresAtSec) || expiresAtSec < 0) return null;
  return { ok: true, v: 1, state: "pending", userCode, verifyUrl, expiresAtSec };
}
