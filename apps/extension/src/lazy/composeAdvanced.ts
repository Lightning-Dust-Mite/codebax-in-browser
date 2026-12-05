// MEASUREMENT ONLY (CIB-25 draft, never merged): the advanced controller on an inert scheduler (never fires) and the page root.

import { type AdvancedController, createAdvancedController, type Scheduler } from "./advancedController";
import type { ChunkOutcome } from "./chunk";

const INERT: Scheduler = { set: () => 0, clear: () => {} };

export function composeAdvanced(
  doc: Document,
  handle: unknown,
  locate: (x: number, y: number) => Promise<ChunkOutcome>,
): AdvancedController | null {
  return createAdvancedController({ handle, root: doc, scheduler: INERT, getHref: () => doc.URL, locate });
}
