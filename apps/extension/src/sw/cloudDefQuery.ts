// Worker side of the Cloud definition query (CIB-228): answers `{kind: "cloudDef", href, observed, line, col}` from the content script of the page
// the href names, and from nobody else. The content script claims its local answer was `unindexed`; this handler does not believe it. In order,
// each step ending in the local `unindexed` reply: (1) Cloud is ready (build origin, opt-in on with the host permission, a token): checked FIRST so
// that a Cloud-off build spends no GitHub API call, (2) the commit the page shows is the commit the repository reports now, through the same
// budgeted resolution as the shard query (a private or unavailable repository ends here: no GitHub credential exists in this extension),
// (3) a language this build analyses, (4) no local snapshot of that commit exists (complete, partial or of another analyzer version), (5) the query.
// The reply names the commit and path this worker verified; the path always comes from the worker's own resolution, never from the request.

import { languageOfPath } from "../analyzer/analysisKey";
import type { CloudDefinition } from "../cloud/definitionQuery";
import { type CloudDefReply, parseCloudDefRequest } from "../cloudDefMessages";
import { type Sender, validateSender } from "../messages";
import { resolveDisplayed, type ShardQueryDeps } from "./shardQuery";

export type CloudDefDeps = ShardQueryDeps & { cloud: CloudDefinition };

const UNINDEXED: CloudDefReply = { ok: true, status: "unindexed" };

/** Never rejects: an unexpected failure of any dependency is `unindexed`. */
export async function handleCloudDef(deps: CloudDefDeps, message: unknown, sender: Sender): Promise<CloudDefReply> {
  try {
    const ticket = deps.tips.arrive(); // arrival order for the tip single flight: before any await
    const parsed = parseCloudDefRequest(message);
    if (parsed === null) return { ok: false, reason: "bad-href" };
    const { request, route } = parsed;
    if (!validateSender(sender, deps.runtimeId, request.href)) return { ok: false, reason: "forbidden" };
    if (!(await deps.cloud.ready())) return UNINDEXED;
    const displayed = await resolveDisplayed(deps, route, request.observed, sender, ticket);
    if (!displayed.ok) return UNINDEXED;
    const { repoId, identity } = displayed;
    const language = languageOfPath(identity.path);
    if (language === null || (language === "python" && deps.pythonEnabled !== true)) return UNINDEXED;
    const store = await deps.openStore();
    let local: boolean;
    try {
      local = (await store.list({ includePartial: true })).some(
        (e) => e.key.host === "github.com" && e.key.repoId === repoId && e.key.sha === identity.sha,
      );
    } finally {
      store.close();
    }
    if (local) return UNINDEXED;
    const target = await deps.cloud.find({
      repoId,
      sha: identity.sha,
      path: identity.path,
      line: request.line,
      col: request.col,
    });
    return target === null ? UNINDEXED : { ok: true, status: "cloud", sha: identity.sha, path: identity.path, target };
  } catch {
    return UNINDEXED;
  }
}
