// Advanced controller (CIB-21 PR2; NOT WIRED: nothing imports this file, so no bundle contains it). Composes Find Usages (Alt-click ->
// usagesClient -> session -> panelHost/usagesView, paging by "Show more") and indexing ("Index this version" -> indexClient ->
// indexProgressView, progress poll, cancel) behind ONE injected CoreHandle (handle.ts), an injected scheduler and an injected root.
//
// What it does NOT own: no send (the handle's), no navigation sink (a row jump is `handle.navigate`, where the core mints and
// commits), no refresh (the core's stale chip, `handle.showStale`), no clock of its own, no network, no storage.
//
// Gesture. A trusted Alt-click is claimed: the event's fields are copied ONCE into a frozen snapshot, the snapshot is classified,
// and only then `preventDefault()` runs, synchronously, before any await. Anything else (untrusted, other modifiers, another button) is
// left alone: not prevented, not handled. A second Alt-click while a lookup is pending is swallowed (prevented) and starts nothing.
//
// Identity. The page identity {sha, path} is read from the handle's hint when the gesture starts. usagesClient already refuses a reply
// whose sha, declaring path or page differs from the request; this controller additionally re-reads the hint after the reply and
// shows nothing (it asks for the stale chip) unless the page still displays that same {sha, path}. A row jump re-checks it again and
// hands handle.navigate the binding {sha, path} of the displayed commit; the core's mint re-checks everything once more.
//
// TIMERS (ADR-0009 timer rule; the proposed amendment text is in the PR body, the ADR is not edited here). At most TWO timers exist,
// one per slot, and NONE while idle:
//   usage slot: armed ONLY while a lookup request is in flight (the symbol lookup, then each usages page): 8 s bound
//               (BOUND_MS) that turns a request that never settles into `unavailable`. Cleared when the request settles, aborts,
//               or the controller is destroyed. Requests of this slot are strictly sequential (`busy`), so it holds one timer.
//   index slot: ONE timer at a time, never two, re-armed by the one running stage:
//               - start in flight: 8 s bound (BOUND_MS); on expiry the client is destroyed (its best-effort cancel reaches a job
//                 that did start) and `unavailable` is shown.
//               - a job is shown and no request is in flight: the 500 ms progress poll (POLL_MS), armed ONLY while a job is held.
//               - poll in flight: 8 s bound (the poll timer has fired, so the slot is free); expiry counts as a failed poll.
//               - cancel in flight: 250 ms ack expectation (ACK_MS), then the rest of the 8 s bound; expiry destroys the client.
// Failed polls. A poll that ends `unavailable` while a job id is held (or whose bound expired) is counted here, because the client
// keeps no count. After MAX_FAILED_POLLS in a row the poll stops and `unavailable` stays shown; Cancel still reaches the held job.
//
// Honesty: counts and percent come from the indexing client untouched (no invented percentage); partial and unavailable are stated by
// the views. All resources are released when a job completes, fails, is cancelled or abandoned, on a route change and on destroy.

import type { ChunkOutcome } from "./chunk";
import type { Handle } from "./definitionController";
import { classifyGesture, freezeGesture, type GestureEvent } from "./gesture";
import { type CoreHandle, parseCoreHandle } from "./handle";
import { ACTIVE, createIndexClient, type IndexClient } from "./indexClient";
import { mountIndexView } from "./indexProgressView";
import { mountPanel, type Panel } from "./panelHost";
import { createSession, type PanelPort, type Session, type SessionClient } from "./session";
import { clearError, type Slot as Place, present } from "./surface";
import { type UsagesResult as ClientResult, requestUsages } from "./usagesClient";
import { displayPath, type UsageRow, type ViewContext, type UsagesResult as ViewResult } from "./usagesView";

export const POLL_MS = 500;
export const BOUND_MS = 8000;
export const ACK_MS = 250;
export const MAX_FAILED_POLLS = 3;

/** Injected timers. The controller never reaches a global one. */
export interface Scheduler {
  set(fn: () => void, ms: number): unknown;
  clear(token: unknown): void;
}

export type AdvancedDeps = {
  /** The published core handle, validated here (`parseCoreHandle`); a mismatch makes the controller a no-op. */
  handle: unknown;
  /** Receives the click listener (capture) and, through `body`, the panels. */
  root: Document;
  scheduler: Scheduler;
  getHref(): string;
  /** Told about the usages panel's host element when one is mounted, and `null` when it goes away (the core tests events against it). */
  onPanelHost?(host: Element | null): void;
  /**
   * Is the click target one this controller may claim? Absent means every target. The gesture is claimed (default prevented) only when
   * this answers true, so the host can keep an Alt-click on a link or the file tree entirely to the page.
   */
  inScope?(target: unknown): boolean;
  /** The core's token lookup at a viewport point. */
  locate(x: number, y: number): Promise<ChunkOutcome>;
  /** A job finished with a stored index (complete or partial): the core drops the "not indexed" answer it holds so the next gesture asks again. */
  onIndexed?: (() => void) | undefined;
};

export interface AdvancedController {
  /**
   * Open Find Usages for the token at a viewport point, as the Alt-click does. The host calls it only after ITS OWN qualifying-tap check
   * (a trusted touch or pen tap in Navigate mode): this controller does not classify a gesture for it and never prevents a default.
   */
  openUsagesAt(x: number, y: number): void;
  /**
   * The touch action menu (ADR-0019 O3) for the token at a viewport point: the same qualifying-tap contract as `openUsagesAt`. The
   * menu is mounted in its loading state synchronously, before the lookup is awaited; "Go to definition" is a row-style jump and
   * "Find usages" the usages lookup for the declaration the tap resolved. Nothing here navigates on the tap itself.
   */
  openMenuAt(x: number, y: number): void;
  /** Close the usages panel (and forget what it was asked for). The indexing view is a separate surface and stays. */
  closePanel(): void;
  /**
   * Mount the "Index this version" view (idempotent). This controller calls it itself when an Alt-click finds the snapshot unindexed;
   * the host also calls it from the Go to Definition notice's offer (a trusted click, with live user activation re-checked by the
   * definition controller). Nothing is sent until the user presses Start in the mounted view.
   */
  offerIndex(): void;
  destroy(): void;
}

type Slot = { arm(ms: number, fn: () => void): number; clear(owner?: number): void };

/**
 * One timer at most: arming replaces whatever the slot held and returns the owner id of the new timer. `clear(owner)` clears only the
 * timer that owner armed (a late settle can never clear a timer a newer stage armed); `clear()` clears whatever is armed.
 */
function createSlot(s: Scheduler): Slot {
  let token: unknown;
  let armed = false;
  let id = 0;
  const clear = (owner?: number): void => {
    if (!armed || (owner !== undefined && owner !== id)) return;
    armed = false;
    const t = token;
    token = undefined;
    s.clear(t);
  };
  return {
    clear,
    arm(ms, fn) {
      clear();
      armed = true;
      const mine = ++id;
      token = s.set(() => {
        if (id !== mine) return;
        armed = false;
        token = undefined;
        fn();
      }, ms);
      return mine;
    },
  };
}

const TIMED_OUT = Symbol("timed-out");

/**
 * `p` or `fallback` if the slot's bound fires first (or `signal` aborts). The bound is cleared when `p` settles first, and only the
 * timer this call armed is ever cleared: a late `p` touches nothing.
 */
function bounded<T>(slot: Slot, p: Promise<T>, fallback: T, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    let owner = 0;
    function finish(v: T): void {
      if (settled) return;
      settled = true;
      slot.clear(owner);
      signal?.removeEventListener("abort", onAbort);
      resolve(v);
    }
    function onAbort(): void {
      finish(fallback);
    }
    owner = slot.arm(BOUND_MS, () => finish(fallback));
    if (signal?.aborted) return finish(fallback);
    signal?.addEventListener("abort", onAbort, { once: true });
    p.then(finish, () => finish(fallback));
  });
}

type Frozen = Readonly<GestureEvent & { clientX: number; clientY: number }>;

function snapshotOf(e: MouseEvent): Frozen | null {
  try {
    return Object.freeze({ ...freezeGesture(e), clientX: e.clientX, clientY: e.clientY });
  } catch {
    return null;
  }
}

type Ask = { sha: string; path: string; target: { path: string; line: number; start: number } };

export function createAdvancedController(deps: AdvancedDeps): AdvancedController | null {
  const parsed = parseCoreHandle(deps.handle);
  if (parsed === null) return null; // version mismatch or a malformed handle: nothing is mounted or listened to
  const h: CoreHandle = parsed;
  const { root, scheduler } = deps;
  const usageSlot = createSlot(scheduler);
  const indexSlot = createSlot(scheduler);
  let destroyed = false;
  let busy = false;
  let ask: Ask | null = null;
  let panel: Panel | null = null;
  let indexClient: IndexClient | null = null;
  let indexView: ReturnType<typeof mountIndexView> | null = null;
  let indexHeld: Place<Handle> | null = null; // its place in the one-message slot (surface.ts); progress outranks a result
  let panelHeld: Place<Handle> | null = null;
  let jobHeld = false;
  let failedPolls = 0;
  let cancelInFlight = false;
  let startInFlight = false;
  let epoch = 0; // bumped by every index stage that takes the index slot over: a poll that settles later drops its result

  const routeKey = (): string | null => h.readRoute()?.key ?? null;
  let currentRoute = routeKey() ?? "";
  const parent = (): Element => root.body ?? root.documentElement;
  const samePage = (hint: { sha: string; path: string } | null, a: { sha: string; path: string }): boolean =>
    hint !== null && hint.sha === a.sha && hint.path === a.path;

  // ---- indexing -------------------------------------------------------------------------------------------------------------
  const showIndex = (s: { status: string; cancelUnconfirmed?: boolean }): void => {
    // A running job is progress (rank 1); idle or finished it is only a result (rank 2) and gives way to the next one.
    if (indexHeld !== null) indexHeld.rank = ACTIVE.includes(s.status) ? 1 : 2;
    indexView?.render(s);
  };
  const renderIndex = (override?: { status: string; cancelUnconfirmed?: boolean }): void => {
    if (indexClient !== null) showIndex({ ...indexClient.state, ...override });
  };

  const stopIndexTimers = (): void => indexSlot.clear();
  // A throwing core or view must not become an unhandled rejection: the stage is abandoned and unavailable is shown.
  const guard = (p: Promise<void>): void => {
    p.catch(() => {
      try {
        giveUpIndex();
      } catch {
        // nothing more can be done
      }
    });
  };

  function tearDownIndex(): void {
    epoch++;
    stopIndexTimers();
    jobHeld = false;
    failedPolls = 0;
    cancelInFlight = false;
    startInFlight = false;
    const c = indexClient;
    const v = indexView;
    const held = indexHeld;
    indexClient = null;
    indexView = null;
    indexHeld = null;
    c?.destroy(); // sends the best-effort cancel for a job id still held
    v?.destroy();
    held?.h.destroy(); // frees the message slot (a no-op second pass when the slot itself evicted this view)
  }

  function giveUpIndex(): void {
    // The bound expired: abandon the client (a job that did start is cancelled best-effort) and say so.
    epoch++;
    stopIndexTimers();
    jobHeld = false;
    cancelInFlight = false;
    startInFlight = false;
    indexClient?.destroy();
    showIndex({ status: "unavailable" });
  }

  function armPoll(): void {
    const s = indexClient?.state.status;
    if (!jobHeld || cancelInFlight || failedPolls >= MAX_FAILED_POLLS) return;
    if (s !== "running" && s !== "cancelling" && s !== "unavailable") return;
    indexSlot.arm(POLL_MS, () => guard(pollOnce()));
  }

  function afterIndexState(): void {
    const s = indexClient?.state.status;
    if (s === "running" || s === "cancelling" || s === "unavailable") {
      if (jobHeld) armPoll();
      return;
    }
    if (s === "completed") deps.onIndexed?.();
    jobHeld = false; // completed, failed, cancelled, interrupted, busy, stale, needs-reload: nothing left to poll
    failedPolls = 0;
    stopIndexTimers();
  }

  async function pollOnce(): Promise<void> {
    const c = indexClient;
    if (destroyed || c === null || !jobHeld || cancelInFlight) return;
    const ep = epoch;
    const r = await bounded<IndexClient["state"] | typeof TIMED_OUT>(indexSlot, c.poll(), TIMED_OUT);
    if (destroyed || c !== indexClient || ep !== epoch) return; // a start or cancel took the slot over meanwhile: its stage owns the state
    const failed = r === TIMED_OUT || c.state.status === "unavailable";
    failedPolls = failed ? failedPolls + 1 : 0;
    if (failed && failedPolls >= MAX_FAILED_POLLS) {
      jobHeld = true; // the id is kept: Cancel and destroy still reach the job
      showIndex({ status: "unavailable" });
      return; // polling stops
    }
    if (r === TIMED_OUT) showIndex({ status: "unavailable" });
    else renderIndex();
    afterIndexState();
  }

  async function startIndex(): Promise<void> {
    const c = indexClient;
    if (destroyed || c === null || startInFlight || cancelInFlight) return;
    const busyStatus = c.state.status;
    if (busyStatus === "starting" || busyStatus === "running" || busyStatus === "cancelling") return; // a job is already shown
    const hint = h.readHint();
    if (hint === null) {
      h.showStale();
      return;
    }
    startInFlight = true;
    failedPolls = 0;
    epoch++;
    stopIndexTimers();
    const p = c.start({ href: deps.getHref(), observed: hint.sha });
    renderIndex(); // `starting` is set by the client synchronously
    const r = await bounded<IndexClient["state"] | typeof TIMED_OUT>(indexSlot, p, TIMED_OUT);
    if (destroyed || c !== indexClient) return;
    startInFlight = false;
    if (r === TIMED_OUT) return giveUpIndex();
    jobHeld = c.state.status === "running" || c.state.status === "cancelling";
    renderIndex();
    afterIndexState();
  }

  async function cancelIndex(): Promise<void> {
    const c = indexClient;
    if (destroyed || c === null || cancelInFlight) return;
    if (c.state.status === "starting") {
      // No job id yet: the client sends the cancel itself when the start answers; the start's own bound keeps running.
      await c.cancel();
      if (!destroyed && c === indexClient) renderIndex();
      return;
    }
    if (!jobHeld) return;
    cancelInFlight = true;
    epoch++;
    stopIndexTimers(); // the poll timer gives way to the ack timer
    const p = c.cancel();
    renderIndex(); // `cancelling`
    const outcome = await new Promise<"settled" | "timeout">((resolve) => {
      p.then(
        () => resolve("settled"),
        () => resolve("settled"),
      );
      indexSlot.arm(ACK_MS, () => {
        // No ack within 250 ms: say so (the client's own flag stays authoritative once the answer arrives), keep waiting.
        renderIndex({ status: "cancelling", cancelUnconfirmed: true });
        indexSlot.arm(BOUND_MS - ACK_MS, () => resolve("timeout"));
      });
    });
    if (destroyed || c !== indexClient) return;
    cancelInFlight = false;
    if (outcome === "timeout") return giveUpIndex();
    stopIndexTimers();
    renderIndex();
    jobHeld = c.state.status === "running" || c.state.status === "cancelling" || c.state.status === "unavailable";
    afterIndexState();
  }

  function offerIndex(): void {
    if (destroyed || indexView !== null) return;
    // A better message (a stale chip) keeps the offer from showing; a better one arriving later evicts the view and the job with it.
    indexHeld = present(2, () => {
      indexClient = createIndexClient({ port: { sendMessage: (m) => h.send(m) } });
      indexView = mountIndexView(parent(), {
        onStart: () => guard(startIndex()),
        onCancel: () => guard(cancelIndex()),
        onDismiss: tearDownIndex,
      });
      return { destroy: tearDownIndex };
    });
    renderIndex({ status: "idle" });
  }

  // ---- usages ---------------------------------------------------------------------------------------------------------------
  const closePanel = (): void => {
    const p = panel;
    const held = panelHeld;
    panel = null;
    panelHeld = null;
    ask = null;
    p?.destroy();
    if (p !== null) deps.onPanelHost?.(null);
    held?.h.destroy(); // frees the message slot (a no-op second pass when the slot itself evicted the panel)
  };

  const toView = (r: ClientResult, a: Ask): ViewResult =>
    r.status === "usages"
      ? {
          status: "usages",
          // The key encodes everything that makes pages comparable (usagesView KEY CONTRACT): commit, declaring file and position, class.
          key: `${a.sha}:${a.target.path}:${a.target.line}:${a.target.start}:${r.state}`,
          state: r.state,
          total: r.total,
          page: r.page,
          rows: r.rows,
        }
      : { status: r.status };

  const panelPort: PanelPort = {
    render(result) {
      const a = ask;
      if (a === null || panel === null) return;
      panel.render(toView(result, a));
      if (result.status === "unindexed") offerIndex();
    },
    close: closePanel,
    focusRegion() {},
  };

  const client: SessionClient = {
    readHint: () => h.readHint(),
    async usages({ hint, target, page, signal }) {
      const route = routeKey();
      if (route === null) return { status: "unavailable" };
      const unavailable: ClientResult = { status: "unavailable" };
      const a = ask;
      // A later page must be for the page the panel was opened for: a fresh hint that differs shows nothing (the stale chip).
      if (a === null || !samePage(hint, a)) return { status: "stale" };
      const request = requestUsages(
        { sendMessage: (m) => h.send(m) },
        { href: deps.getHref(), hint, target, page, route },
        () => routeKey() ?? "\u0000", // no route never equals a real route key
      );
      const result = await bounded(usageSlot, request, unavailable, signal);
      // The page must still display the commit and file the request was made for, or nothing from the reply is shown.
      return samePage(h.readHint(), hint) ? result : { status: "stale" };
    },
  };
  const session: Session = createSession({ route: currentRoute, panel: panelPort, client });

  async function lookupPage(target: Ask["target"], page: number): Promise<void> {
    busy = true;
    try {
      panel?.render({ status: "loading" });
      await session.lookupUsages(target, page);
      const k = session.state.kind;
      if (!destroyed && (k === "stale" || k === "needs-reload")) h.showStale();
    } finally {
      busy = false;
    }
  }

  function jump(row: UsageRow, event: Event): void {
    const a = ask;
    if (destroyed || a === null) return;
    try {
      if (!samePage(h.readHint(), a)) {
        h.showStale();
        return;
      }
      h.navigate({ binding: { sha: a.sha, path: a.path }, target: { path: row.path, line: row.line }, event });
    } catch {
      // a throwing core is not an answer; nothing else is done
    }
  }

  async function run(snap: { clientX: number; clientY: number }): Promise<void> {
    busy = true;
    try {
      const hint = h.readHint();
      const startRoute = routeKey();
      if (hint === null || startRoute === null) return h.showStale();
      const outcome = await bounded<ChunkOutcome>(usageSlot, deps.locate(snap.clientX, snap.clientY), {
        kind: "unavailable",
      });
      // A lookup that settles after the route changed belongs to the old page: nothing is shown, offered or mounted for the new one.
      if (destroyed || routeKey() !== startRoute) return;
      if (outcome.kind === "stale") return h.showStale();
      if (outcome.kind === "unindexed") return offerIndex();
      if (outcome.kind !== "answer" || outcome.target === null) return;
      if (!samePage(h.readHint(), hint)) return h.showStale();
      closePanel();
      const target = { path: outcome.target.path, line: outcome.target.line, start: outcome.target.start };
      ask = { sha: hint.sha, path: hint.path, target };
      // While a job runs (progress outranks a result) or an error is shown, the panel is not mounted.
      panelHeld = present(2, () => {
        panel = mountPanel(parent(), {
          context: { currentPath: hint.path, declaration: { path: target.path, line: target.line } },
          onJump: jump,
          onClose: closePanel,
          onMore: (page) => {
            if (!busy && ask !== null) void lookupPage(ask.target, page);
          },
        });
        return { destroy: closePanel };
      });
      if (panel === null) {
        ask = null;
        return;
      }
      deps.onPanelHost?.((panel as Panel).host);
    } finally {
      busy = false;
    }
    if (panel !== null && ask !== null) await lookupPage(ask.target, 0);
  }

  async function runMenu(x: number, y: number): Promise<void> {
    busy = true;
    try {
      const hint = h.readHint();
      const startRoute = routeKey();
      if (hint === null || startRoute === null) return h.showStale();
      closePanel();
      const context: ViewContext = { currentPath: hint.path };
      panelHeld = present(2, () => {
        panel = mountPanel(parent(), {
          context,
          onJump: jump,
          onClose: closePanel,
          onMore: (page) => {
            if (!busy && ask !== null) void lookupPage(ask.target, page);
          },
          onAction: (id, event) => {
            const t = ask?.target;
            if (t === undefined) return;
            if (id === "definition") jump({ ...t, end: t.start }, event);
            else if (!busy) void lookupPage(t, 0);
          },
        });
        return { destroy: closePanel };
      });
      const mine = panel as Panel | null;
      if (mine === null) return;
      deps.onPanelHost?.(mine.host);
      mine.renderMenu("Looking up\u2026", []);
      const outcome = await bounded<ChunkOutcome>(usageSlot, deps.locate(x, y), { kind: "unavailable" });
      if (destroyed || panel !== mine || routeKey() !== startRoute) return;
      const stale = outcome.kind === "stale" || (outcome.kind === "answer" && !samePage(outcome.identity, hint));
      if (stale || (outcome.kind === "answer" && !samePage(h.readHint(), hint))) {
        closePanel();
        return h.showStale();
      }
      if (outcome.kind === "unindexed") {
        closePanel();
        return offerIndex();
      }
      if (outcome.kind !== "answer" || outcome.target === null) return closePanel();
      const t = outcome.target;
      ask = { sha: hint.sha, path: hint.path, target: { path: t.path, line: t.line, start: t.start } };
      context.declaration = { path: t.path, line: t.line };
      mine.renderMenu(outcome.token.text, [
        {
          id: "definition",
          label: `${outcome.partial ? "Partial index: " : ""}Go to definition ${displayPath(t.path)}:${t.line}`,
        },
        { id: "usages", label: "Find usages" },
      ]);
    } finally {
      busy = false;
    }
  }

  function onClick(e: MouseEvent): void {
    if (destroyed) return;
    try {
      if (deps.inScope !== undefined && !deps.inScope(e.target)) return;
    } catch {
      return; // a throwing scope check claims nothing
    }
    const snap = snapshotOf(e);
    if (snap === null || classifyGesture(snap, false) !== "usages") return;
    try {
      e.preventDefault(); // synchronously: before any await, and after the snapshot (classification needs defaultPrevented false)
    } catch {
      // an event that refuses is still ours; the lookup below does not depend on it
    }
    if (busy) return; // a second gesture while one is pending starts nothing
    clearError();
    void run(snap).catch(() => {
      busy = false;
    });
  }

  root.addEventListener("click", onClick, true);
  let unsubscribe: () => void = () => {};
  try {
    const u = h.session.subscribe((key) => {
      if (destroyed || typeof key !== "string" || key === currentRoute) return;
      currentRoute = key;
      session.onRouteChange(key); // aborts the lookup, closes the panel
      closePanel();
      tearDownIndex();
    });
    if (typeof u === "function") unsubscribe = u;
  } catch {
    // no subscription: route changes are then not seen, and the page identity checks above still refuse stale answers
  }

  return {
    openUsagesAt(x, y) {
      if (destroyed || busy || !Number.isFinite(x) || !Number.isFinite(y)) return;
      clearError();
      void run({ clientX: x, clientY: y }).catch(() => {
        busy = false;
      });
    },
    openMenuAt(x, y) {
      if (destroyed || busy || !Number.isFinite(x) || !Number.isFinite(y)) return;
      clearError();
      void runMenu(x, y).catch(() => {
        busy = false;
      });
    },
    closePanel,
    offerIndex,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      root.removeEventListener("click", onClick, true);
      try {
        unsubscribe();
      } catch {
        // ignored
      }
      usageSlot.clear();
      session.destroy();
      closePanel();
      tearDownIndex();
    },
  };
}
