import { describe, expect, it } from "vitest";
import { FIREFOX_GECKO_ID, FIREFOX_STRICT_MIN_VERSION, manifestFor } from "../scripts/manifestFor.ts";
import { EXTENSION_PAGES_CSP } from "../src/gates/extensionPagesCsp.ts";
import config from "../wxt.config.ts";

// The Chromium manifest as it was written in wxt.config.ts before the manifest became a function of the browser (CIB-152 A4).
// Pinned as a literal so the test cannot follow a change of the function; JSON text equality also pins the key order.
const CHROMIUM_BEFORE = {
  name: "Codebax in Browser",
  description:
    "IDE-grade navigation. Without the IDE footprint. Local-first Python/TypeScript code navigation on GitHub.",
  permissions: ["offscreen"],
  host_permissions: ["https://codeload.github.com/*"],
  content_security_policy: { extension_pages: EXTENSION_PAGES_CSP },
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
};

describe("manifestFor (CIB-152 A4)", () => {
  it("returns the Chromium manifest passed in, untouched, for chrome and edge", () => {
    expect(manifestFor("chrome", CHROMIUM_BEFORE)).toBe(CHROMIUM_BEFORE);
    expect(manifestFor("edge", CHROMIUM_BEFORE)).toBe(CHROMIUM_BEFORE);
    expect(JSON.stringify(manifestFor("chrome", CHROMIUM_BEFORE))).toBe(JSON.stringify(CHROMIUM_BEFORE));
    expect(JSON.stringify(manifestFor("edge", CHROMIUM_BEFORE))).toBe(JSON.stringify(CHROMIUM_BEFORE));
  });

  it("returns the Firefox profile: no offscreen, no use_dynamic_url, same hosts and CSP, gecko settings", () => {
    const m = manifestFor("firefox", CHROMIUM_BEFORE) as typeof CHROMIUM_BEFORE & {
      browser_specific_settings: unknown;
    };
    expect(m.permissions).toEqual([]);
    expect(m.host_permissions).toEqual(CHROMIUM_BEFORE.host_permissions);
    expect(m.content_security_policy).toEqual(CHROMIUM_BEFORE.content_security_policy);
    expect(m.web_accessible_resources).toEqual([{ resources: ["lazy.js"], matches: ["https://github.com/*"] }]);
    expect(m.browser_specific_settings).toEqual({
      gecko: {
        id: FIREFOX_GECKO_ID,
        strict_min_version: FIREFOX_STRICT_MIN_VERSION,
        data_collection_permissions: { required: ["none"] },
      },
    });
  });

  it("throws for a browser without a profile", () => {
    for (const b of ["safari", "opera", "", "chrome-mv3"])
      expect(() => manifestFor(b, CHROMIUM_BEFORE)).toThrow(/no manifest profile/);
  });

  it("never leaks Firefox-only keys into the Chromium manifest", () => {
    expect(manifestFor("chrome", CHROMIUM_BEFORE)).not.toHaveProperty("browser_specific_settings");
    expect(manifestFor("chrome", CHROMIUM_BEFORE)).not.toHaveProperty("background");
  });

  // ADR-0008 12.5: the manifest WXT receives for each browser, taken from the real wxt.config.ts, not from a second literal.
  describe("wxt.config.ts manifest function", () => {
    const manifestOf = (browser: string): unknown => {
      const m = config.manifest;
      if (typeof m !== "function") throw new Error("wxt.config.ts manifest must be a function of the browser");
      return (m as (env: { browser: string }) => unknown)({ browser });
    };
    it("is, for chrome and edge, exactly the pre-change Chromium manifest (text and key order)", () => {
      expect(JSON.stringify(manifestOf("chrome"))).toBe(JSON.stringify(CHROMIUM_BEFORE));
      expect(JSON.stringify(manifestOf("edge"))).toBe(JSON.stringify(CHROMIUM_BEFORE));
    });
    it("carries the Firefox profile for firefox and throws for any other browser", () => {
      expect(manifestOf("firefox")).toMatchObject({ permissions: [], browser_specific_settings: { gecko: {} } });
      expect(() => manifestOf("safari")).toThrow(/no manifest profile/);
    });
  });
});
