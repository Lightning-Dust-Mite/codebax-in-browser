// Row-click navigation of the usages panel in the real-Chrome fixture run (CIB-31). The panel is in a CLOSED shadow root, so its rows are
// found through the DevTools DOM domain (pierced tree) and pressed with real Input.dispatchMouseEvent events. Observed, never assumed:
//  - a script click (untrusted) on a row navigates nowhere;
//  - with the page's embedded data naming ANOTHER commit than the URL, a trusted row click navigates nowhere and shows the stale chip;
//  - a trusted row click navigates exactly once, to the permalink of the DISPLAYED commit and the row's own path, and to no other URL.
// The positive click is the LAST thing done to the page (it replaces it).

import { closedPanelFromTree, judgeClickNavigation } from "./ghLib.mjs";

/** The `path` of a row button's text, which the panel renders as `<path> line <n>`; null when it does not have that shape. */
export function rowOfText(html) {
  const text = String(html)
    .replace(/<[^>]*>/g, "")
    .trim();
  const m = /^(\S+) line (\d+)$/.exec(text);
  return m === null ? null : { path: m[1], line: Number(m[2]) };
}

/** The permalink a row must navigate to (as a document request: the fragment is not sent). */
export const rowUrl = ({ owner, repo, sha }, path) => `https://github.com/${owner}/${repo}/blob/${sha}/${path}`;

/**
 * @param c the phase context: cdp, pageSession, sleep, now, waitFor, assertion, step, evidence, evalPage, press, uiState, handled,
 *   identity, currentPath (the displayed file: a row in it jumps within the page, so only a row of ANOTHER file navigates), openPanel (an async function that Alt-clicks the fixture token and resolves when the panel left "loading", or null).
 */
export const ROW_ASSERTION = "row-click-navigates-exactly-once-to-displayed-commit";

/**
 * Never skips silently: every early exit and every unexpected throw is a FAILED assertion with its reason, so the run cannot stay
 * green when the row click was not exercised.
 */
export async function runRowClick(c) {
  const fail = (reason) => c.assertion(ROW_ASSERTION, false, { reason });
  try {
    await rowClickSteps(c, fail);
  } catch (e) {
    fail(`the row click steps threw: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function rowClickSteps(c, fail) {
  const { cdp, pageSession, sleep, now, assertion, step, evidence, evalPage, press, uiState, handled, identity } = c;
  const send = (method, params) => cdp.send(method, params, pageSession, 20_000);
  const rows = async () => {
    const { root } = await send("DOM.getDocument", { depth: -1, pierce: true });
    const panel = closedPanelFromTree(root);
    const out = [];
    for (const nodeId of panel.rowIds) {
      const { outerHTML } = await send("DOM.getOuterHTML", { nodeId });
      const row = rowOfText(outerHTML);
      if (row !== null) out.push({ nodeId, ...row });
    }
    return out;
  };
  const pointOf = async (nodeId) => {
    await send("DOM.scrollIntoViewIfNeeded", { nodeId }).catch(() => undefined);
    const { model } = await send("DOM.getBoxModel", { nodeId });
    const q = model.content;
    return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
  };
  const pick = async () => {
    const rs = await rows();
    return rs.find((r) => r.path !== c.currentPath) ?? null;
  };
  const EMBEDDED = `document.querySelector('script[data-target="react-app.embeddedData"]')`;

  // 1. Script click control.
  if ((await c.openPanel()) === null) {
    fail("the usages panel did not open with rows for the row-click controls");
    return;
  }
  const row = await pick();
  if (row === null) {
    fail("no row of another file with text of the expected shape was read from the closed panel");
    return;
  }
  const scriptAt = now();
  const { object } = await send("DOM.resolveNode", { nodeId: row.nodeId });
  await send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: "function () { this.click(); }",
  });
  await sleep(2500);
  const scriptNav = judgeClickNavigation(handled, identity, scriptAt, []);
  assertion("row-script-click-never-navigates", scriptNav.exact.length === 0 && scriptNav.wrong.length === 0, {
    scriptNav,
    row: row.path,
  });

  // 2. Stale hint control: the page now names another commit; a trusted click on a row must be refused.
  const original = await evalPage(`${EMBEDDED}.textContent`);
  await evalPage(
    `(() => { const s = ${EMBEDDED}; const j = JSON.parse(s.textContent); j.payload.codeViewLayoutRoute.refInfo.currentOid = ${JSON.stringify("f".repeat(40))}; s.textContent = JSON.stringify(j); return true; })()`,
  );
  // The point is read BEFORE uiState: each DOM.getDocument call renumbers the nodes, so a node id read earlier is stale after it.
  const stalePoint = await pointOf(row.nodeId);
  const beforeStale = await uiState();
  assertion("row-stale-chip-absent-before-the-click", beforeStale !== null && beforeStale.stale !== true, {
    stale: beforeStale?.stale ?? null,
  });
  const staleAt = now();
  await press(stalePoint, 0);
  await sleep(2500);
  const staleNav = judgeClickNavigation(handled, identity, staleAt, []);
  const staleUi = await uiState();
  await evalPage(`${EMBEDDED}.textContent = ${JSON.stringify(original)}`);
  assertion(
    "row-click-with-wrong-sha-hint-never-navigates",
    staleNav.exact.length === 0 && staleNav.wrong.length === 0,
    { staleNav },
  );
  assertion("row-click-with-wrong-sha-hint-shows-the-stale-chip", staleUi?.stale === true, {
    stale: staleUi?.stale ?? null,
  });

  // 3. The positive click: reopen the panel (the stale view replaced it), press the row for real, judge the navigation.
  if ((await c.openPanel()) === null) {
    fail("the usages panel did not reopen after the stale control");
    return;
  }
  const target = await pick();
  if (target === null) {
    fail("the reopened panel had no readable row of another file");
    return;
  }
  const expected = rowUrl(identity, target.path);
  const point = await pointOf(target.nodeId);
  const at = now();
  await press(point, 0);
  await sleep(4000);
  const nav = judgeClickNavigation(handled, identity, at, [expected]);
  const href = await evalPage("location.href").catch(() => null);
  evidence.informational.rowClickNavigation = { row: target, expected, nav, href };
  assertion("row-click-never-navigates-to-wrong-commit", nav.wrong.length === 0, nav);
  const once = nav.exact.length === 1 && nav.exact[0] === expected;
  assertion(ROW_ASSERTION, once, { expected, exact: nav.exact, wrong: nav.wrong, row: target });
  step(
    "row-click-navigates-to-displayed-commit-permalink",
    once ? "PASS" : "NOT_VERIFIED",
    once
      ? `one document request to ${expected} (row ${target.path} line ${target.line}); page location afterwards: ${href}`
      : `no single navigation to ${expected} was observed (exact: ${nav.exact.length})`,
  );
  const fragment = `${expected}#L${target.line}`;
  step(
    "row-click-lands-on-the-row-line-fragment",
    href === fragment ? "PASS" : "NOT_VERIFIED",
    `the fragment is not part of a document request; page location afterwards: ${href} (expected ${fragment})`,
  );
  step(
    "row-click-in-the-displayed-file-jumps-within-the-page",
    "NOT_VERIFIED",
    "a row in the displayed file is a within-page jump with no document request: not exercised here",
  );
}
