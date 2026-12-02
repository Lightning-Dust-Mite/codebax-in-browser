import { describe, expect, it } from "vitest";
import { parseRequest, validateSender } from "./messages";

const HREF = "https://github.com/o/r/blob/main/src/a.ts";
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
