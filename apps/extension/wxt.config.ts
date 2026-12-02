import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "Codebax in Browser",
    description:
      "IDE-grade navigation. Without the IDE footprint. Local-first Python/TypeScript code navigation on GitHub.",
    permissions: [],
    // No host_permissions and no web_accessible_resources yet: the content-script match is the only host access.
  },
});
