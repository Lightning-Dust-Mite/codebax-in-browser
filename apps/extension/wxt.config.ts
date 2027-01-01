import { defineConfig } from "wxt";
import { manifestFor } from "./scripts/manifestFor.ts";
import { offscreenLibsPlugin } from "./scripts/offscreenLibs.ts";
import { PUT_PHASE_HOOK_DEFINE, putPhaseHookFlagFromEnv } from "./scripts/putPhaseHookFlag.ts";
import { PY_FLAG_DEFINE, pyAnalysisFlagFromEnv, pyFlagReportPlugin } from "./scripts/pyFlag.ts";
import {
  SERVE_PARTIAL_DEFINE,
  servePartialFlagFromEnv,
  servePartialFlagReportPlugin,
} from "./scripts/servePartialFlag.ts";
import { reportDirName, type TargetBrowser } from "./scripts/targetBrowser.ts";
import { typescriptSourceReportPlugin } from "./scripts/typescriptSourceReport.ts";
import { BUILD_REVISION_DEFINE, buildRevisionFromEnv } from "./src/gates/buildRevision.ts";
import { cloudApiOriginFromEnv, cloudOptionalHostPattern } from "./src/gates/cloudApiOrigin.ts";
import { extensionPagesCspFor } from "./src/gates/extensionPagesCsp.ts";

// The Chromium manifest, exactly as it was when `manifest` was a plain object. CIB-152 A4: `chrome` and `edge` return it unchanged
// (scripts/manifestFor.ts); `firefox` derives the Firefox profile from it; any other browser throws.
// Cloud (ADR-0025, founder decision FOUNDER-20261231-R1047-FOLLOWUP-01 Option A): one deployment-supplied https origin, build time only. Unset
// means Cloud off and a manifest byte-identical to a build without this code; set adds that origin to connect-src and
// `optional_host_permissions` (runtime-requested, never `host_permissions`). An invalid value throws, so the build fails.
const CLOUD_ORIGIN = cloudApiOriginFromEnv(process.env);

// CIB-45: the evaluation build's revision (12 hex), build time only. Unset means null: nothing is rendered and every built file is byte-identical
// to a build without this code. An invalid value throws, so the build fails.
const BUILD_REVISION = buildRevisionFromEnv(process.env);

const CHROMIUM_MANIFEST = {
  name: "RefWing",
  description:
    "IDE-grade navigation. Without the IDE footprint. Local-first Python/TypeScript code navigation on GitHub.",
  // Founder decision 2026-12-03 (ADR-0002): exactly `offscreen` and codeload.github.com, nothing broader. The gates in
  // src/gates/manifest-lint.ts fail the build on anything else. No scripting, no <all_urls>.
  permissions: ["offscreen"],
  host_permissions: ["https://codeload.github.com/*"],
  ...(CLOUD_ORIGIN === null ? {} : { optional_host_permissions: [cloudOptionalHostPattern(CLOUD_ORIGIN)] }),
  // CIB-29 E2: a browser-enforced egress allowlist for every extension page and worker (service worker, offscreen document, the Python
  // worker), exactly the string of src/gates/extensionPagesCsp.ts. It is NOT zero network and no containment claim (see that file). The
  // lint requires exact equality in the build. `wxt dev` (command "serve") is the only case WXT rewrites it: it adds the dev server origin
  // to script-src and a `sandbox` policy, so a dev manifest is not the production manifest and is never checked by check-built.
  content_security_policy: { extension_pages: extensionPagesCspFor(CLOUD_ORIGIN) },
  // ADR-0009 (founder packet B2): the only web-accessible file is the lazy chunk, built from entrypoints/lazy.ts. It is loaded
  // by the content script's import(browser.runtime.getURL("/lazy.js")) after the first user intent. Exactly this entry: WXT adds
  // no WAR of its own for an unlisted script (only for cssInjectionMode "ui"), and it passes a user MV3 entry through unchanged.
  // `use_dynamic_url` is spelled out because WXT sets it only on the entries it generates itself.
  web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
};

export default defineConfig({
  // Vite's modulepreload polyfill injects a `fetch` into every HTML entry chunk. The offscreen document must contain no network API
  // (lintOffscreen), and Chromium 100+ supports modulepreload natively, so the polyfill is off.
  // The offscreen document's TypeScript lib files are packed into its bundle by a build plugin (scripts/offscreenLibs.ts): no network.
  // scripts/typescriptSourceReport.ts records the sha256 of the compiler source each chunk bundled (`.output-report/`, outside the extension);
  // check-built binds the offscreen lint's compiler exemptions to it.
  // CIB-97: the Tier A partial-serving switch (scripts/servePartialFlag.ts) is defined the same way, default OFF.
  // CIB-26: the Python routing flag is computed here from the build environment (before copyPyEngine runs) and defined into every bundle.
  vite: ({ browser }) => {
    const reportDir = reportDirName(browser as TargetBrowser);
    const pyFlag = pyAnalysisFlagFromEnv(process.env);
    const servePartial = servePartialFlagFromEnv(process.env);
    return {
      build: { modulePreload: { polyfill: false } },
      define: {
        [PY_FLAG_DEFINE]: JSON.stringify(pyFlag),
        [SERVE_PARTIAL_DEFINE]: JSON.stringify(servePartial),
        [PUT_PHASE_HOOK_DEFINE]: JSON.stringify(putPhaseHookFlagFromEnv(process.env)),
        // CIB-228: the one optional host pattern for the options page's Cloud opt-in, or null (Cloud off: nothing is mounted).
        __CODEBAX_CLOUD_HOST_PATTERN__: JSON.stringify(
          CLOUD_ORIGIN === null ? null : cloudOptionalHostPattern(CLOUD_ORIGIN),
        ),
        [BUILD_REVISION_DEFINE]: JSON.stringify(BUILD_REVISION),
      },
      plugins: [
        offscreenLibsPlugin(),
        typescriptSourceReportPlugin(reportDir),
        pyFlagReportPlugin(pyFlag, reportDir),
        servePartialFlagReportPlugin(servePartial, reportDir),
      ],
    };
  },
  // ADR-0011 (CIB-33): the options page is built in its own pass. WXT builds all HTML pages in one Rollup run and splits any module two
  // pages share into a chunk, which would give the offscreen document an import (its lint forbids any). Alone, the page is one file.
  hooks: {
    // CIB-152: Firefox has no `offscreen` API (Bugzilla 1807830), so its build carries no offscreen document; the Firefox gate profile
    // requires its absence. Chromium targets are untouched. The Worker analyzer host entry for Firefox is a later step (B2).
    "entrypoints:resolved": (wxt, entrypoints) => {
      if (wxt.config.browser !== "firefox") return;
      for (let i = entrypoints.length - 1; i >= 0; i--)
        if (entrypoints[i]?.name === "offscreen") entrypoints.splice(i, 1);
    },
    "entrypoints:grouped": (_wxt, groups) => {
      const at = groups.findIndex((g) => Array.isArray(g) && g.some((e) => e.name === "options"));
      const group = groups[at];
      if (at >= 0 && Array.isArray(group) && group.length > 1)
        groups.splice(
          at,
          1,
          group.filter((e) => e.name !== "options"),
          group.filter((e) => e.name === "options"),
        );
    },
  },
  manifest: ({ browser }) => manifestFor(browser, CHROMIUM_MANIFEST),
});
