import type * as Preset from "@docusaurus/preset-classic";
import type { Config } from "@docusaurus/types";

// CIB-84, ADR-0015. Static output only. No analytics, no search service, no remote scripts, nothing deployed.
// `url` is a reserved placeholder host: hosting is deferred (ADR-0015 section 7) and no deployment exists.
const config: Config = {
  title: "codebax-in-browser",
  tagline: "Local-first go to definition and find usages for TypeScript on GitHub. Developer Preview.",
  url: "https://codebax.invalid",
  baseUrl: "/",
  favicon: "img/favicon.svg",
  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",
  onDuplicateRoutes: "throw",
  markdown: {
    format: "detect",
    hooks: { onBrokenMarkdownLinks: "throw" },
  },
  i18n: { defaultLocale: "en", locales: ["en"] },
  presets: [
    [
      "classic",
      {
        docs: { path: "site-content/docs", sidebarPath: "./sidebars.ts" },
        blog: { path: "site-content/blog", onUntruncatedBlogPosts: "throw" },
        theme: { customCss: "./src/css/custom.css" },
        // gtag, googleTagManager and sitemap are deliberately not configured.
        sitemap: false,
      } satisfies Preset.Options,
    ],
  ],
  themeConfig: {
    colorMode: { defaultMode: "light", respectPrefersColorScheme: true },
    navbar: {
      title: "codebax-in-browser",
      items: [
        { to: "/docs/quick-start", label: "Quick Start", position: "left" },
        { to: "/docs/user-guide/", label: "User Guide", position: "left" },
        { to: "/docs/troubleshooting", label: "Troubleshooting", position: "left" },
        { to: "/docs/security-and-privacy", label: "Security and Privacy", position: "left" },
        { to: "/docs/limitations", label: "Limitations", position: "left" },
        { to: "/docs/feedback", label: "Feedback", position: "left" },
        {
          type: "dropdown",
          label: "More",
          position: "left",
          // The blog route exists but has no navbar entry until a real post exists (the placeholder post says it has not started).
          items: [
            { to: "/docs/evidence/", label: "Evidence" },
            { to: "/docs/adr/", label: "Architecture decisions" },
          ],
        },
        {
          href: "https://github.com/Lightning-Dust-Mite/codebax-in-browser",
          label: "GitHub",
          position: "right",
        },
      ],
    },
    footer: {
      style: "light",
      copyright: "Apache-2.0. Documents are published from this repository by an explicit allowlist (ADR-0015).",
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
