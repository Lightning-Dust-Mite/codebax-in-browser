import { watchRoute } from "../src/routeWatch";

// Dormant bootstrap (ADR-0002 decision 1): on anything but a supported file view it does nothing, makes no requests and
// loads no analyzer. Later tasks add a lazy chunk loaded on first modifier/hover intent.
export default defineContentScript({
  matches: ["https://github.com/*"],
  runAt: "document_idle",
  // WXT would otherwise window.postMessage the extension id on every github.com load (page-visible fingerprint, threat T11).
  // Accepted residual: WXT still dispatches a document CustomEvent whose name embeds the runtime id; it has no opt-out.
  noScriptStartedPostMessage: true,
  main() {
    // Soft navigations (GitHub does not reload the page) are noticed through the Navigation API only: no polling, no timers.
    // Later tasks load the lazy chunk from the callback, on first modifier/hover intent and only for a supported route.
    const nav = (window as unknown as { navigation?: Parameters<typeof watchRoute>[0] }).navigation;
    watchRoute(
      nav,
      () => location.href,
      () => undefined,
    );
  },
});
