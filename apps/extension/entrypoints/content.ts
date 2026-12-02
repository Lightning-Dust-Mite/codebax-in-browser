import { parseGithubUrl } from "../src/route";

// Dormant bootstrap (ADR-0002 decision 1): on anything but a supported file view it does nothing, makes no requests and
// loads no analyzer. Later tasks add a lazy chunk loaded on first modifier/hover intent.
export default defineContentScript({
  matches: ["https://github.com/*"],
  runAt: "document_idle",
  // WXT would otherwise window.postMessage the extension id on every github.com load (page-visible fingerprint, threat T11).
  // Accepted residual: WXT still dispatches a document CustomEvent whose name embeds the runtime id; it has no opt-out.
  noScriptStartedPostMessage: true,
  main() {
    if (parseGithubUrl(location.href) === null) return;
  },
});
