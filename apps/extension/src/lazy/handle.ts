// Core handle contract (CIB-21 PR2; NOT WIRED: nothing imports this file, so no bundle contains it). The typed object the CORE half of
// the lazy code would publish and the ADVANCED half would read once, when it loads. The advanced half owns no send, no navigation sink
// and no refresh of its own: every effect it has on the page or the worker goes through a function of this handle.
//
// The handle is untrusted input to the advanced half: `parseCoreHandle` accepts it only if every member has exactly the contract's
// shape, and a `v` other than HANDLE_VERSION (a stale or newer core) gives null, which the caller treats as a no-op (nothing mounted,
// nothing listened to). Every member is read ONCE and the result is a fresh frozen object, so a getter that answers differently on a
// second read, or a later mutation of the published object, changes nothing.

import type { IndexRequest } from "./indexClient";
import type { PageHint } from "./pageHint";
import type { ChunkRequest } from "./port";

export const HANDLE_VERSION = 1;

/** The current page route as the core reads it: the same shape as navigate.ts's RouteView, restated so this file imports nothing from it. */
export type HandleRoute = {
  readonly owner: string;
  readonly repo: string;
  readonly key: string;
  readonly sha?: string;
};

/** Every request the advanced half may pass to the core's single send. */
export type HandleRequest = ChunkRequest | IndexRequest;

/**
 * A request to open a usage row. `binding` is the commit and displayed file the usages were computed for; `target` is the row. The
 * core mints and commits (navigate.ts: every identity is re-checked, synchronously, and the one sink is the core's), or refuses.
 */
export type NavigateRequest = {
  readonly binding: { readonly sha: string; readonly path: string };
  readonly target: { readonly path: string; readonly line: number };
  /**
   * The user event that activated the row (the very object the panel's listener received). The core jumps only if it is the SAME event
   * object as the trusted activation the core captured itself; a script-made click or key event, or an older trusted one, is refused.
   */
  readonly event: Event;
};

/** The core's per-route session as the advanced half sees it: a subscription to route changes (the new route key). */
export interface CoreSession {
  subscribe(listener: (routeKey: string) => void): () => void;
}

export interface CoreHandle {
  readonly v: typeof HANDLE_VERSION;
  send(m: HandleRequest): Promise<unknown>;
  readHint(): PageHint | null;
  readRoute(): HandleRoute | null;
  readonly session: CoreSession;
  navigate(request: NavigateRequest): boolean;
  /** Show the core's stale chip (its Refresh action is the core's own). */
  showStale(): void;
}

const isFn = (x: unknown): x is (...a: unknown[]) => unknown => typeof x === "function";

/** The handle if `raw` satisfies the contract exactly, else null (a version mismatch included). Never throws. */
export function parseCoreHandle(raw: unknown): CoreHandle | null {
  try {
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (o.v !== HANDLE_VERSION) return null;
    const { send, readHint, readRoute, navigate, showStale, session } = o;
    if (!isFn(send) || !isFn(readHint) || !isFn(readRoute) || !isFn(navigate) || !isFn(showStale)) return null;
    if (typeof session !== "object" || session === null) return null;
    const subscribe = (session as Record<string, unknown>).subscribe;
    if (!isFn(subscribe)) return null;
    const s = session as object;
    return Object.freeze({
      v: HANDLE_VERSION,
      send: (m: HandleRequest) => send.call(raw, m) as Promise<unknown>,
      readHint: () => readHint.call(raw) as PageHint | null,
      readRoute: () => readRoute.call(raw) as HandleRoute | null,
      session: Object.freeze({
        subscribe: (l: (routeKey: string) => void) => subscribe.call(s, l) as () => void,
      }),
      navigate: (r: NavigateRequest) => navigate.call(raw, r) as boolean,
      showStale: () => {
        showStale.call(raw);
      },
    });
  } catch {
    return null;
  }
}
