// Cloud sign-in route for the service worker (CIB-228): builds the message handler from the build-time host pattern, or nothing when the build has
// no Cloud API origin. The one place the worker names the sign-in core, the token and pending stores and the fetch it is given; entrypoints/background.ts
// only routes to the result. Network use is this file's `fetch` default, reached only through a handler that answers the options page alone.

import { idbTokenStore } from "../cloud/cloudClient";
import { idbOptInStore } from "../cloud/cloudOptIn";
import { createDeviceSignIn, idbPendingStore } from "../cloud/deviceSignIn";
import type { Sender } from "../messages";
import type { CloudReply } from "../options/cloudWire";
import { handleCloudSignIn, isCloudMessage } from "./cloudSignIn";

export { isCloudMessage };

export interface CloudRouteEnv {
  runtimeId: string;
  /** `runtime.getURL("options.html")`. */
  optionsUrl: string;
  /** The slice of `chrome.permissions` the worker reads; it never requests or removes a permission. */
  permissions: { contains(query: { origins: string[] }): Promise<boolean> };
  /** Tests only: the IndexedDB the three stores use, and the fetch and clock. */
  idb?: IDBFactory;
  fetch?: typeof fetch;
  now?: () => number;
}

export type CloudRoute = (message: unknown, sender: Sender) => Promise<CloudReply>;

/** `pattern` is the build-time optional host pattern (`https://host/*`), null when no origin is built in: then there is no handler at all. */
export function createCloudRoute(pattern: string | null, env: CloudRouteEnv): CloudRoute | null {
  if (pattern === null) return null;
  const idb = env.idb ?? indexedDB;
  const flag = idbOptInStore(idb);
  const signIn = createDeviceSignIn({
    baseUrl: pattern.replace(/\/\*$/, ""),
    fetch: env.fetch ?? globalThis.fetch.bind(globalThis),
    now: env.now ?? Date.now,
    tokenStore: idbTokenStore(idb),
    pending: idbPendingStore(idb),
  });
  const deps = {
    runtimeId: env.runtimeId,
    optionsUrl: env.optionsUrl,
    // The same rule as createCloudOptIn().isEnabled(): the user's flag AND the granted host permission.
    enabled: async () => (await flag.get()) && (await env.permissions.contains({ origins: [pattern] })),
    signIn,
  };
  return (message, sender) => handleCloudSignIn(deps, message, sender);
}
