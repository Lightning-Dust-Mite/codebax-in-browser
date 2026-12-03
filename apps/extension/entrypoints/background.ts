import { type ChromeOffscreenLike, chromeOffscreenApi } from "../src/analyzer/offscreenLifecycle";
import { isAnalyzerTraffic } from "../src/analyzer/protocol";
import type { RuntimeLike } from "../src/analyzer/runtimePort";
import { createSwAnalyzer } from "../src/analyzer/swWiring";
import { createGithubApi } from "../src/githubApi";
import { loadSnapshot } from "../src/snapshotLoader";
import { openShardStore } from "../src/store/shardStore";
import { handleMessage } from "../src/swHandler";

// Stateless control plane (ADR-0002 decision 3): the service worker holds no state and tolerates a cold start on every message.
// Listeners are registered synchronously at top level so a cold-started worker receives the message that woke it.
export default defineBackground(() => {
  // The analyzer path is built lazily: this only wires closures. The offscreen document, the analyzer client and its `runtime.onMessage`
  // listener come into being on the first analysis, so a page that never asks costs the worker nothing. `browser` is the chrome
  // namespace here; the adapters take the narrow subsets they use, hence the casts at this one seam.
  const analyzer = createSwAnalyzer({
    runtime: browser.runtime as unknown as RuntimeLike,
    offscreenApi: chromeOffscreenApi(browser as unknown as ChromeOffscreenLike),
    openStore: () => openShardStore(),
  });
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    // Analyzer traffic (offscreen replies) is not the control plane's: no parse, no reply, the port stays unclaimed.
    if (isAnalyzerTraffic(message)) return false;
    void handleMessage(
      {
        createApi: () => createGithubApi(),
        load: loadSnapshot,
        analyze: analyzer.analyze,
        runtimeId: browser.runtime.id,
      },
      message,
      sender,
    ).then(sendResponse, () => undefined);
    // Asynchronous answer. If the worker is killed mid-download no answer is sent: the content script (CIB-27) must treat a closed
    // port as `unavailable`.
    return true;
  });
});
