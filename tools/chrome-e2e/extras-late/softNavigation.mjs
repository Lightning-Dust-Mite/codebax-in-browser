// Soft navigation re-arms the intent trigger, observed in real Chrome with the real Navigation API. GitHub changes pages without a document
// load; the fixture does the same with `navigation.navigate()` plus `intercept()` (same document, new URL, no network). On a FRESH fixture
// document (chunk not loaded yet): soft-navigate to another commit's URL, then show that (1) no lazy.js was requested by the navigation,
// (2) a trusted intent afterwards still loads lazy.js exactly once (the trigger was re-armed, not lost), (3) a definition click now refuses
// (the page's embedded data still names the first commit, the URL the second: the stale chip) and navigates nowhere, and (4) the document
// never changed (a page marker survives). Page and URLs are the fixture's, not github.com.

import { locate } from "../fixture.mjs";
import { lazyNetworkRequests, tokenPointExpression } from "../ghLib.mjs";

/** Pure verdict over what was observed. */
export function judgeSoftNavigation(o) {
  const problems = [];
  if (!o.softNavigated) problems.push("the soft navigation did not change the URL in the same document");
  if (o.lazyAfterNavigation !== 0)
    problems.push(`the navigation alone requested lazy.js ${o.lazyAfterNavigation} time(s)`);
  if (o.lazyAfterIntent !== 1)
    problems.push(`after the trusted intent lazy.js was requested ${o.lazyAfterIntent} time(s), expected exactly 1`);
  if (!o.staleChip) problems.push("the definition click did not show the stale chip");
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
    uiState,
    assertion,
    step,
    pageUrl,
    otherPageUrl,
    network,
    defMod,
    line,
  } = env;
  const ready = (url) => async () =>
    (await evalPage(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`).catch(
      () => false,
    )) === true
      ? true
      : null;
  await cdp.send("Page.navigate", { url: pageUrl }, pageSession, 20_000);
  await waitFor("a fresh fixture document", ready(pageUrl), 30_000);
  await sleep(2000); // the bootstrap arms its intent listeners
  const base = lazyNetworkRequests(network).length;

  const nav = await evalPage(`(() => {
    window.__softMarker = "m" + Math.random();
    navigation.addEventListener("navigate", (e) => { if (e.canIntercept) e.intercept({ handler: async () => {} }); });
    navigation.navigate(${JSON.stringify(otherPageUrl)});
    return window.__softMarker;
  })()`);
  await sleep(1500);
  const afterNav = await evalPage(`({ href: location.href, marker: window.__softMarker })`);
  const lazyAfterNavigation = lazyNetworkRequests(network).length - base;

  // A trusted intent: modifier held, pointer over the code lines.
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 20, modifiers: 1 }, pageSession, 20_000);
  await sleep(300);
  const at = await evalPage(
    `(() => { const r = document.querySelector('.react-file-line[data-line-number="${line}"]').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: at.x, y: at.y, modifiers: 1 },
    pageSession,
    20_000,
  );
  await waitFor(
    "lazy.js after the intent",
    async () => (lazyNetworkRequests(network).length - base >= 1 ? true : null),
    15_000,
  ).catch(() => null);
  await sleep(1500);
  const lazyAfterIntent = lazyNetworkRequests(network).length - base;

  const col = locate("src/main.ts", line, "add");
  const token = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
  if (token !== null) await press(token, defMod);
  const ui = await waitFor("the stale chip", async () => ((await uiState())?.stale ? true : null), 8_000).catch(
    () => null,
  );
  const final = await evalPage(`({ href: location.href, marker: window.__softMarker })`).catch(() => null);

  const verdict = judgeSoftNavigation({
    softNavigated: afterNav?.href === otherPageUrl,
    lazyAfterNavigation,
    lazyAfterIntent,
    staleChip: ui === true,
    sameDocument: afterNav?.marker === nav && final?.marker === nav && final?.href === otherPageUrl,
  });
  assertion("soft-navigation-keeps-lazy-dormant-then-rearms", verdict.ok, {
    verdict,
    lazyAfterNavigation,
    lazyAfterIntent,
  });
  step(
    "soft-navigation-rearms-intent",
    verdict.ok ? "PASS" : "FAIL",
    verdict.ok
      ? "Navigation API intercept in the fixture document: no lazy.js from the navigation, one after a trusted intent, stale chip on the mismatched hint, same document (fixture, not github.com)"
      : verdict.problems.join("; "),
  );
}
