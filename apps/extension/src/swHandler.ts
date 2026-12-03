// Service-worker request handler (threat model T2/T3, CIB-25): the one place that turns a content-script message into a
// verified snapshot. Order is fixed and every step fails closed: parse the request (it carries only a href), check the sender
// (our own content script, top frame, the page it names), resolve the commit through the repository API, bind the route to
// that commit, and only then download the snapshot for the SHA the service worker decided. The page never supplies a SHA, and
// the reply carries identity and coverage only, never file contents. Stateless: nothing is kept between calls.
//
// The reply also carries an analysis verdict summary (CIB-28): the language is decided from the file path BEFORE any download, so
// an unsupported language (Python while its switch is off) is answered `unavailable` without fetching the archive. A verdict is a summary only (status,
// counts, reasons): never shards, never archive paths.

import { languageOfPath } from "./analyzer/analysisKey";
import type { AnalysisReply, AnalyzeSnapshot } from "./analyzer/swAnalysis";
import { parseRequest, type Sender, validateSender } from "./messages";
import { type GithubApi, resolveRoute } from "./refResolver";
import { identifyCommit } from "./snapshot";
import { makeSnapshotIdentity, type SnapshotIdentity } from "./snapshot/identity";
import type { Coverage, LoadOptions, LoadOutcome } from "./snapshotLoader";

export type SwDeps = {
  /** Fresh adapter per resolution: its repository-id pin must not outlive one request. */
  createApi: () => GithubApi;
  load: (identity: SnapshotIdentity, options?: LoadOptions) => Promise<LoadOutcome>;
  /** Turns a loaded snapshot into a verdict summary. Never rejects. Called only for a supported language and a successful load. */
  analyze: AnalyzeSnapshot;
  runtimeId: string;
  /** Cancels the load and the analysis (and its retry sleeps). Not wired in production, see `background.ts`. */
  signal?: AbortSignal;
  /**
   * The single switch for Python (CIB-29, ADR-0010 decision 8). Off (absent or false): a `.py`/`.pyi` page is answered
   * `unsupported-language` before any download, exactly as before. On: it is loaded and analysed as `python`. Production wires it from
   * `PYTHON_ANALYSIS_ENABLED` (swWiring.ts), which stays false until the offscreen Python worker is wired.
   */
  pythonEnabled?: boolean;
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
  | {
      ok: true;
      identity: { repoId: number; sha: string; path: string; branch?: string };
      /** Absent when nothing was downloaded (unsupported language). */
      coverage?: ReplyCoverage;
      /**
       * `ok: true` only means the snapshot identity was verified, NOT that the snapshot was analysed. Consumers must key on
       * `analysisStatus` (equal to `analysis.status`) and treat anything but "complete" as no answer.
       */
      analysisStatus: AnalysisReply["status"];
      analysis: AnalysisReply;
    }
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
    const replyIdentity = {
      repoId: resolved.repoId,
      sha: identity.sha,
      path: identity.path,
      ...(identity.branch === undefined ? {} : { branch: identity.branch }),
    };
    const language = languageOfPath(identity.path);
    if (language === null || (language === "python" && deps.pythonEnabled !== true))
      return {
        ok: true,
        identity: replyIdentity,
        analysisStatus: "unavailable",
        analysis: { status: "unavailable", reason: "unsupported-language" },
      };
    const loaded = await deps.load(bound, deps.signal === undefined ? {} : { signal: deps.signal });
    if (!loaded.ok) return refuse("load-failed", loaded.reason);
    const analysis = await deps.analyze({
      identity: bound,
      language,
      files: loaded.files,
      coverage: loaded.coverage,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    return {
      ok: true,
      identity: replyIdentity,
      coverage: replyCoverage(loaded.coverage),
      analysisStatus: analysis.status,
      analysis,
    };
  } catch {
    return refuse("unavailable");
  }
}
