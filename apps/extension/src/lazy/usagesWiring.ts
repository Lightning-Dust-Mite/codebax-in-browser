// Core side of Find Usages (CIB-27, single chunk, Option A). Builds the CoreHandle (handle.ts) as a CLOSURE, never published on a global
// or on the page, and hands it to the advanced controller. Everything the advanced half may do to the page or the worker goes through
// this handle: its one send is the core's, a row jump is `navigate` here (the core mints and commits), and its stale chip is the core's.
//
// navigate. A row jump needs a user event the CORE captured itself: a capture-phase listener keeps the last trusted plain click or
// Enter (frozen field snapshot, one use) and refuses a jump unless that event is fresh (at most MAX_ACTIVATION_AGE_MS old), the page
// reports live user activation, and navigate.ts mint (via "row") and commit accept it with every identity re-checked. The advanced half
// can neither supply an event nor reach the sink. The panel's open shadow root is no obstacle: composed events reach the document.
//
// Nothing here arms a timer of its own; the scheduler given to the advanced controller is the one place timers come from, and it holds
// at most the two slots documented there, none while idle. The advanced code mounts nothing until the first trusted Alt-click.

import { isCodeRegionTarget } from "../githubDom";
import { type AdvancedController, createAdvancedController, type Scheduler } from "./advancedController";
import { type BackChip, showBackChip } from "./backChip";
import type { Chunk } from "./chunk";
import type { Handle } from "./definitionController";
import type { GestureEvent } from "./gesture";
import { type CoreHandle, HANDLE_VERSION, type HandleRequest, type NavigateRequest } from "./handle";
import { commit, mint, type RouteView } from "./navigate";
import type { PageHint } from "./pageHint";
import { scrollToLine } from "./scroll";
import { assignSink } from "./sink";
import { createStaleChip } from "./staleChip";

/** An activation older than this is not a user's decision to jump (user activation itself lapses after a few seconds). */
export const MAX_ACTIVATION_AGE_MS = 5000;
/** Same bound as session.ts MAX_JUMPS. */
export const MAX_JUMP_STACK = 20;

export type JumpPosition = { readonly line: number; readonly start: number };

export type UsagesWiringDeps = {
  /** The chunk's one transport: the service-worker request the advanced half asked for. */
  send(m: HandleRequest): Promise<unknown>;
  chunk: Chunk;
  readHint(): PageHint | null;
  readRoute(): RouteView | null;
  userActive(): boolean;
  /** The guarded page reload for the stale chip (trusted click and user activation are checked by its caller and the chip). */
  refresh(): void;
  getHref(): string;
};

export interface UsagesWiring {
  /** Same-file position the user jumped FROM (Go to Definition or a usages row). */
  pushJump(position: JumpPosition): void;
  /** Show the indexing view (the Go to Definition notice's offer, after the user's trusted click on it). */
  offerIndex(): void;
  /** A route change: closes the stack, the chips and the advanced half's panel and job. */
  onRoute(key: string): void;
  destroy(): void;
}

/** True when the click landed on or inside a link: an Alt/Ctrl/Cmd-click there is the page's own and is never ours. */
export function inLink(target: unknown): boolean {
  const closest = (target as { closest?: unknown } | null)?.closest;
  return typeof closest === "function" && (closest as (s: string) => unknown).call(target, "a") !== null;
}

const realScheduler: Scheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (token) => clearTimeout(token as ReturnType<typeof setTimeout>),
};

type Activation = { readonly event: GestureEvent; readonly at: number };

export function wireUsages(d: UsagesWiringDeps): UsagesWiring {
  let activation: Activation | null = null;
  let jumps: JumpPosition[] = [];
  let origin: JumpPosition | null = null; // the token the last lookup resolved: where a usages row jump leaves from
  let back: BackChip | null = null;
  let stale: Handle | null = null;
  const subscribers = new Set<(key: string) => void>();

  // ---- the core's own capture of the user's activation ---------------------------------------------------------------------
  function capture(e: Event): void {
    if (e.isTrusted !== true) return;
    const k = e as MouseEvent & KeyboardEvent;
    if (e.type === "keydown" && (k.key !== "Enter" || k.repeat)) return;
    activation = {
      event: Object.freeze({
        isTrusted: true,
        button: e.type === "click" ? k.button : 0,
        metaKey: k.metaKey,
        ctrlKey: k.ctrlKey,
        altKey: k.altKey,
        shiftKey: k.shiftKey,
        defaultPrevented: e.defaultPrevented,
      }),
      at: performance.now(),
    };
  }
  document.addEventListener("click", capture, true);
  document.addEventListener("keydown", capture, true);

  // ---- jump stack and Back --------------------------------------------------------------------------------------------------
  const label = (): string => `Back to line ${jumps[jumps.length - 1]?.line ?? ""}`;
  function syncBack(): void {
    if (jumps.length === 0) {
      back?.destroy();
      back = null;
    } else if (back === null) back = showBackChip(document.body, label(), goBack);
    else back.setText(label());
  }
  function goBack(): void {
    const p = jumps.pop();
    syncBack();
    if (p !== undefined) scrollToLine(document, p.line);
  }
  function pushJump(p: JumpPosition): void {
    jumps.push({ line: p.line, start: p.start });
    if (jumps.length > MAX_JUMP_STACK) jumps.shift();
    syncBack();
  }

  // ---- the handle -----------------------------------------------------------------------------------------------------------
  function navigateRow(request: NavigateRequest): boolean {
    const act = activation;
    activation = null; // one use, whatever happens next
    if (act === null || !d.userActive() || performance.now() - act.at > MAX_ACTIVATION_AGE_MS) return false;
    const view = { readHint: d.readHint, readRoute: d.readRoute };
    const minted = mint(
      { event: act.event, via: "row", binding: request.binding, target: request.target },
      { ...view, isMac: false },
    );
    if (minted === null) return false;
    if (minted.kind === "same-file") {
      if (origin !== null) pushJump(origin);
      return scrollToLine(document, minted.line);
    }
    return commit(minted, { ...view, isActive: d.userActive, sink: assignSink });
  }

  const handle: CoreHandle = {
    v: HANDLE_VERSION,
    send: (m) => d.send(m),
    readHint: () => d.readHint(),
    readRoute: () => d.readRoute(),
    session: {
      subscribe(listener) {
        subscribers.add(listener);
        return () => {
          subscribers.delete(listener);
        };
      },
    },
    navigate: navigateRow,
    showStale() {
      stale?.destroy();
      stale = createStaleChip({ parent: document.body, onRefresh: d.refresh });
    },
  };

  const advanced: AdvancedController | null = createAdvancedController({
    handle,
    root: document,
    scheduler: realScheduler,
    getHref: d.getHref,
    inScope: (t) => isCodeRegionTarget(t) && !inLink(t),
    async locate(x, y) {
      const outcome = await d.chunk.lookupAt(x, y);
      if (outcome.kind === "answer") origin = { line: outcome.token.line, start: outcome.token.start };
      return outcome;
    },
  });

  return {
    pushJump,
    offerIndex: () => advanced?.offerIndex(),
    onRoute(key) {
      jumps = [];
      origin = null;
      activation = null;
      syncBack();
      stale?.destroy();
      stale = null;
      for (const s of [...subscribers]) s(key);
    },
    destroy() {
      document.removeEventListener("click", capture, true);
      document.removeEventListener("keydown", capture, true);
      advanced?.destroy();
      back?.destroy();
      stale?.destroy();
      subscribers.clear();
    },
  };
}
