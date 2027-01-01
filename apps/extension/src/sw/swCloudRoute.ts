// Cloud sign-in route for the service worker (CIB-228): builds the message handler from the build-time host pattern, or nothing when the build has
// no Cloud API origin. The one place the worker names the sign-in core, the token and pending stores and the fetch it is given; entrypoints/background.ts
// only routes to the result. Network use is this file's `fetch` default, reached only through a handler that answers the options page alone.

import { createCloudClient, idbTokenStore } from "../cloud/cloudClient";
import { idbOptInStore } from "../cloud/cloudOptIn";
import {
  type CloudDefinition,
  definitionTarget,
  parseDefinitionBody,
  parseProviderBody,
  providerTarget,
} from "../cloud/definitionQuery";
import { createDeviceSignIn, idbPendingStore } from "../cloud/deviceSignIn";
import type { Sender } from "../messages";
import { type CloudReply, parseSessionBody } from "../options/cloudWire";
import { handleCloudSignIn, isCloudMessage } from "./cloudSignIn";

export type { CloudDefinition };
export { isCloudMessage };

/** A lookup that has not answered by then is abandoned: the click ends in the local `unindexed`. Only the definition lookup's requests carry it. */
const LOOKUP_TIMEOUT_MS = 5000;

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
  /** Tests only: the request id of a lookup and its timeout. */
  newId?: () => string;
  timeoutMs?: number;
}

/** The same rule as createCloudOptIn().isEnabled(): the user's flag AND the granted host permission. */
function enabledOf(pattern: string, env: CloudRouteEnv, idb: IDBFactory): () => Promise<boolean> {
  const flag = idbOptInStore(idb);
  return async () => (await flag.get()) && (await env.permissions.contains({ origins: [pattern] }));
}

export type CloudRoute = (message: unknown, sender: Sender) => Promise<CloudReply>;

/** `pattern` is the build-time optional host pattern (`https://host/*`), null when no origin is built in: then there is no handler at all. */
export function createCloudRoute(pattern: string | null, env: CloudRouteEnv): CloudRoute | null {
  if (pattern === null) return null;
  const idb = env.idb ?? indexedDB;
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
    enabled: enabledOf(pattern, env, idb),
    signIn,
  };
  return (message, sender) => handleCloudSignIn(deps, message, sender);
}

/**
 * The signed-in definition lookup (CIB-228), or null when the build has no Cloud origin. Sequence for one click: the session (exactly one
 * workspace, else no query), the provider (it must be `cloud` and pinned at the commit the page shows), then ONE query whose reply must echo that
 * commit and file. Cloud being turned off or the user signing out is re-checked after every await and drops the answer. A 401 is handled by the
 * client (one clock-resync retry, then the token is dropped), after which `ready()` is false and nothing is requested. No retry, no timer other
 * than the per-request abort, and nothing is kept between lookups (the session is read per lookup).
 */
export function createCloudDefinition(pattern: string | null, env: CloudRouteEnv): CloudDefinition | null {
  if (pattern === null) return null;
  const idb = env.idb ?? indexedDB;
  const enabled = enabledOf(pattern, env, idb);
  const tokens = idbTokenStore(idb);
  const send = env.fetch ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = env.timeoutMs ?? LOOKUP_TIMEOUT_MS;
  const client = createCloudClient({
    baseUrl: pattern.replace(/\/\*$/, ""),
    fetch: (input, init) => send(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
    now: env.now ?? Date.now,
    tokenStore: tokens,
  });
  const newId = env.newId ?? (() => crypto.randomUUID());
  const ready = async (): Promise<boolean> =>
    (await enabled().catch(() => false)) && (await tokens.get().catch(() => undefined)) !== undefined;
  const get = async (target: string): Promise<unknown> => {
    const res = await client.request("GET", target);
    return res.kind === "ok" ? res.body : undefined;
  };
  return {
    ready,
    async find(q) {
      try {
        if (!(await ready())) return null;
        const session = parseSessionBody(await get("/auth/device/session"));
        const only = session?.workspaces.length === 1 ? session.workspaces[0] : undefined;
        if (only === undefined || !(await ready())) return null;
        const provider = parseProviderBody(await get(providerTarget(only.id, q.repoId)));
        const pinned = provider?.provider === "cloud" ? provider.pinned : undefined;
        if (pinned === undefined || pinned.sha !== q.sha || !(await ready())) return null;
        const body = await get(
          definitionTarget({
            workspaceId: only.id,
            repoId: q.repoId,
            keyDigest: pinned.keyDigest,
            path: q.path,
            line: q.line,
            col: q.col,
            rid: newId(),
          }),
        );
        const target = parseDefinitionBody(body, { sha: pinned.sha, path: q.path });
        return (await ready()) ? target : null;
      } catch {
        return null;
      }
    },
  };
}
