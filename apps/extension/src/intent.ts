// Intent trigger (ADR-0002 decision 1, CIB-27). The only job: on a supported blob route, listen for the first sign of intent
// (a navigation modifier key going down, or the pointer entering the code lines) and start loading the lazy chunk, once.
// It registers listeners only while the route is supported, removes them when the route stops being supported, never polls,
// never sends a message and never reads page content. The loader is injected so the bootstrap decides how the chunk loads.

import type { BlobRoute } from "./route";

/** `isTrusted` is true only for events the browser itself produced; a page script's `dispatchEvent` always yields false (ADR-0009 T-L3). */
export type IntentEvent = {
  readonly type: string;
  readonly key?: string;
  readonly target?: unknown;
  readonly isTrusted?: boolean;
};

export interface IntentTarget {
  addEventListener(type: string, listener: (event: IntentEvent) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: IntentEvent) => void, capture: boolean): void;
}

export type IntentDeps = {
  target: IntentTarget;
  /** Is the event target inside the code lines? Pointer intent counts only there. */
  isCodeRegion: (target: unknown) => boolean;
  /** Starts loading the lazy chunk. Called at most once per page lifetime. */
  loadChunk: () => Promise<unknown>;
};

export type IntentTrigger = { setRoute(route: BlobRoute | null): void };

/** Navigation modifiers. Shift is excluded: it is pressed for ordinary typing (search box) and is not a navigation gesture. */
export const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Control", "Meta", "Alt"]);

export function createIntentTrigger(deps: IntentDeps): IntentTrigger {
  let attached = false;
  let started = false;

  const fire = (): void => {
    if (started) return;
    started = true;
    detach();
    // A failed load is not retried (no loops, no timers) and nothing is reported: the page stays as it was.
    try {
      void deps.loadChunk().catch(() => undefined);
    } catch {
      // loader threw synchronously: same outcome
    }
  };
  // A synthetic event (isTrusted !== true) never counts as intent: the page could otherwise make the extension fetch and run its chunk.
  const onKey = (e: IntentEvent): void => {
    if (e.isTrusted !== true) return;
    if (e.key !== undefined && MODIFIER_KEYS.has(e.key)) fire();
  };
  const onPointer = (e: IntentEvent): void => {
    if (e.isTrusted !== true) return;
    if (deps.isCodeRegion(e.target)) fire();
  };

  function detach(): void {
    if (!attached) return;
    attached = false;
    deps.target.removeEventListener("keydown", onKey, true);
    deps.target.removeEventListener("pointerover", onPointer, true);
  }

  return {
    setRoute(route) {
      if (route === null) return detach();
      if (attached || started) return;
      attached = true;
      deps.target.addEventListener("keydown", onKey, true);
      deps.target.addEventListener("pointerover", onPointer, true);
    },
  };
}
