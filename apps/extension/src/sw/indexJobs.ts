// Index jobs handler (CIB-26 P3; service-worker side only, no client yet). Handles the three messages of `indexMessages.ts` on top of the
// registry of `indexRegistry.ts`. Order of an `index` request, each step fail closed and BEFORE any download:
//   1 parse (malformed -> `bad-href`), 2 sender check and a numeric tab id (`forbidden`), 3 no `observed` key -> `identity-unverifiable`
//   (0 API calls), 4 a job already running -> `busy` (0 API calls), 5 `resolveDisplayed` (shared with the shard and usages queries): SHA URL
//   whose `observed` is not its SHA -> `stale`; per-route bound; ONE budgeted tip/commit read (a refused budget is `too-many-requests`,
//   a cool-down `rate-limited`); resolved commit not `observed` -> `stale`; 6 language, 7 start the job and reply `started` at once.
// The hint only ever makes this module REFUSE (ADR-0013). The job runs detached: the reply does not wait for it. Status and cancel
// carry no href: own content script, top frame, github.com page, numeric tab, then tab equality with the job (registry).
//
// Progress is real or absent: download bytes (total only with Content-Length), the extracting phase, and for indexing the
// indexer's own `done` of `total` files (first the kept-file count as `total` with no `done`, until the first count arrives; for
// Python that count is the kept .py/.pyi files only).

import { languageOfPath } from "../analyzer/analysisKey";
import type { AnalyzeSnapshot } from "../analyzer/swAnalysis";
import { type Sender, validateSender } from "../messages";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import type { LoadOptions, LoadOutcome } from "../snapshotLoader";
import {
  type CancelReply,
  type IndexFailure,
  type IndexReply,
  isIndexMessage,
  type JobStatus,
  parseCancelReply,
  parseIndexReply,
  parseIndexRequest,
  parseJobRequest,
  parseStatusReply,
  parseUnhintedIndexRequest,
  type StatusReply,
} from "./indexMessages";
import { cancelled, failed, type IndexJobs, type JobControl } from "./indexRegistry";
import { resolveDisplayed, type ShardQueryDeps } from "./shardQuery";

export type IndexDeps = ShardQueryDeps & {
  load: (identity: SnapshotIdentity, options?: LoadOptions) => Promise<LoadOutcome>;
  analyze: AnalyzeSnapshot;
  /** ONE registry for the worker lifetime. */
  jobs: IndexJobs;
};

/** A machine reason that passes the wire parser; anything else is the generic one. */
const reasonOf = (r: string): string => (/^[a-z][a-z0-9-]{0,39}$/.test(r) ? r : "unavailable");

const PY_SOURCE = /\.pyi?$/;
const pythonFileCount = (files: ReadonlyMap<string, unknown>): number => {
  let n = 0;
  for (const k of files.keys()) if (PY_SOURCE.test(k)) n++;
  return n;
};

/** The job body: download and extract, then analyse. Real progress only; every exit is a terminal status. */
async function runIndex(
  deps: IndexDeps,
  identity: SnapshotIdentity,
  language: NonNullable<ReturnType<typeof languageOfPath>>,
  control: JobControl,
): Promise<JobStatus> {
  const { signal } = control;
  const loaded = await deps.load(identity, {
    signal,
    onProgress: (p) => {
      if (p.phase === "extracting") return control.set({ phase: "extracting", unit: "none" });
      // A header smaller than the bytes seen is not a total (never report done above total).
      const total = p.total !== undefined && p.done <= p.total ? { total: p.total } : {};
      control.set({ phase: "downloading", unit: "bytes", done: p.done, ...total });
    },
  });
  if (!loaded.ok) return signal.aborted || loaded.reason === "aborted" ? cancelled : failed(reasonOf(loaded.reason));
  if (signal.aborted) return cancelled;
  // N is the kept-file count (real; for Python the .py/.pyi files only); `done` is absent until the offscreen indexer reports counts.
  control.set({
    phase: "indexing",
    unit: "files",
    total: language === "python" ? pythonFileCount(loaded.files) : loaded.files.size,
  });
  const analysis = await deps.analyze({
    identity,
    language,
    files: loaded.files,
    coverage: loaded.coverage,
    signal,
    onCancel: control.onCancel,
    onProgress: (done, total) => control.set({ phase: "indexing", unit: "files", done, total }),
  });
  switch (analysis.status) {
    case "complete":
      // Built but not kept (the store refused or could not be opened): a later lookup would answer unindexed, so never claim complete.
      if (!analysis.cached) return failed("not-stored");
      return { phase: "complete", unit: "none", indexed: analysis.indexed, skipped: analysis.skipped };
    case "partial":
      return { phase: "partial", unit: "none", indexed: analysis.indexed, skipped: analysis.skipped };
    case "unavailable":
      return signal.aborted || analysis.reason === "cancelled" ? cancelled : failed(reasonOf(analysis.reason));
  }
}

const tabOf = (sender: Sender): number | undefined => {
  const id = (sender.tab as { id?: unknown } | undefined)?.id;
  return typeof id === "number" && Number.isSafeInteger(id) ? id : undefined;
};

/** Status and cancel carry no href: our own content script, top frame, a github.com page and a numeric tab. */
function jobTab(sender: Sender, runtimeId: string): number | undefined {
  if (runtimeId === "" || sender.id !== runtimeId || sender.frameId !== 0 || typeof sender.url !== "string")
    return undefined;
  try {
    if (new URL(sender.url).origin !== "https://github.com") return undefined;
  } catch {
    return undefined;
  }
  return tabOf(sender);
}

const fail = (reason: IndexFailure): IndexReply => ({ ok: false, reason });

async function handleIndex(deps: IndexDeps, message: unknown, sender: Sender): Promise<IndexReply> {
  const ticket = deps.tips.arrive(); // arrival order for the tip single flight: before any await
  const hinted = parseIndexRequest(message);
  const parsed = hinted ?? parseUnhintedIndexRequest(message);
  if (parsed === null) return fail("bad-href");
  const tab = tabOf(sender);
  if (!validateSender(sender, deps.runtimeId, parsed.request.href) || tab === undefined) return fail("forbidden");
  if (hinted === null) return fail("identity-unverifiable");
  if (deps.jobs.busy()) return fail("busy");
  const displayed = await resolveDisplayed(deps, hinted.route, hinted.request.observed, sender, ticket);
  if (!displayed.ok) return fail(displayed.reason);
  const { repoId, identity } = displayed;
  const language = languageOfPath(identity.path);
  if (language === null || (language === "python" && deps.pythonEnabled !== true)) return fail("unsupported-language");
  const bound = makeSnapshotIdentity({ repoId, owner: hinted.route.owner, repo: hinted.route.repo, sha: identity.sha });
  if (bound === null) return fail("unavailable");
  const endBuild = deps.stats?.startBuild();
  const jobId = deps.jobs.start(tab, (control) =>
    runIndex(deps, bound, language, control).then(
      (final) => {
        endBuild?.(final);
        return final;
      },
      (e: unknown) => {
        endBuild?.(failed("internal-error"));
        throw e;
      },
    ),
  );
  if (jobId === undefined) return fail("busy"); // another request won the slot during the commit resolution
  return (
    parseIndexReply({ ok: true, status: "started", jobId, sha: identity.sha, path: identity.path }) ??
    fail("unavailable")
  );
}

/** Never rejects. Routes `index`, `indexStatus` and `indexCancel`; every reply passes the matching wire parser. */
export async function handleIndexMessage(
  deps: IndexDeps,
  message: unknown,
  sender: Sender,
): Promise<IndexReply | StatusReply | CancelReply> {
  const kind = isIndexMessage(message) ? (message as { kind: string }).kind : "";
  try {
    if (kind === "index") return await handleIndex(deps, message, sender);
    const req = parseJobRequest(message);
    if (req === null || req.kind !== kind) return { ok: false, reason: "bad-href" };
    const tab = jobTab(sender, deps.runtimeId);
    if (tab === undefined) return { ok: false, reason: "forbidden" };
    if (req.kind === "indexCancel") {
      const outcome = await deps.jobs.cancel(tab, req.jobId);
      return (
        parseCancelReply({ ok: true, status: "cancel", jobId: req.jobId, outcome }) ?? {
          ok: false,
          reason: "forbidden",
        }
      );
    }
    const status = deps.jobs.status(tab, req.jobId);
    const reply =
      status === undefined
        ? { ok: true, status: "unknown", jobId: req.jobId }
        : { ok: true, status: "job", jobId: req.jobId, ...status };
    return parseStatusReply(reply) ?? { ok: true, status: "unknown", jobId: req.jobId };
  } catch {
    return kind === "index" ? fail("unavailable") : { ok: false, reason: "forbidden" };
  }
}
