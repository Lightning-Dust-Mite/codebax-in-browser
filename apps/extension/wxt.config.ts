import { defineConfig } from "wxt";

export default defineConfig({
  // Vite's modulepreload polyfill injects a `fetch` into every HTML entry chunk. The offscreen document must contain no network API
  // (lintOffscreen), and Chromium 100+ supports modulepreload natively, so the polyfill is off.
  vite: () => ({ build: { modulePreload: { polyfill: false } } }),
  manifest: {
    name: "Codebax in Browser",
    description:
      "IDE-grade navigation. Without the IDE footprint. Local-first Python/TypeScript code navigation on GitHub.",
    // Founder decision 2026-12-03 (ADR-0002): exactly `offscreen` and codeload.github.com, nothing broader. The gates in
    // src/gates/manifest-lint.ts fail the build on anything else. No web_accessible_resources, no scripting, no <all_urls>.
    permissions: ["offscreen"],
    host_permissions: ["https://codeload.github.com/*"],
  },
});
