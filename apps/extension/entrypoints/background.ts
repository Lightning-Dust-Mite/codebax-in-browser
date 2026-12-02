import { createGithubApi } from "../src/githubApi";
import { loadSnapshot } from "../src/snapshotLoader";
import { handleMessage } from "../src/swHandler";

// Stateless control plane (ADR-0002 decision 3): the service worker holds no state and tolerates a cold start on every message.
// Listeners are registered synchronously at top level so a cold-started worker receives the message that woke it.
export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    void handleMessage(
      { createApi: () => createGithubApi(), load: loadSnapshot, runtimeId: browser.runtime.id },
      message,
      sender,
    ).then(sendResponse);
    return true; // the answer is asynchronous
  });
});
