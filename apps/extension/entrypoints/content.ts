import { isCodeRegionTarget } from "../src/githubDom";
import { createIntentTrigger } from "../src/intent";
import { watchRoute } from "../src/routeWatch";

// Dormant bootstrap (ADR-0002 decision 1): on anything but a supported file view it does nothing, makes no requests and
// loads no analyzer. On a supported blob route it listens for the first modifier key / pointer over the code lines and then
// loads the lazy chunk once (ADR-0009). The chunk is the separate packaged file lazy.js (entrypoints/lazy.ts), web accessible
// to github.com only, and fetched from the extension package, never the network, by import() in this isolated world. WXT builds
// every entrypoint as its own self-starting IIFE, so lazy.js exports nothing and starts itself when evaluated; a second
// import() of the same URL is a no-op. This is the ONE non-literal import() in shipped code: the boundary scan and the built-bundle
// lint accept exactly `import(browser.runtime.getURL("/lazy.js"))` here and nowhere else. Whether this works in a real browser
// (CSP, use_dynamic_url URL semantics) is NOT_VERIFIED; Firefox and Safari are not claimed.
export default defineContentScript({
  matches: ["https://github.com/*"],
  runAt: "document_idle",
  // WXT would otherwise window.postMessage the extension id on every github.com load (page-visible fingerprint, threat T11).
  // Accepted residual: WXT still dispatches a document CustomEvent whose name embeds the runtime id; it has no opt-out.
  noScriptStartedPostMessage: true,
  main() {
    // MEASUREMENT DRAFT (variant B): the loader the core calls for the advanced half, a second literal import().
    (globalThis as unknown as { __cbxAdvance?: () => unknown }).__cbxAdvance = () =>
      import(/* @vite-ignore */ browser.runtime.getURL("/advanced.js"));
    const trigger = createIntentTrigger({
      target: document,
      isCodeRegion: isCodeRegionTarget,
      // @vite-ignore: the specifier is a runtime URL by design; the bundler must leave it alone.
      loadChunk: () => import(/* @vite-ignore */ browser.runtime.getURL("/lazy.js")),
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
