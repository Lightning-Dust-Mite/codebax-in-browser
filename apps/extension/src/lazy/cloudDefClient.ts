// Content-script half of the Cloud definition query (CIB-228): ONE `{kind: "cloudDef", ...}` message per click on an unindexed file, and a
// strict validation of whatever comes back. The answer is used only if it names exactly the commit and the file the page displays. Every
// failure, including a rejected channel, is `null` (the local `unindexed` stands): no retry, no timer, and nothing is stored here.

import { type CloudDefRequest, parseCloudDefReply } from "../cloudDefMessages";
import { parseGithubUrl } from "../route";
import type { DefinitionTarget } from "./lookup";
import type { PageHint } from "./pageHint";
import type { RuntimePort, ShardIdentity } from "./transport";

export type CloudDefHit = { readonly target: DefinitionTarget; readonly identity: ShardIdentity };

/** Asked by the shard client on a click whose local answer is `unindexed`; never rejects. */
export type CloudSource = (
  href: string,
  hint: PageHint | null,
  line: number,
  start: number,
) => Promise<CloudDefHit | null>;

export async function requestCloudDef(
  port: RuntimePort,
  href: string,
  hint: PageHint | null,
  line: number,
  start: number,
): Promise<CloudDefHit | null> {
  if (hint === null || parseGithubUrl(href) === null) return null; // nothing is sent: no answer could be bound to the displayed commit
  try {
    const request: CloudDefRequest = { kind: "cloudDef", href, observed: hint.sha, line, col: start };
    const reply = parseCloudDefReply(await port.sendMessage(request));
    if (reply === null || !reply.ok || reply.status !== "cloud") return null;
    if (reply.sha !== hint.sha || reply.path !== hint.path) return null;
    const { path, line: tl, column } = reply.target;
    return { target: { path, line: tl, start: column }, identity: Object.freeze({ sha: reply.sha, path: reply.path }) };
  } catch {
    return null;
  }
}
