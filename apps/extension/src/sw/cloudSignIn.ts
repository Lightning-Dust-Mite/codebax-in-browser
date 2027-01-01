// Cloud sign-in channel, worker side (CIB-228). Four messages, `cloudSignIn`, `cloudCheck`, `cloudSignOut` and `cloudSession` (options/cloudWire.ts), answered ONLY
// to the extension's own options page (isOptionsPageSender), before the body is parsed. Every network call lives here, behind the opt-in: with Cloud
// off, sign-in, check and session answer `off` and make no request. Not imported by any entrypoint yet; `enabled` and the sign-in core are injected.

import type { DeviceSignIn } from "../cloud/deviceSignIn";
import type { Sender } from "../messages";
import {
  type CloudReply,
  isCloudMessage,
  parseCloudReply,
  parseCloudRequest,
  parseSessionBody,
} from "../options/cloudWire";
import { isOptionsPageSender } from "./optionsJob";

export { isCloudMessage };

export type CloudSignInDeps = {
  runtimeId: string;
  /** `runtime.getURL("options.html")`; empty when unknown, which answers every sender `forbidden`. */
  optionsUrl: string;
  /** The opt-in (flag AND host permission), read on every request. */
  enabled: () => Promise<boolean>;
  signIn: DeviceSignIn;
};

const error: CloudReply = { ok: true, v: 1, state: "error" };

/** Never rejects. Every reply passes the strict reply parser, so no field outside the wire shape can leave. */
export async function handleCloudSignIn(deps: CloudSignInDeps, message: unknown, sender: Sender): Promise<CloudReply> {
  try {
    if (!isOptionsPageSender(sender, deps.runtimeId, deps.optionsUrl)) return { ok: false, reason: "forbidden" };
    const req = parseCloudRequest(message);
    if (req === null) return { ok: false, reason: "bad-request" };
    const on = await deps.enabled().catch(() => false);
    if (req.kind === "cloudSignOut") {
      await deps.signIn.signOut(on);
      return { ok: true, v: 1, state: "signed-out" };
    }
    if (!on) return { ok: true, v: 1, state: "off" };
    if (req.kind === "cloudSession") return await sessionReply(deps);
    const view = await (req.kind === "cloudSignIn" ? deps.signIn.start() : deps.signIn.check());
    return parseCloudReply({ ok: true, v: 1, ...view }) ?? error;
  } catch {
    return error;
  }
}

/** The one lookup behind Refresh: a 401 is `signed-out` (the client has dropped the token), any other failure leaves the token alone. */
async function sessionReply(deps: CloudSignInDeps): Promise<CloudReply> {
  const res = await deps.signIn.session();
  if (res.kind === "signed-out") return { ok: true, v: 1, state: "signed-out" };
  if (res.kind === "try-later") return { ok: true, v: 1, state: "try-later" };
  const view = res.kind === "ok" ? parseSessionBody(res.body) : null;
  return (view && parseCloudReply({ ok: true, v: 1, state: "session", ...view })) ?? error;
}
