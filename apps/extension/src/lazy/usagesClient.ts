// Find-usages client (CIB-31 slice B, ADR-0012 section 11 "Client acceptance"; NOT wired: nothing imports this file, so no bundle, the lazy
// chunk included, contains it). ONE `{kind: "usages", ...}` request per page of results, and a strict validation of whatever comes back.
// The service worker is not trusted. A reply is used only after parseUsagesReply (exact shape and page invariants) and only if it
// names exactly the commit the page displays (`sha === hint.sha`), exactly the declaring file asked for (`path === target.path`, no
// suffix or case-folded match) and exactly the page asked for. Every other outcome is a non-navigating result: rows are never produced
// for a reply that fails a check, and never for a state other than `usages` or `partial`. A reply that arrives after the route changed
// is dropped. The client is stateless: pages of different hints cannot be merged because no page is kept.

import type { UsagesState } from "../analyzer/refCoverage";
import { parseUsagesReply, parseUsagesRequest, type UsageRow } from "../usagesMessages";
import type { PageHint } from "./pageHint";
import type { ChunkPort } from "./port";

export type UsagesArgs = {
  /** The page URL of the displayed file. */
  href: string;
  /** The page-observed commit (pageHint.ts) read for THIS request: it is sent as `observed` and every reply must echo `hint.sha`. */
  hint: PageHint;
  /** The declaring file and the position of the symbol's name, as the lookup resolved them. */
  target: { path: string; line: number; start: number };
  page: number;
  /** The route identity the caller captured when the user asked; the result is dropped if `currentRoute()` differs after the await. */
  route: string;
};

export type UsagesResult =
  | {
      status: "usages";
      state: UsagesState;
      total: number;
      page: number;
      rows: UsageRow[];
      /** The {sha, declaring path} the reply named, accepted only after it equalled the commit and file asked for. Exact keys. */
      identity: { readonly sha: string; readonly path: string };
    }
  | { status: "unindexed" }
  | { status: "stale" }
  | { status: "unavailable" };

const UNAVAILABLE: UsagesResult = { status: "unavailable" };

export async function requestUsages(
  port: ChunkPort,
  args: UsagesArgs,
  currentRoute: () => string,
): Promise<UsagesResult> {
  try {
    // The caller's objects are read ONCE, before anything is sent; every later comparison uses these snapshots, never a re-read.
    const { href, hint, target, page, route } = args;
    const sha = hint.sha;
    const path = target.path;
    const request = {
      kind: "usages" as const,
      href,
      observed: sha,
      path,
      line: target.line,
      start: target.start,
      page,
    };
    // Nothing is sent for a request the worker would refuse as malformed, or for a route that is no longer the one asked about.
    if (parseUsagesRequest(request) === null || currentRoute() !== route) return UNAVAILABLE;
    const reply = parseUsagesReply(await port.sendMessage(request));
    if (currentRoute() !== route || reply === null) return UNAVAILABLE; // a reply for an older route is discarded
    if (!reply.ok) return reply.reason === "stale" ? { status: "stale" } : UNAVAILABLE; // identity-unverifiable and the rest: no answer
    if (reply.status === "unindexed") return { status: "unindexed" };
    if (reply.sha !== sha || reply.path !== path || reply.page !== page) return UNAVAILABLE;
    const withRows = reply.state === "usages" || reply.state === "partial";
    return {
      status: "usages",
      state: reply.state,
      total: reply.total,
      page: reply.page,
      rows: withRows ? reply.rows : [],
      identity: Object.freeze({ sha: reply.sha, path: reply.path }),
    };
  } catch {
    return UNAVAILABLE; // closed channel, invalidated extension context, a throwing getter or route reader, or a synchronous throw
  }
}
