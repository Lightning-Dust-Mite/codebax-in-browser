import { defineConfig } from "wxt";

export default defineConfig({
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
