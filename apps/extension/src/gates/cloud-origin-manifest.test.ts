import { describe, expect, it } from "vitest";
import { manifestFor } from "../../scripts/manifestFor.ts";
import { cloudApiOriginFromEnv, cloudOptionalHostPattern } from "./cloudApiOrigin.ts";
import {
  EXPECTED_CONTENT_SECURITY_POLICY,
  EXTENSION_PAGES_CSP,
  expectedContentSecurityPolicyFor,
  extensionPagesCspFor,
} from "./extensionPagesCsp.ts";
import { lintManifest } from "./manifest-lint.ts";

const ORIGIN = "https://api.example.test";
const BUNDLE =
  'const o={noScriptStartedPostMessage:!0};this.options?.noScriptStartedPostMessage||window.postMessage("x","*");';
const base = {
  manifest_version: 3,
  permissions: ["offscreen"],
  host_permissions: ["https://codeload.github.com/*"],
  content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
  content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY,
};
const withCloud = {
  ...base,
  optional_host_permissions: [cloudOptionalHostPattern(ORIGIN)],
  content_security_policy: expectedContentSecurityPolicyFor(ORIGIN),
};
const lint = (m: unknown, origin: string | null) => lintManifest(m, () => BUNDLE, "chromium", origin).join("\n");

describe("expected manifest with Cloud off", () => {
  it("is today's CSP string and carries no optional_host_permissions", () => {
    expect(extensionPagesCspFor(null)).toBe(EXTENSION_PAGES_CSP);
    expect(expectedContentSecurityPolicyFor(null)).toEqual(EXPECTED_CONTENT_SECURITY_POLICY);
    expect(lint(base, null)).toBe("");
  });

  it("is as strict as before: any optional_host_permissions fails", () => {
    expect(lint({ ...base, optional_host_permissions: [cloudOptionalHostPattern(ORIGIN)] }, null)).toContain(
      "optional_host_permissions not allowed yet",
    );
  });

  it("still rejects an extra connect-src origin", () => {
    const m = { ...base, content_security_policy: expectedContentSecurityPolicyFor(ORIGIN) };
    expect(lint(m, null)).toContain("content_security_policy must be exactly");
  });
});

describe("expected manifest with a Cloud origin", () => {
  it("appends only the origin to connect-src and nothing else", () => {
    expect(extensionPagesCspFor(ORIGIN)).toBe(`${EXTENSION_PAGES_CSP} ${ORIGIN}`);
    expect(extensionPagesCspFor(ORIGIN).startsWith(EXTENSION_PAGES_CSP)).toBe(true);
  });

  it("accepts the exact manifest", () => {
    expect(lint(withCloud, ORIGIN)).toBe("");
  });

  it.each([
    ["the Cloud-off manifest", base],
    [
      "optional permission without the matching connect-src",
      { ...withCloud, content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY },
    ],
    ["connect-src origin without the optional permission", { ...withCloud, optional_host_permissions: undefined }],
    [
      "an extra optional host permission",
      { ...withCloud, optional_host_permissions: [cloudOptionalHostPattern(ORIGIN), "https://other.example.test/*"] },
    ],
    ["a wildcard optional host permission", { ...withCloud, optional_host_permissions: ["https://*.example.test/*"] }],
    ["a different optional origin", { ...withCloud, optional_host_permissions: ["https://other.example.test/*"] }],
    ["an optional permission without the path pattern", { ...withCloud, optional_host_permissions: [ORIGIN] }],
    [
      "a second origin in connect-src",
      {
        ...withCloud,
        content_security_policy: { extension_pages: `${extensionPagesCspFor(ORIGIN)} https://other.example.test` },
      },
    ],
    [
      "a wildcard in connect-src",
      { ...withCloud, content_security_policy: { extension_pages: `${EXTENSION_PAGES_CSP} https://*.example.test` } },
    ],
    [
      "the origin in host_permissions",
      { ...withCloud, host_permissions: ["https://codeload.github.com/*", cloudOptionalHostPattern(ORIGIN)] },
    ],
    ["optional_permissions", { ...withCloud, optional_permissions: ["tabs"] }],
  ])("rejects %s", (_name, manifest) => {
    expect(lint(manifest, ORIGIN)).not.toBe("");
  });
});

describe("build-time value", () => {
  it("reads unset or empty as Cloud off", () => {
    expect(cloudApiOriginFromEnv({})).toBeNull();
    expect(cloudApiOriginFromEnv({ CBX_CLOUD_API_ORIGIN: "" })).toBeNull();
  });

  it("returns a valid origin", () => {
    expect(cloudApiOriginFromEnv({ CBX_CLOUD_API_ORIGIN: ORIGIN })).toBe(ORIGIN);
  });

  it.each(["https://*.example.test", "http://api.example.test", "https://api.example.test/"])(
    "throws naming the variable for %s",
    (raw) => {
      expect(() => cloudApiOriginFromEnv({ CBX_CLOUD_API_ORIGIN: raw })).toThrow(/CBX_CLOUD_API_ORIGIN is invalid/);
    },
  );
});

describe("manifestFor firefox", () => {
  const chromium = {
    name: "n",
    description: "d",
    host_permissions: ["https://codeload.github.com/*"],
    content_security_policy: { extension_pages: "x" },
  };

  it("adds no optional_host_permissions key with Cloud off", () => {
    expect("optional_host_permissions" in manifestFor("firefox", chromium)).toBe(false);
  });

  it("copies optional_host_permissions when the Chromium manifest has them", () => {
    const m = manifestFor("firefox", { ...chromium, optional_host_permissions: [cloudOptionalHostPattern(ORIGIN)] });
    expect(m["optional_host_permissions"]).toEqual([cloudOptionalHostPattern(ORIGIN)]);
    expect(m["host_permissions"]).toEqual(chromium.host_permissions);
  });
});
