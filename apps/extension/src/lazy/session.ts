// Per-route session controller (CIB-78 / CIB-79 / CIB-31 client slice D; NOT WIRED: nothing imports this file, so no bundle, the lazy
// chunk included, contains it). One session owns one route: the page's route identity, the in-flight lookup, the same-file jump stack.
//
// Rules (FOUNDER-DECISIONS-2026-12-04 D4, ADR-0013, ux-spec 3.5 / 4.2 / 4.4):
// - A route change aborts the in-flight lookup, closes the panel and clears the jump stack. A result that arrives for an older route (or
//   after destroy) is dropped: the panel never sees it.
// - No page hint (soft navigation leaves the embedded data stale, ADR-0013 A2) => state `needs-reload`, NOTHING is sent.
// - `stale` and `identity-unverifiable` results => state `stale`; the panel is closed and shows no rows. The session NEVER navigates,
//   reloads or touches location/history: the stale chip's refresh action is an injected callback owned by the host.
// - No timers of its own. The 8 s in-flight bound (ux-spec 3.2) is a later wiring concern: the wiring aborts via `onRouteChange`/`destroy`
//   or by passing its own signal to the injected client.
// - The jump stack holds SAME-FILE positions only (the caller decides; cross-file Back is the browser's native Back, ux-spec 4.2). In
//   memory only: no sessionStorage, no history API.

import type { PageHint } from "./pageHint";
import type { UsagesResult } from "./usagesClient";

/** What the host panel will later satisfy. The session never reads anything back from it. */
export interface PanelPort {
  render(result: UsagesResult): void;
  close(): void;
  focusRegion(): void;
}

/** The worker's identity refusal that `requestUsages` folds into `unavailable`; a wiring client may report it separately. */
export type SessionResult = UsagesResult | { status: "identity-unverifiable" };

export type LookupArgs = {
  hint: PageHint;
  target: { path: string; line: number; start: number };
  page: number;
  /** Aborted on route change, on a newer lookup and on destroy. */
  signal: AbortSignal;
};

/** Injected. `readHint` returns the page-observed commit for THIS request, or null (nothing is then sent). */
export interface SessionClient {
  readHint(): PageHint | null;
  usages(args: LookupArgs): Promise<SessionResult>;
}

export type SessionState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; status: UsagesResult["status"] }
  | { kind: "needs-reload"; at: number }
  | { kind: "stale"; at: number };

export type JumpPosition = { line: number; start: number };

export const MAX_JUMPS = 20;

export type SessionOptions = {
  route: string;
  panel: PanelPort;
  client: SessionClient;
  /** Only stamps `needs-reload` / `stale` states; defaults to `Date.now`. */
  now?: () => number;
};

export interface Session {
  readonly state: SessionState;
  lookupUsages(target: LookupArgs["target"], page?: number): Promise<void>;
  onRouteChange(newRoute: string): void;
  pushJump(position: JumpPosition): void;
  back(): JumpPosition | undefined;
  destroy(): void;
}

export function createSession(options: SessionOptions): Session {
  const { panel, client } = options;
  const now = options.now ?? Date.now;
  let route = options.route;
  let state: SessionState = { kind: "idle" };
  let controller: AbortController | null = null;
  let jumps: JumpPosition[] = [];
  let destroyed = false;

  function reset(): void {
    controller?.abort();
    controller = null;
    jumps = [];
    state = { kind: "idle" };
    panel.close();
  }

  async function lookupUsages(target: LookupArgs["target"], page = 0): Promise<void> {
    if (destroyed) return;
    controller?.abort(); // a newer lookup supersedes the one in flight
    const mine = new AbortController();
    controller = mine;
    const asked = route;
    const live = () => !destroyed && route === asked && controller === mine && !mine.signal.aborted;
    let result: SessionResult;
    try {
      const hint = client.readHint();
      if (hint === null) {
        state = { kind: "needs-reload", at: now() };
        panel.close();
        return;
      }
      state = { kind: "loading" };
      result = await client.usages({ hint, target, page, signal: mine.signal });
    } catch {
      result = { status: "unavailable" };
    }
    if (!live()) return; // a result for an older route, a superseded lookup or a destroyed session is dropped
    if (result.status === "stale" || result.status === "identity-unverifiable") {
      state = { kind: "stale", at: now() };
      panel.close(); // nothing from a stale answer is shown
      return;
    }
    state = { kind: "ready", status: result.status };
    panel.render(result);
  }

  return {
    get state() {
      return state;
    },
    lookupUsages,
    onRouteChange(newRoute) {
      if (destroyed || newRoute === route) return;
      route = newRoute;
      reset();
    },
    pushJump(position) {
      if (destroyed) return;
      jumps.push({ line: position.line, start: position.start });
      if (jumps.length > MAX_JUMPS) jumps.shift();
    },
    back() {
      return destroyed ? undefined : jumps.pop();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      controller?.abort();
      controller = null;
      jumps = [];
      panel.close();
    },
  };
}
