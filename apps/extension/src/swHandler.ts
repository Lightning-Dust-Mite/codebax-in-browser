// Service-worker request handler (threat model T2/T3, CIB-25): the one place that turns a content-script message into a
// verified snapshot. Order is fixed and every step fails closed: parse the request (it carries only a href), check the sender
// (our own content script, top frame, the page it names), resolve the commit through the repository API, bind the route to
// that commit, and only then download the snapshot for the SHA the service worker decided. The page never supplies a SHA, and
// the reply carries identity and coverage only, never file contents. Stateless: nothing is kept between calls.
//
// Not wired to an indexer yet (CIB-28/29): the answer says a verified snapshot was read, not that definitions are available.

import { parseRequest, type Sender, validateSender } from "./messages";
import { type GithubApi, resolveRoute } from "./refResolver";
import { identifyCommit } from "./snapshot";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./snapshot/identity";
import type { Coverage, LoadOptions, LoadOutcome } from "./snapshotLoader";

export type SwDeps = {
  /** Fresh adapter per resolution: its repository-id pin must not outlive one request. */
  createApi: () => GithubApi;
  load: (identity: SnapshotIdentity, options?: LoadOptions) => Promise<LoadOutcome>;
  runtimeId: string;
  signal?: AbortSignal;
};

export type Refused =
  | "bad-request"
  | "forbidden"
  | "missing"
  | "rate-limited"
  | "unavailable"
  | "ambiguous"
  | "unverified"
  | "ambiguous-ref"
  | "ref-mismatch"
  | "load-failed";

/**
 * What the reply carries about coverage: counts and flags only. `skipped` (paths from the archive) is attacker-controlled text and
 * is stripped here, so nothing an archive says about itself reaches the content script.
 */
export type ReplyCoverage = Omit<Coverage, "skipped" | "skippedTruncated">;

export type SwAnswer =
  | { ok: true; identity: { repoId: number; sha: string; path: string; branch?: string }; coverage: ReplyCoverage }
  | { ok: false; reason: Refused; detail?: string };

function replyCoverage(c: Coverage): ReplyCoverage {
  const { skipped: _paths, skippedTruncated: _truncated, ...counts } = c;
  return counts;
}

const refuse = (reason: Refused, detail?: string): SwAnswer =>
  detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };

/** Never rejects: an unexpected failure of any dependency is `unavailable`. */
export async function handleMessage(deps: SwDeps, message: unknown, sender: Sender): Promise<SwAnswer> {
  try {
    const parsed = parseRequest(message);
    if (parsed === null) return refuse("bad-request");
    if (!validateSender(sender, deps.runtimeId, parsed.request.href)) return refuse("forbidden");
    const { route } = parsed;
    const resolved = await resolveRoute(route, deps.createApi());
    if (!resolved.ok) return refuse(resolved.reason);
    const identity = identifyCommit(route, resolved.resolution);
    if (!identity.ok) return refuse(identity.reason);
    // The verified identity the extractor binds the archive to: repository id from the API, commit from identifyCommit.
    const bound = makeSnapshotIdentity({
      repoId: resolved.repoId,
      owner: route.owner,
      repo: route.repo,
      sha: identity.sha,
    });
    if (bound === null) return refuse("unverified");
    const loaded = await deps.load(bound, deps.signal === undefined ? {} : { signal: deps.signal });
    if (!loaded.ok) return refuse("load-failed", loaded.reason);
    return {
      ok: true,
      identity: {
        repoId: resolved.repoId,
        sha: identity.sha,
        path: identity.path,
        ...(identity.branch === undefined ? {} : { branch: identity.branch }),
      },
      coverage: replyCoverage(loaded.coverage),
    };
  } catch {
    return refuse("unavailable");
  }
}
