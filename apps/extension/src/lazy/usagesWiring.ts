// Core side of Find Usages (CIB-27, single chunk, Option A). Builds the CoreHandle (handle.ts) as a CLOSURE, never published on a global
// or on the page, and hands it to the advanced controller. Everything the advanced half may do to the page or the worker goes through
// this handle: its one send is the core's, a row jump is `navigate` here (the core mints and commits), and its stale chip is the core's.
//
// navigate. A row jump needs a user event the CORE captured itself: a capture-phase listener keeps the last trusted plain click or
// Enter (frozen field snapshot plus the event object, one use) and refuses a jump unless the row names that very event and it is fresh (at most MAX_ACTIVATION_AGE_MS old), the page
// reports live user activation, and navigate.ts mint (via "row") and commit accept it with every identity re-checked. The advanced half
// can only name the event it received (it cannot make one the core did not capture) and never reaches the sink. The panel's open shadow root is no obstacle: composed events reach the document.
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
import { type NavigateToggle, showNavigateToggle } from "./navigateToggle";
import type { PageHint } from "./pageHint";
import { reachLine } from "./scroll";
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
  /** Does this device use touch as its primary input (coarse pointer or touch points)? Only then is the Navigate toggle offered. */
  coarse(): boolean;
  /** An index job finished and stored its snapshot: the shard the core holds for this page may be the old "not indexed" answer. */
  onIndexed?(): void;
};

/** A tap that moved further than this (CSS px) is a scroll or a drag, not a tap. */
export const TAP_SLOP_PX = 10;
/** A press held longer than this (ms, from the pointer events' own timestamps) is a long press, left to the OS: never a tap (CANDIDATE, ux-spec 1.4). */
export const TAP_MAX_MS = 350;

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

/** `source` is the event object itself, kept only to be compared by identity with the one a row jump names; its fields are read from `event`. */
type Activation = {
  readonly event: GestureEvent;
  readonly source: Event;
  readonly inPanel: boolean;
  readonly at: number;
};

export function wireUsages(d: UsagesWiringDeps): UsagesWiring {
  let activation: Activation | null = null;
  let jumps: JumpPosition[] = [];
  let origin: JumpPosition | null = null; // the token the last lookup resolved: where a usages row jump leaves from
  let back: BackChip | null = null;
  let stale: Handle | null = null;
  const subscribers = new Set<(key: string) => void>();
  let panelHost: Element | null = null; // the usages panel's host node, told by the advanced controller (its shadow root is closed)
  /** Did this event pass through the panel host? The composed path of an event from inside a closed root still names the host. */
  const inPanelHost = (e: Event): boolean => {
    try {
      return panelHost !== null && e.composedPath().includes(panelHost);
    } catch {
      return false;
    }
  };
  let toggle: NavigateToggle | null = null;
  let down: { id: number; x: number; y: number; t: number } | null = null;
  let pointers = 0; // pointers currently down: a second finger makes the gesture a pinch or a scroll, never a tap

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
      source: e,
      inPanel: inPanelHost(e),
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
  // Searches for a line that GitHub has not rendered yet (scroll.ts reachLine); a route change or destroy cancels them all.
  const searches = new Set<() => void>();
  function search(line: number, done: (ok: boolean) => void): void {
    let finished = false;
    let cancel: (() => void) | null = null;
    cancel = reachLine(document, line, (ok) => {
      finished = true;
      if (cancel !== null) searches.delete(cancel);
      done(ok);
    });
    if (!finished) searches.add(cancel);
  }
  function cancelSearches(): void {
    for (const c of searches) c();
    searches.clear();
    searching = false;
  }
  let searching = false; // a Back press is still looking for its line: one search at a time
  function goBack(): void {
    const p = jumps[jumps.length - 1];
    if (p === undefined || searching) return;
    searching = true;
    search(p.line, (ok) => {
      searching = false;
      // The way back is given up only once the scroll really happened.
      if (jumps[jumps.length - 1] !== p) return;
      if (ok) {
        jumps.pop();
        syncBack();
      } else back?.setText(`Line ${p.line} is not loaded yet, press again`);
    });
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
    // The jump must be the one the user's own event activated: the same TRUSTED event object the core captured, one that passed through the
    // usages panel; never a script's click or key event, and never an older or outside trusted event of the user's.
    if (
      act === null ||
      request.event !== act.source ||
      request.event.isTrusted !== true ||
      !act.inPanel ||
      panelHost === null
    )
      return false;
    if (!d.userActive() || performance.now() - act.at > MAX_ACTIVATION_AGE_MS) return false;
    const view = { readHint: d.readHint, readRoute: d.readRoute };
    const minted = mint(
      { event: act.event, via: "row", binding: request.binding, target: request.target },
      { ...view, isMac: false },
    );
    if (minted === null) return false;
    if (minted.kind === "same-file") {
      // The Back entry exists only for a jump that happened. True only when the row was already rendered: otherwise the entry
      // follows when the row has been reached, a few frames later.
      const from = origin;
      let scrolled = false;
      search(minted.line, (ok) => {
        scrolled = ok;
        if (ok && from !== null) pushJump(from);
      });
      return scrolled;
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

  // ---- Navigate mode (touch): an opt-in toggle, then a qualifying tap opens the action menu (Go to definition, Find usages) ----------------
  const touchLike = (e: PointerEvent): boolean => e.pointerType === "touch" || e.pointerType === "pen";
  function onPointerDown(e: PointerEvent): void {
    if (e.isTrusted !== true) return;
    pointers += 1;
    down =
      pointers === 1 && e.isPrimary && touchLike(e)
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp }
        : null;
  }
  function onPointerUp(e: PointerEvent): void {
    if (e.isTrusted !== true) return;
    const d = down;
    down = null;
    pointers = Math.max(0, pointers - 1);
    if (d === null || d.id !== e.pointerId || !touchLike(e)) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP_PX || e.timeStamp - d.t > TAP_MAX_MS) return;
    if (!isCodeRegionTarget(e.target) || inLink(e.target)) return;
    const selection = document.getSelection();
    if (selection !== null && !selection.isCollapsed) return; // a long press that selected a word is the user's selection, not a tap
    advanced?.openMenuAt(e.clientX, e.clientY); // no preventDefault: the page keeps its own touch behaviour
  }
  function onPointerCancel(): void {
    down = null;
    pointers = 0;
  }
  function setNavigateMode(on: boolean): void {
    const act = on ? "addEventListener" : "removeEventListener";
    document[act]("pointerdown", onPointerDown as EventListener, true);
    document[act]("pointerup", onPointerUp as EventListener, true);
    document[act]("pointercancel", onPointerCancel, true);
    down = null;
    pointers = 0;
    if (!on) advanced?.closePanel();
  }
  function syncToggle(routeShown: boolean): void {
    if (routeShown && toggle === null && d.coarse()) toggle = showNavigateToggle(document.body, setNavigateMode);
    else if (!routeShown && toggle !== null) {
      if (toggle.on) setNavigateMode(false);
      toggle.destroy();
      toggle = null;
    }
  }

  const advanced: AdvancedController | null = createAdvancedController({
    handle,
    root: document,
    scheduler: realScheduler,
    getHref: d.getHref,
    onPanelHost: (host) => {
      panelHost = host;
    },
    inScope: (t) => isCodeRegionTarget(t) && !inLink(t),
    onIndexed: d.onIndexed,
    async locate(x, y) {
      const outcome = await d.chunk.lookupAt(x, y);
      if (outcome.kind === "answer") origin = { line: outcome.token.line, start: outcome.token.start };
      return outcome;
    },
  });

  syncToggle(d.readRoute() !== null);

  return {
    pushJump,
    offerIndex: () => advanced?.offerIndex(),
    onRoute(key) {
      cancelSearches();
      jumps = [];
      origin = null;
      activation = null;
      syncBack();
      stale?.destroy();
      stale = null;
      syncToggle(key !== "");
      for (const s of [...subscribers]) s(key);
    },
    destroy() {
      document.removeEventListener("click", capture, true);
      document.removeEventListener("keydown", capture, true);
      if (toggle?.on) setNavigateMode(false);
      toggle?.destroy();
      toggle = null;
      advanced?.destroy();
      cancelSearches();
      back?.destroy();
      stale?.destroy();
      subscribers.clear();
    },
  };
}
