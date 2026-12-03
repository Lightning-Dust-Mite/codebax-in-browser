// Route watching for the dormant bootstrap (ADR-0002 decision 1, CIB-27). GitHub navigates without page loads, so the bootstrap
// must notice a soft navigation to a supported file view WITHOUT polling: it listens to the Navigation API only. When that API is
// absent it stays dormant and does nothing (no `setInterval` fallback: WXT's own location watcher polls every second, which the
// idle budget forbids). Pure: the navigation object and the href source are parameters.

import { type BlobRoute, parseGithubUrl } from "./route";

export type NavigationEventLike = { readonly isTrusted?: boolean };

export interface NavigationLike {
  addEventListener(type: "currententrychange", listener: (event: NavigationEventLike) => void): void;
  removeEventListener(type: "currententrychange", listener: (event: NavigationEventLike) => void): void;
}

/** Same document, same file view: ignores the fragment (`#L10`) and query so scrolling to a line is not a "new route". */
export function routeKey(route: BlobRoute | null): string | null {
  return route === null ? null : `${route.owner}/${route.repo}/${route.refAndPath}`;
}

/**
 * Calls `onRoute` once with the current route, then again only when the supported route actually changes (including leaving
 * to `null`). Returns a stop function. With no Navigation API it never calls `onRoute` after the first call and installs nothing.
 */
export function watchRoute(
  nav: NavigationLike | undefined,
  getHref: () => string,
  onRoute: (route: BlobRoute | null) => void,
): () => void {
  const first = parseGithubUrl(getHref());
  let last = routeKey(first);
  // Install the listener before the first report, so a throwing first callback cannot leave the watcher deaf.
  if (nav !== undefined) nav.addEventListener("currententrychange", listener);
  onRoute(first);
  return nav === undefined ? () => undefined : () => nav.removeEventListener("currententrychange", listener);

  // A page script can dispatch a synthetic `currententrychange`; only browser-produced events (isTrusted) are acted on (ADR-0009 T-L3).
  function listener(event: NavigationEventLike): void {
    if (event.isTrusted !== true) return;
    const route = parseGithubUrl(getHref());
    const key = routeKey(route);
    if (key === last) return;
    last = key;
    onRoute(route);
  }
}
