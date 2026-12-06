// What does the worker answer to a usages request for the DECLARATION of util.ts `add`? The request is the exact one the chunk sends
// (usagesClient.requestUsages), sent from the extension's isolated world with chrome.runtime.sendMessage. Informational: the replies are
// recorded verbatim so a panel that says "could not be determined" can be traced to the worker's state (or to the request's position).

import { locate } from "../fixture.mjs";

export async function run(env) {
  const { cdp, pageSession, isolated, evidence, identity, step } = env;
  if (isolated === null) {
    step("usages-worker-reply", "NOT_VERIFIED", "the extension's isolated world was not found");
    return;
  }
  const col = locate("src/util.ts", 1, "add");
  const probes = [
    { label: "declaration (line 1, col of `add`)", line: 1, start: col },
    { label: "line 0-based", line: 0, start: col },
    { label: "col+1", line: 1, start: col + 1 },
  ];
  const out = [];
  for (const p of probes) {
    const expression = `(async () => {
      const r = await chrome.runtime.sendMessage({ kind: "usages", href: location.href, observed: ${JSON.stringify(identity.sha)}, path: "src/util.ts", line: ${p.line}, start: ${p.start}, page: 0 });
      return JSON.stringify(r);
    })()`;
    try {
      const res = await cdp.send(
        "Runtime.evaluate",
        { expression, contextId: isolated.id, awaitPromise: true, returnByValue: true },
        pageSession,
        20_000,
      );
      out.push({ ...p, reply: res.result?.value ?? res.exceptionDetails?.text ?? null });
    } catch (e) {
      out.push({ ...p, error: String(e?.message ?? e).slice(0, 200) });
    }
  }
  evidence.informational.usagesWorkerReplies = out;
  const rows = out.find((o) => typeof o.reply === "string" && /"state":"usages"|"state":"partial"/.test(o.reply));
  step(
    "usages-worker-reply",
    rows ? "PASS" : "NOT_VERIFIED",
    rows
      ? `rows for ${rows.label}`
      : "no probe position returned usages rows; replies are in informational.usagesWorkerReplies",
  );
}
