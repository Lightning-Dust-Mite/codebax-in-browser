// Store-only find-usages query (CIB-31, ADR-0012 section 11, ADR-0013, DATA-RETENTION.md section 5). Answers
// `{kind: "usages", href, observed, path, line, start, page}` from the CBXR and coverage record of ONE exact complete snapshot. Like
// `handleShardQuery` it has no loader, analyzer or offscreen dependency: it cannot download, analyse or start anything. Order, each
// step fail closed and non-navigating:
//   1 parse (a malformed field is `bad-href`), 2 sender check, 3 no `observed` key -> `identity-unverifiable` (0 API calls),
//   4 to 7 `resolveDisplayed` (shared with the shard query): SHA URL whose `observed` is not the URL's SHA -> `stale`; per-route bound
//     and ONE budgeted commit resolution, a branch tip read fresh after this request arrived; resolved commit not `observed` -> `stale`,
//   8 language of the declaring `path`, 9 exact snapshot key (zero or several matches -> `unindexed`; a snapshot stored as an explicitly
//     PARTIAL index answers `unknown` with no rows and reads nothing, ADR-0007 A6 and A8: never rows, never `none`), 10 `readRefs`,
//   11 `usagesState` computed here from the symbol at (line, start), 12 one page of rows; the reply echoes `sha` and `path`.
// The hint only ever makes this module REFUSE. Rows are paths and positions only: no source text is read, stored or sent. The reply is
// validated with the wire parser before it is returned, so the worker can never send a shape its own client would refuse.

import { languageOfPath } from "../analyzer/analysisKey";
import { type RefLookup, usagesState } from "../analyzer/refCoverage";
import { type Sender, validateSender } from "../messages";
import { usagesOf } from "../refShard";
import { readRefs } from "../store/refRead";
import {
  parseUnhintedUsagesRequest,
  parseUsagesReply,
  parseUsagesRequest,
  USAGES_PAGE_SIZE,
  type UsageRow,
  type UsagesFailure,
  type UsagesReply,
} from "../usagesMessages";
import { analyzerFor, exactSnapshot, resolveDisplayed, type ShardQueryDeps } from "./shardQuery";

const fail = (reason: UsagesFailure): UsagesReply => ({ ok: false, reason });
export type UsagesQueryDeps = ShardQueryDeps;

/** Never rejects: an unexpected failure of any dependency is `unavailable`. */
export async function handleUsagesQuery(deps: UsagesQueryDeps, message: unknown, sender: Sender): Promise<UsagesReply> {
  try {
    const ticket = deps.tips.arrive(); // arrival order for the tip single flight: before any await
    const hinted = parseUsagesRequest(message);
    const parsed = hinted ?? parseUnhintedUsagesRequest(message);
    if (parsed === null) return fail("bad-href");
    if (!validateSender(sender, deps.runtimeId, parsed.request.href)) return fail("forbidden");
    if (hinted === null) return fail("identity-unverifiable");
    const { route } = hinted;
    const { observed, path, line, start, page } = hinted.request;
    const displayed = await resolveDisplayed(deps, route, observed, sender, ticket);
    if (!displayed.ok) return fail(displayed.reason);
    const language = languageOfPath(path);
    if (language === null || (language === "python" && deps.pythonEnabled !== true))
      return fail("unsupported-language");
    const store = await deps.openStore();
    try {
      const entry = await exactSnapshot(store, displayed.repoId, displayed.identity.sha, analyzerFor(language));
      if (entry === undefined) {
        deps.stats?.miss();
        return { ok: true, status: "unindexed" };
      }
      if (entry.completeness === "partial") {
        const unknown: UsagesReply = {
          ok: true,
          status: "usages",
          sha: displayed.identity.sha,
          path,
          state: "unknown",
          total: 0,
          page,
          rows: [],
        };
        return parseUsagesReply(unknown) ?? fail("unavailable");
      }
      const read = await readRefs(store, entry.key, path, deps.decoded?.decode);
      if (read.shard === undefined) deps.stats?.miss();
      else deps.stats?.hit();
      const hit = read.shard === undefined ? null : usagesOf(read.shard, line, start);
      const count = hit === null ? 0 : hit.rows.length / 4;
      const lookup: RefLookup =
        read.shard === undefined
          ? { shard: false }
          : { shard: true, symbol: hit === null ? null : { rowCount: count, partial: hit.partial } };
      const state = usagesState(read.coverage, lookup);
      const withRows = state === "usages" || state === "partial";
      const rows: UsageRow[] = [];
      if (withRows && hit !== null && read.shard !== undefined) {
        const first = page * USAGES_PAGE_SIZE;
        for (let i = first; i < Math.min(count, first + USAGES_PAGE_SIZE); i++) {
          const [p, l, s, e] = hit.rows.subarray(4 * i, 4 * i + 4) as unknown as [number, number, number, number];
          rows.push({ path: read.shard.paths[p] as string, line: l, start: s, end: e });
        }
      }
      const reply: UsagesReply = {
        ok: true,
        status: "usages",
        sha: displayed.identity.sha,
        path,
        state,
        total: withRows ? count : 0,
        page,
        rows,
      };
      return parseUsagesReply(reply) ?? fail("unavailable");
    } finally {
      store.close();
    }
  } catch {
    return fail("unavailable");
  }
}
