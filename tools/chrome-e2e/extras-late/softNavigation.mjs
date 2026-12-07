// Soft navigation ARMS the intent trigger, observed in real Chrome with the real Navigation API. The extension's intent trigger is
// attached only while the route is a blob page (intent.ts: setRoute(null) detaches, setRoute(route) attaches). GitHub moves between
// pages without a document load; the fixture does the same: START on a page that is NOT a blob view (a repository root: route null,
// trigger detached, no code region), then soft-navigate (navigation.navigate + intercept, same document, no network) to the blob URL
// and render the blob view into the same document, as GitHub's app does. Then:
//   (1) the soft navigation alone requested no lazy.js (dormant: nothing was armed yet and nothing loaded),
//   (2) a trusted intent on the code lines now loads lazy.js exactly once (the trigger was re-armed by the route change; with no
//       navigation handling the listeners would still be detached and nothing would load),
//   (3) an Alt-click on a token afterwards is recorded (informational step, NOT part of the arming verdict): in the hosted run it showed
//       no panel, which is an open question about the lookup after a soft navigation, not evidence about re-arming,
//   (4) the document never changed (a page marker survives the whole sequence).
// Fixture pages, not github.com: GitHub's own client routing is covered only by the live run (NOT_VERIFIED here).

import { locate } from "../fixture.mjs";
import { lazyNetworkRequests, MOD, pickIsolatedContext, tokenPointExpression } from "../ghLib.mjs";

/** Pure verdict over what was observed. */
export function judgeSoftNavigation(o) {
  const problems = [];
  if (!o.startedOnNonBlobPage) problems.push("the run did not start on a non-blob page");
  if (!o.softNavigated) problems.push("the soft navigation did not change the URL in the same document");
  if (o.lazyAfterSynthetic !== 0)
    problems.push(`untrusted (synthetic) events requested lazy.js ${o.lazyAfterSynthetic} time(s), expected 0`);
  if (!o.armedInSameDocument)
    problems.push("at the point of arming the page was not the same document on the intended blob URL");
  if (o.lazyAfterNavigation !== 0)
    problems.push(`the navigation alone requested lazy.js ${o.lazyAfterNavigation} time(s)`);
  if (o.lazyAfterIntent !== 1)
    problems.push(`after the trusted intent lazy.js was requested ${o.lazyAfterIntent} time(s), expected exactly 1`);
  if (!o.sameDocument) problems.push("the document changed (the marker did not survive)");
  return { ok: problems.length === 0, problems };
}

export async function run(env) {
  const {
    cdp,
    pageSession,
    sleep,
    waitFor,
    evalPage,
    press,
    domPanel,
    uiState,
    evidence,
    assertion,
    step,
    pageUrl,
    rootPageUrl,
    blobBodyHtml,
    network,
    line,
  } = env;
  const ready = (url) => async () =>
    (await evalPage(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`).catch(
      () => false,
    )) === true
      ? true
      : null;
  await cdp.send("Page.navigate", { url: rootPageUrl }, pageSession, 20_000);
  await waitFor("a fresh non-blob fixture document", ready(rootPageUrl), 30_000);
  await sleep(2000);
  const startedOnNonBlobPage =
    (await evalPage(
      `document.querySelector(".react-code-lines") === null && document.querySelector("#read-only-cursor-text-area") === null`,
    )) === true;
  const base = lazyNetworkRequests(network).length;

  const marker = await evalPage(`(() => {
    window.__softMarker = "m" + Math.random();
    const body = ${JSON.stringify(blobBodyHtml)};
    navigation.addEventListener("navigate", (e) => {
      if (e.canIntercept) e.intercept({ handler: async () => { document.body.innerHTML = body; } });
    });
    navigation.navigate(${JSON.stringify(pageUrl)});
    return window.__softMarker;
  })()`);
  await waitFor(
    "the blob view rendered by the soft navigation",
    async () =>
      (await evalPage(`!!document.querySelector(".react-code-lines #LC${line}")`).catch(() => false)) ? true : null,
    10_000,
  );
  await sleep(1500);
  const afterNav = await evalPage(`({ href: location.href, marker: window.__softMarker })`);
  const lazyAfterNavigation = lazyNetworkRequests(network).length - base;

  // NEGATIVE CONTROL: untrusted (page-script) events must not arm or load anything, even though the trigger is now attached.
  await evalPage(`(() => {
    const row = document.querySelector(".react-code-lines #LC${line}");
    row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, composed: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true, bubbles: true }));
  })()`);
  await sleep(1500);
  const lazyAfterSynthetic = lazyNetworkRequests(network).length - base;

  // A trusted intent: modifier held, pointer over the code lines.
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: 20, y: 20, modifiers: MOD.alt },
    pageSession,
    20_000,
  );
  await sleep(300);
  const at = await evalPage(
    `(() => { const r = document.querySelector('.react-code-lines #LC${line}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: at.x, y: at.y, modifiers: MOD.alt },
    pageSession,
    20_000,
  );
  await waitFor(
    "lazy.js after the intent",
    async () => (lazyNetworkRequests(network).length - base >= 1 ? true : null),
    15_000,
  ).catch(() => null);
  await sleep(2500);
  const lazyAfterIntent = lazyNetworkRequests(network).length - base;
  // At the point of arming (not only at the end): still the same document, still on the intended blob URL.
  const atArming = await evalPage(`({ href: location.href, marker: window.__softMarker })`).catch(() => null);

  const col = locate("src/main.ts", line, "add");
  const token = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
  let panelRows = 0;
  if (token !== null) {
    await press(token, MOD.alt);
    panelRows = await waitFor(
      "usages rows after the soft navigation",
      async () => {
        const d = await domPanel();
        return d.usages && d.rowIds.length > 0 ? d.rowIds.length : null;
      },
      12_000,
    ).catch(() => 0);
  }
  const uiAfter = await uiState().catch(() => null);
  const final = await evalPage(`({ href: location.href, marker: window.__softMarker })`).catch(() => null);

  const verdict = judgeSoftNavigation({
    startedOnNonBlobPage,
    softNavigated: afterNav?.href === pageUrl,
    lazyAfterNavigation,
    lazyAfterSynthetic,
    lazyAfterIntent,
    armedInSameDocument: atArming?.href === pageUrl && atArming?.marker === marker,
    sameDocument: afterNav?.marker === marker && final?.marker === marker && final?.href === pageUrl,
  });
  assertion("soft-navigation-arms-intent-then-loads", verdict.ok, {
    verdict,
    lazyAfterNavigation,
    lazyAfterSynthetic,
    lazyAfterIntent,
    atArming,
  });
  // DIAGNOSIS of the usages click: what the extension's isolated world sees after the soft navigation (page hint inputs) and what the
  // service worker answers to the exact usages request, so a missing panel can be told from a fixture artefact.
  const diagnosis = await diagnose(env);
  evidence.informational.softNavigationUsagesDiagnosis = { panelRows, uiAfter, token, diagnosis };
  step(
    "soft-navigation-usages-after-arming",
    panelRows >= 1 ? "PASS" : "NOT_VERIFIED",
    panelRows >= 1
      ? `${panelRows} usages row(s) after the soft navigation (fixture, not github.com)`
      : `no usages panel after the Alt-click that followed the soft navigation (ui: ${JSON.stringify(uiAfter)}; diagnosis: ${JSON.stringify(diagnosis)}): not a re-arming result`,
  );
  step(
    "soft-navigation-arms-intent",
    verdict.ok ? "PASS" : "FAIL",
    verdict.ok
      ? "started on a non-blob fixture page, soft-navigated (Navigation API intercept) to a blob URL: no lazy.js from the navigation, one after a trusted intent, same document (fixture, not github.com)"
      : verdict.problems.join("; "),
  );
}

/** Read-only probe from the extension's isolated world: the inputs of the page hint and the worker's answer to the usages request. */
async function diagnose(env) {
  const { cdp, pageSession, sleep, extensionId, identity } = env;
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
  const iso = pickIsolatedContext(contexts, { extensionId, extensionName: "Codebax in Browser" });
  if (iso === null) return { error: "isolated world not found", contexts: contexts.length };
  const evalIso = async (expression) => {
    try {
      const r = await cdp.send(
        "Runtime.evaluate",
        { expression, contextId: iso.id, awaitPromise: true, returnByValue: true },
        pageSession,
        20_000,
      );
      return r.result?.value ?? r.exceptionDetails?.text ?? null;
    } catch (e) {
      return `error: ${String(e?.message ?? e).slice(0, 160)}`;
    }
  };
  const page = await evalIso(`(() => {
    const nodes = document.querySelectorAll('script[type="application/json"][data-target="react-app.embeddedData"]');
    let route = null;
    try { const j = JSON.parse(nodes[0].textContent); const r = j.payload.codeViewLayoutRoute; route = { path: r.path, name: r.refInfo.name, oid: r.refInfo.currentOid }; } catch (e) { route = String(e).slice(0, 80); }
    return { href: location.href, embeddedScripts: nodes.length, route, region: document.querySelectorAll(".react-code-lines").length, cursor: !!document.querySelector("#read-only-cursor-text-area") };
  })()`);
  const worker = await evalIso(`(async () => {
    const r = await chrome.runtime.sendMessage({ kind: "usages", href: location.href, observed: ${JSON.stringify(identity.sha)}, path: "src/util.ts", line: 1, start: 16, page: 0 });
    return JSON.stringify(r);
  })()`);
  // Same question after a history.pushState (what GitHub's own in-app navigation uses) instead of the Navigation API: is the worker's
  // sender check (sender.url must equal the request href) the same? The URL is restored afterwards.
  const pushUrl = await evalIso(
    `(() => { const u = new URL(location.href); u.pathname = u.pathname.replace(/[^/]+$/, "util.ts"); return u.href; })()`,
  );
  await cdp.send(
    "Runtime.evaluate",
    { expression: `history.pushState({}, "", ${JSON.stringify(pushUrl)})`, returnByValue: true },
    pageSession,
    20_000,
  );
  await sleep(500);
  const workerAfterPushState = await evalIso(`(async () => {
    const r = await chrome.runtime.sendMessage({ kind: "usages", href: location.href, observed: ${JSON.stringify(identity.sha)}, path: "src/util.ts", line: 1, start: 16, page: 0 });
    return JSON.stringify({ href: location.href, reply: r });
  })()`);
  await cdp.send("Runtime.evaluate", { expression: `history.back()`, returnByValue: true }, pageSession, 20_000);
  return { page, worker, workerAfterPushState };
}
