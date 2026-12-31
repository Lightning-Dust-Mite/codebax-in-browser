// CIB-152 (A4): the manifest as a function of the WXT target browser (wxt.config.ts: `manifest: ({browser}) => manifestFor(browser, ...)`).
// `chrome` and `edge` return the Chromium manifest passed in, untouched (the build output is byte-identical to before this function
// existed). `firefox` derives the Firefox MV3 profile from it. Any other browser throws, so no artifact for an unprofiled browser can
// appear by accident. These values are written independently of src/gates/manifest-lint.ts: the gates check them, they do not derive
// from them.

/**
 * Firefox add-on identity. PLACEHOLDER, NOT a founder decision: the real id, the minimum Firefox version and the AMO data-collection
 * declaration are open decisions (ADR-0008 section 11). `.invalid` can never be a real mail domain, so this id cannot be mistaken for a
 * shipped identity. 147 is the first Firefox with the Navigation API (ADR-0008 C8); the Firefox gate profile accepts any major >= 147.
 */
export const FIREFOX_GECKO_ID = "codebax-in-browser@codebax.invalid";
export const FIREFOX_STRICT_MIN_VERSION = "147.0";

export function manifestFor(browser: string, chromium: Record<string, unknown>): Record<string, unknown> {
  switch (browser) {
    case "chrome":
    case "edge":
      return chromium;
    case "firefox":
      return {
        name: chromium["name"],
        description: chromium["description"],
        // Firefox has no `offscreen` API (Bugzilla 1807830, WONTFIX): the analyzer host is a Worker spawned by the event page, and
        // no permission is needed for it.
        permissions: [],
        host_permissions: chromium["host_permissions"],
        // Present only when the build supplied a Cloud API origin; absent otherwise, so Firefox with Cloud off is unchanged.
        ...(chromium["optional_host_permissions"] === undefined
          ? {}
          : { optional_host_permissions: chromium["optional_host_permissions"] }),
        content_security_policy: chromium["content_security_policy"],
        // `use_dynamic_url` is a Chromium feature (ADR-0008 F7): Firefox WAR URLs are already per-install random UUIDs.
        web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"] }],
        browser_specific_settings: {
          gecko: {
            id: FIREFOX_GECKO_ID,
            strict_min_version: FIREFOX_STRICT_MIN_VERSION,
            data_collection_permissions: { required: ["none"] },
          },
        },
      };
    default:
      throw new Error(`no manifest profile for browser ${JSON.stringify(browser)} (known: chrome, edge, firefox)`);
  }
}
