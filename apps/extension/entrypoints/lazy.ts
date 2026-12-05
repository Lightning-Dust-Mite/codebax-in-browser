import { composeCore, listenClicks } from "../src/lazy/composeCore";

// VARIANT B (CIB-25 measurement draft, never merged): the definition path only. The advanced half is the separate entry advanced.js,
// loaded through the loader the content script published on this world's globalThis; the core publishes its handle there first.
type Slot = { __cbxAdvance?: () => unknown; __cbxCore?: unknown };

export default defineUnlistedScript(() => {
  const slot = globalThis as unknown as Slot;
  const core = composeCore(document, {
    onAdvanced: () => {
      slot.__cbxAdvance?.();
    },
  });
  slot.__cbxCore = core.handle;
  listenClicks(document, core.controller);
});
