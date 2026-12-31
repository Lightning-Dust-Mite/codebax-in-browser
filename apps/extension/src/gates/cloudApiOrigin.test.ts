import { describe, expect, it } from "vitest";
import { cloudConnectSrc, cloudOptionalHostPattern, parseCloudApiOrigin } from "./cloudApiOrigin.ts";

const refused = (raw: string | undefined) => {
  const r = parseCloudApiOrigin(raw);
  expect(r.ok, `expected refusal of ${JSON.stringify(raw)}`).toBe(false);
};

describe("parseCloudApiOrigin", () => {
  it("treats undefined and empty as Cloud off", () => {
    expect(parseCloudApiOrigin(undefined)).toEqual({ ok: true, origin: null });
    expect(parseCloudApiOrigin("")).toEqual({ ok: true, origin: null });
  });

  it.each(["https://api.example.test", "https://a.b.example.com", "https://my-api.example.io"])(
    "accepts %s unchanged",
    (o) => {
      expect(parseCloudApiOrigin(o)).toEqual({ ok: true, origin: o });
    },
  );

  it.each([
    ["http scheme", "http://api.example.test"],
    ["no scheme", "api.example.test"],
    ["wildcard subdomain", "https://*.example.com"],
    ["wildcard tld", "https://example.*"],
    ["bare wildcard", "*"],
    ["trailing slash", "https://api.example.test/"],
    ["path", "https://api.example.test/v1"],
    ["query", "https://api.example.test?x=1"],
    ["fragment", "https://api.example.test#x"],
    ["userinfo", "https://user@api.example.test"],
    ["userinfo with password", "https://user:pw@api.example.test"],
    ["port", "https://api.example.test:8443"],
    ["IPv4", "https://203.0.113.7"],
    ["IPv4 decimal", "https://3405803783"],
    ["IPv4 hex", "https://0x7f.0x0.0x0.0x1"],
    ["IPv6", "https://[2001:db8::1]"],
    ["localhost", "https://localhost"],
    ["single label", "https://intranet"],
    ["uppercase host", "https://API.example.test"],
    ["uppercase scheme", "HTTPS://api.example.test"],
    ["leading space", " https://api.example.test"],
    ["trailing space", "https://api.example.test "],
    ["inner space", "https://api .example.test"],
    ["non-ASCII", "https://ápi.example.test"],
    ["leading hyphen label", "https://-api.example.test"],
    ["trailing hyphen label", "https://api-.example.test"],
    ["empty label", "https://api..example.test"],
    ["trailing dot", "https://api.example.test."],
    ["scheme only", "https://"],
    ["punycode label", "https://xn--abc.example.com"],
    ["loopback-resolving localhost name", "https://foo.localhost"],
    ["local-only .local", "https://api.local"],
    ["local-only .internal", "https://api.internal"],
    ["local-only .localdomain", "https://host.localdomain"],
    ["local-only .lan", "https://api.lan"],
    ["ftp", "ftp://api.example.test"],
  ])("refuses %s", (_name, raw) => {
    refused(raw);
  });

  it("refuses a host longer than 253 characters", () => {
    const label = "a".repeat(60);
    refused(`https://${[label, label, label, label, label].join(".")}.com`);
  });

  it("round-trips into the CSP token and the optional host pattern", () => {
    const r = parseCloudApiOrigin("https://api.example.test");
    if (!r.ok || r.origin === null) throw new Error("expected a parsed origin");
    expect(cloudConnectSrc(r.origin)).toBe("https://api.example.test");
    expect(cloudOptionalHostPattern(r.origin)).toBe("https://api.example.test/*");
  });
});
