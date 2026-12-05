import { composeAdvanced } from "../src/lazy/composeAdvanced";
import { composeCore, listenClicks } from "../src/lazy/composeCore";

// VARIANT A (CIB-25 measurement draft, never merged): everything in this one chunk, on injected inert stubs.
export default defineUnlistedScript(() => {
  const core = composeCore(document, { onAdvanced: () => {} });
  listenClicks(document, core.controller);
  composeAdvanced(document, core.handle, core.handle.locate);
});
