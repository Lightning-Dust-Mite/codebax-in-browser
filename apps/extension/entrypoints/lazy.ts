import { bootChunk } from "../src/lazy/boot";
import { composeAll } from "../src/lazy/controller";

// The lazy chunk (ADR-0009): built as its own file, lazy.js, and the only web-accessible resource. The content script loads it with
// import(browser.runtime.getURL("/lazy.js")) after the first user intent, so its bytes are not fetched or parsed on page load.
// WXT emits it as a self-contained IIFE with no exports, so it must start itself: bootChunk() runs when the file is evaluated.
// It must not import() anything or share a chunk (check-built fails on that) and holds no secrets: any github.com script that
// learns the URL can read it.
export default defineUnlistedScript(() => {
  bootChunk();
  // DRAFT MEASUREMENT ONLY: inert stubs, no real messaging or navigation.
  const stub = { sendMessage: () => Promise.reject(new Error("contained")) };
  composeAll({ doc: document, getHref: () => document.URL, port: stub, isMac: false, sink: () => {}, refresh: () => {} });
});
