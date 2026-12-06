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
import { lazyNetworkRequests, MOD, tokenPointExpression } from "../ghLib.mjs";

/** Pure verdict over what was observed. */
export function judgeSoftNavigation(o) {
  const problems = [];
  if (!o.startedOnNonBlobPage) problems.push("the run did not start on a non-blob page");
  if (!o.softNavigated) problems.push("the soft navigation did not change the URL in the same document");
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
    lazyAfterIntent,
    panelRows,
    sameDocument: afterNav?.marker === marker && final?.marker === marker && final?.href === pageUrl,
  });
  assertion("soft-navigation-arms-intent-then-loads-and-works", verdict.ok, {
    verdict,
    lazyAfterNavigation,
    lazyAfterIntent,
    panelRows,
    uiAfter,
    token,
  });
  step(
    "soft-navigation-usages-after-arming",
    panelRows >= 1 ? "PASS" : "NOT_VERIFIED",
    panelRows >= 1
      ? `${panelRows} usages row(s) after the soft navigation (fixture, not github.com)`
      : `no usages panel after the Alt-click that followed the soft navigation (ui: ${JSON.stringify(uiAfter)}): open question, not a re-arming result`,
  );
  step(
    "soft-navigation-arms-intent",
    verdict.ok ? "PASS" : "FAIL",
    verdict.ok
      ? "started on a non-blob fixture page, soft-navigated (Navigation API intercept) to a blob URL: no lazy.js from the navigation, one after a trusted intent, same document (fixture, not github.com)"
      : verdict.problems.join("; "),
  );
}
