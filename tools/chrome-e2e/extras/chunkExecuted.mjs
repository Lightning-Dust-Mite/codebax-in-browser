// The chunk BODY ran in the page's isolated world, not only parsed. Observed through the one thing a running chunk leaves behind that a
// parsed one cannot: the capture-phase listeners it adds to the isolated world's document. The bootstrap arms `keydown` and `pointerover`
// (capture) and removes both when it loads the chunk; the chunk adds three `click` (capture) listeners (definition click, usages, the
// core's own activation capture) and its own `keydown` (capture) activation listener. Read with DOMDebugger.getEventListeners.

export const EXPECTED = { minClickCapture: 3, keydownCapture: 1 };

/** Judge the sorted listener names read from the isolated document after the chunk loaded. */
export function judgeListeners(names) {
  const click = names.filter((n) => n === "click(capture)").length;
  const keydown = names.filter((n) => n === "keydown(capture)").length;
  const pointerover = names.filter((n) => n === "pointerover(capture)").length;
  return {
    ok: click >= EXPECTED.minClickCapture && keydown === EXPECTED.keydownCapture && pointerover === 0,
    click,
    keydown,
    pointerover,
  };
}

export async function run(env) {
  const { cdp, pageSession, isolated, assertion, step, evidence } = env;
  if (isolated === null) {
    assertion("chunk-body-executed-in-isolated-world", false, {
      reason: "the extension's isolated world was not found",
    });
    step("chunk-body-executed", "NOT_VERIFIED", "the extension's isolated world was not found");
    return;
  }
  let names = null;
  try {
    const doc = await cdp.send(
      "Runtime.evaluate",
      { expression: "document", contextId: isolated.id },
      pageSession,
      20_000,
    );
    const { listeners } = await cdp.send(
      "DOMDebugger.getEventListeners",
      { objectId: doc.result.objectId },
      pageSession,
      20_000,
    );
    names = listeners.map((l) => `${l.type}${l.useCapture ? "(capture)" : ""}`).sort();
  } catch (e) {
    assertion("chunk-body-executed-in-isolated-world", false, {
      reason: "listener introspection failed",
      error: String(e?.message ?? e).slice(0, 160),
    });
    step(
      "chunk-body-executed",
      "NOT_VERIFIED",
      `listener introspection failed: ${String(e?.message ?? e).slice(0, 160)}`,
    );
    return;
  }
  evidence.informational.isolatedDocumentListenersAfterChunk = names;
  const verdict = judgeListeners(names);
  assertion("chunk-body-executed-in-isolated-world", verdict.ok, { verdict, names });
  step(
    "chunk-body-executed",
    verdict.ok ? "PASS" : "FAIL",
    `isolated document listeners after load: click(capture) x${verdict.click}, keydown(capture) x${verdict.keydown}, pointerover(capture) x${verdict.pointerover}`,
  );
}
