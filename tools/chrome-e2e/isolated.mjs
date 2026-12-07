// Find the extension's isolated-world execution context of the CURRENT document (it changes on every document load). The harness's
// phase listener collects contexts only at document start, so an extra that loaded its own page re-enables Runtime to have the
// existing contexts replayed and picks the extension's, as ghPhase does.

import { pickIsolatedContext } from "./ghLib.mjs";

export async function findIsolatedContext({ cdp, pageSession, sleep, extensionId }) {
  const contexts = [];
  const prev = cdp.onEvent;
  cdp.onEvent = (m) => {
    prev?.(m);
    if (m.method === "Runtime.executionContextCreated" && m.sessionId === pageSession) contexts.push(m.params.context);
  };
  try {
    await cdp.send("Runtime.disable", {}, pageSession, 20_000);
    await cdp.send("Runtime.enable", {}, pageSession, 20_000);
    await sleep(800);
  } finally {
    cdp.onEvent = prev;
  }
  return pickIsolatedContext(contexts, { extensionId, extensionName: "Codebax in Browser" });
}

/** Evaluate in that context; a failure is a string starting with "error:" so callers never throw on probes. */
export async function evalIn({ cdp, pageSession }, contextId, expression) {
  try {
    const r = await cdp.send(
      "Runtime.evaluate",
      { expression, contextId, awaitPromise: true, returnByValue: true },
      pageSession,
      20_000,
    );
    return r.result?.value ?? (r.exceptionDetails ? `error: ${r.exceptionDetails.text}` : null);
  } catch (e) {
    return `error: ${String(e?.message ?? e).slice(0, 160)}`;
  }
}
