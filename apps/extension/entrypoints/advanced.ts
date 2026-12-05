import type { ChunkOutcome } from "../src/lazy/chunk";
import { composeAdvanced } from "../src/lazy/composeAdvanced";

// VARIANT B (CIB-25 measurement draft, never merged): the advanced half. It reads the core handle once, at start.
type Published = { locate?: (x: number, y: number) => Promise<ChunkOutcome> };

export default defineUnlistedScript(() => {
  const raw = (globalThis as unknown as { __cbxCore?: Published }).__cbxCore;
  if (raw?.locate === undefined) return;
  composeAdvanced(document, raw, raw.locate);
});
