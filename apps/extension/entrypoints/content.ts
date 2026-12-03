import { isCodeRegionTarget } from "../src/githubDom";
import { createIntentTrigger } from "../src/intent";
import { watchRoute } from "../src/routeWatch";

// Dormant bootstrap (ADR-0002 decision 1): on anything but a supported file view it does nothing, makes no requests and
// loads no analyzer. On a supported blob route it listens for the first modifier key / pointer over the code lines and then
// loads the lazy chunk once. The literal import() below is traceable by the boundary scan; WXT's IIFE content-script build
// inlines it into this file (code runs only inside the `.then`), so the 5 KB bootstrap gate counts the chunk bytes too.
export default defineContentScript({
  matches: ["https://github.com/*"],
  runAt: "document_idle",
  // WXT would otherwise window.postMessage the extension id on every github.com load (page-visible fingerprint, threat T11).
  // Accepted residual: WXT still dispatches a document CustomEvent whose name embeds the runtime id; it has no opt-out.
  noScriptStartedPostMessage: true,
  main() {
    const trigger = createIntentTrigger({
      target: document,
      isCodeRegion: isCodeRegionTarget,
      loadChunk: () => import("../src/lazy/boot").then((m) => m.bootChunk()),
    });
    // Soft navigations (GitHub does not reload the page) are noticed through the Navigation API only: no polling, no timers.
    const nav = (window as unknown as { navigation?: Parameters<typeof watchRoute>[0] }).navigation;
    watchRoute(
      nav,
      () => location.href,
      (route) => trigger.setRoute(route),
    );
  },
});
