// In-app (same-document) navigation FAILS CLOSED (ADR-0013 P2-4, founder-approved): after the page changes file WITHOUT a document load,
// its embedded data no longer describes the URL, so there is no page hint. The extension must then ask the service worker nothing,
// navigate nowhere, show "This page may be out of date" with a Refresh button, and never reload by itself. Refresh (a trusted click)
// reloads the CURRENT URL exactly once; opening the file directly works again (history back is recorded, informational).
//
// Fixture: a fresh blob document, chunk loaded, then history.pushState to another file's URL with the embedded data UNCHANGED (what GitHub's
// load-time snapshot does). Fixture pages, not github.com: live soft navigation stays NOT_VERIFIED (ghLib.DEFERRED_STEPS).

import { locate } from "../fixture.mjs";
import { judgeClickNavigation, MOD, tokenPointExpression } from "../ghLib.mjs";
import { evalIn, findIsolatedContext } from "../isolated.mjs";

/** Pure verdict of the fail-closed observations. Every field is a must-happen: a missing observation is a failure, never a pass. */
export function judgeFailClosed(o) {
  const problems = [];
  if (o.staleBeforeClick !== false)
    problems.push(
      "the stale chip was already present (or unreadable) before the click: the clicks are not shown to cause it",
    );
  if (!o.sameDocument) problems.push("the pushState changed the document (marker lost or URL not the pushed one)");
  if (o.definitionNavigations !== 0)
    problems.push(`the definition click navigated ${o.definitionNavigations} time(s), expected 0`);
  if (!o.definitionStaleChip) problems.push("the definition click did not show the stale chip");
  if (o.newWorkerApiRequests !== 0) problems.push(`${o.newWorkerApiRequests} new worker API request(s), expected 0`);
  if (o.shardMessages !== 0) problems.push(`${o.shardMessages} shard/usages message(s) sent to the worker, expected 0`);
  if (o.altRows !== 0) problems.push(`the Alt-click showed ${o.altRows} usages row(s), expected none`);
  if (!o.altStaleChip) problems.push("the Alt-click did not show the stale chip");
  if (!o.noReloadBeforeRefresh) problems.push("the page reloaded before Refresh was clicked");
  return { ok: problems.length === 0, problems };
}

/**
 * The controls that make the fail-closed observation meaningful. If any is unmet NOTHING is judged (NOT_VERIFIED, never PASS):
 * a trusted currententrychange for the pushState, a message counter that is installed AND proven by a real extension send on the valid
 * page (a wrapper-only probe could count zero because it never sees the extension's own call), and the valid page's usages rows.
 */
export function judgeControls(o) {
  const unmet = [];
  if (!o.trustedEntryChange) unmet.push("no trusted currententrychange for the pushState");
  if (o.counter !== "wrapped") unmet.push(`message counter not installed (${o.counter})`);
  if (!(o.positiveControlMessages >= 1))
    unmet.push(
      `positive control: the extension's own Alt-click on the valid page sent ${o.positiveControlMessages} message(s), expected at least 1`,
    );
  return { ok: unmet.length === 0, unmet };
}

/** Detail of the final step: never empty on a failure, and a fail-closed pass without the direct-open rows says so. */
export function finalDetail(verdict, { rows, refreshOk }) {
  if (!verdict.ok) return verdict.problems.join("; ");
  const failures = [];
  if (!refreshOk) failures.push("Refresh did not reload the pushed URL exactly once");
  if (!(rows >= 1))
    failures.push(`fail-closed held but opening the file directly showed ${rows} usages row(s), expected at least 1`);
  return failures.length === 0
    ? "fixture pushState: counter proven by a real send, no worker message, no navigation, stale chip absent before the click then shown + Refresh, no reload until the click; fixture, not github.com"
    : failures.join("; ");
}

export async function run(env) {
  const { cdp, pageSession, sleep, waitFor, now, evalPage, press, uiState, domPanel, assertion, step, evidence } = env;
  const { pageUrl, targetUrl, handled, apiLog, identity, line, defMod } = env;
  const ready = (url) => async () =>
    (await evalPage(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`).catch(
      () => false,
    )) === true
      ? true
      : null;
  const moveTo = (x, y, modifiers) =>
    cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers }, pageSession, 20_000);

  await cdp.send("Page.navigate", { url: pageUrl }, pageSession, 20_000);
  await waitFor("a fresh blob document", ready(pageUrl), 30_000);
  await sleep(2000);
  // Trusted intent loads the chunk, exactly as a user's Alt hover does.
  await moveTo(20, 20, MOD.alt);
  await sleep(300);
  const at = await evalPage(
    `(() => { const r = document.querySelector('.react-code-lines #LC${line}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
  );
  await moveTo(at.x, at.y, MOD.alt);
  await sleep(3000);

  // Count every message the extension sends to its worker from here on (isolated world): a wrapper on chrome.runtime.sendMessage.
  const iso = await findIsolatedContext(env);
  const wrapped =
    iso === null
      ? "isolated world not found"
      : await evalIn(
          env,
          iso.id,
          `(() => { const rt = chrome.runtime; const orig = rt.sendMessage.bind(rt); globalThis.__cibSent = []; try { rt.sendMessage = (m, ...rest) => { globalThis.__cibSent.push(m && m.kind); return orig(m, ...rest); }; return rt.sendMessage !== orig ? "wrapped" : "not-wrapped"; } catch (e) { return "error: " + String(e).slice(0, 80); } })()`,
        );

  // POSITIVE CONTROL of the counter: on the still-valid page the extension itself sends a message through its real path (a trusted Alt-click:
  // the usages request). If the counter sees none, it is not shown to work and nothing below may pass.
  const col = locate("src/main.ts", line, "add");
  const token0 = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
  if (token0 !== null) await press(token0, MOD.alt);
  await waitFor(
    "usages rows on the valid page",
    async () => ((await domPanel()).rowIds.length > 0 ? true : null),
    12_000,
  ).catch(() => null);
  const positiveSent = iso === null ? [] : ((await evalIn(env, iso.id, "globalThis.__cibSent")) ?? []);
  const positiveControlMessages = Array.isArray(positiveSent) ? positiveSent.length : 0;
  // Close that panel (Escape) and reset the counter: what follows is counted from zero.
  await cdp.send(
    "Input.dispatchKeyEvent",
    { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
    pageSession,
    20_000,
  );
  await cdp.send(
    "Input.dispatchKeyEvent",
    { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
    pageSession,
    20_000,
  );
  await sleep(500);
  if (iso !== null) await evalIn(env, iso.id, "globalThis.__cibSent = []");

  // Precondition: the browser reports an in-app URL change with a TRUSTED currententrychange (what the extension's route watcher relies on).
  const marker = await evalPage(`(() => {
    window.__softMarker = "m" + Math.random();
    window.__entryEvents = [];
    navigation.addEventListener("currententrychange", (e) => window.__entryEvents.push({ trusted: e.isTrusted }));
    history.pushState({}, "", ${JSON.stringify(targetUrl)});
    return window.__softMarker;
  })()`);
  await sleep(1000);
  const entryEvents = await evalPage("window.__entryEvents").catch(() => null);
  const precondition =
    Array.isArray(entryEvents) && entryEvents.length >= 1 && entryEvents.every((e) => e.trusted === true);
  const controls = judgeControls({ trustedEntryChange: precondition, counter: wrapped, positiveControlMessages });
  if (!controls.ok) {
    const why = `controls not met (${controls.unmet.join("; ")}; entry events ${JSON.stringify(entryEvents)}); nothing below was judged`;
    for (const id of [
      "soft-nav-fail-closed",
      "soft-nav-refresh-reloads-current-url-once",
      "soft-nav-open-file-directly-works",
    ])
      step(id, "NOT_VERIFIED", why);
    // A check that could not run its own controls must not let the run pass: fail, and name the control that was not met.
    assertion("soft-nav-fail-closed", false, { unmet: controls.unmet, entryEvents, judged: false });
    return;
  }

  const sameDoc = await evalPage(`({ href: location.href, marker: window.__softMarker })`);
  const token = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
  // Control: the stale chip is ABSENT right after the pushState, so the clicks below are what cause it.
  const uiBefore = await uiState().catch(() => null);
  const staleBeforeClick = uiBefore === null ? null : uiBefore.stale === true;
  const apiBefore = apiLog.length;
  const t0 = now();
  if (token !== null) await press(token, defMod);
  await sleep(3000);
  const nav = judgeClickNavigation(handled, identity, t0, []);
  const uiDef = await uiState();
  const exactOrWrong = nav.exact.length + nav.wrong.length;
  const otherDocs = handled.filter((h) => h.t >= t0 && h.resourceType === "Document").length;

  // Alt-click: same fail-closed answer, and no rows.
  if (token !== null) await press(token, MOD.alt);
  await sleep(2500);
  const uiAlt = await uiState();
  const altPanel = await domPanel();
  const noReload = (await evalPage(`window.__softMarker`).catch(() => null)) === marker;
  const sent = (await evalIn(env, iso.id, "globalThis.__cibSent")) ?? [];
  const newApi = apiLog.length - apiBefore;

  const verdict = judgeFailClosed({
    staleBeforeClick,
    sameDocument: sameDoc?.href === targetUrl && sameDoc?.marker === marker,
    definitionNavigations: exactOrWrong + otherDocs,
    definitionStaleChip: uiDef?.stale === true,
    newWorkerApiRequests: newApi,
    shardMessages: Array.isArray(sent) ? sent.length : -1,
    altRows: altPanel.rowIds.length,
    altStaleChip: uiAlt?.stale === true,
    noReloadBeforeRefresh: noReload,
  });
  assertion("soft-nav-fail-closed", verdict.ok, {
    verdict,
    uiBefore,
    uiDef,
    uiAlt,
    sent,
    newApi,
    nav,
    positiveControlMessages,
  });
  evidence.informational.softNavFailClosed = {
    wrapped,
    entryEvents,
    positiveControlMessages,
    sent,
    uiBefore,
    uiDef,
    uiAlt,
  };

  // Refresh: a trusted click on the chip's button reloads the CURRENT (pushed) URL exactly once.
  const button = await evalPage(`(() => {
    for (const c of document.body.children) {
      const b = c.shadowRoot && [...c.shadowRoot.querySelectorAll("button")].find((x) => x.textContent.trim() === "Refresh");
      if (b) { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    }
    return null;
  })()`);
  const t1 = now();
  if (button !== null) await press(button, 0);
  const reloaded = await waitFor(
    "the document reloaded",
    async () => ((await evalPage(`window.__softMarker === undefined`).catch(() => false)) ? true : null),
    15_000,
  ).catch(() => null);
  await sleep(1000);
  const docReqs = handled.filter((h) => h.t >= t1 && h.resourceType === "Document" && h.url === targetUrl).length;
  const refreshOk = button !== null && reloaded !== null && docReqs === 1;
  assertion("soft-nav-refresh-reloads-current-url-once", refreshOk, {
    chipButton: button !== null,
    reloaded: reloaded !== null,
    documentRequestsToPushedUrl: docReqs,
  });

  // The two ways back to a working page. History back is recorded with what the page showed (informational: a restored document may keep
  // the previous state); OPENING THE FILE DIRECTLY is the asserted, documented way.
  const openAndAltClick = async () => {
    await sleep(2000);
    await moveTo(20, 20, MOD.alt);
    await sleep(300);
    const where = await evalPage(
      `(() => { const r = document.querySelector('.react-code-lines #LC${line}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
    ).catch(() => null);
    if (where !== null) await moveTo(where.x, where.y, MOD.alt);
    await sleep(3000);
    const tok = await evalPage(tokenPointExpression(line, col, 3)).catch(() => null);
    if (tok !== null) await press(tok, MOD.alt);
    return waitFor(
      "rows on the loaded file",
      async () => {
        const d = await domPanel();
        return d.rowIds.length > 0 ? d.rowIds.length : null;
      },
      12_000,
    ).catch(() => 0);
  };
  await evalPage("history.back()").catch(() => null);
  await waitFor("main.ts loaded again", ready(pageUrl), 30_000).catch(() => null);
  const backRows = await openAndAltClick();
  const backUi = await uiState().catch(() => null);
  evidence.informational.softNavHistoryBack = { rows: backRows, ui: backUi };
  step(
    "soft-nav-history-back-shows-rows",
    backRows >= 1 ? "PASS" : "NOT_VERIFIED",
    backRows >= 1
      ? "history back to the loaded file: usages rows after an Alt-click"
      : `history back to the loaded file showed no rows (ui: ${JSON.stringify(backUi)}): informational, the documented way is to open the file directly`,
  );
  await cdp.send("Page.navigate", { url: pageUrl }, pageSession, 20_000);
  await waitFor("main.ts opened directly", ready(pageUrl), 30_000);
  const rows = await openAndAltClick();
  assertion("soft-nav-open-file-directly-works", rows >= 1, { rows });
  step(
    "soft-nav-fail-closed",
    verdict.ok && refreshOk && rows >= 1 ? "PASS" : "FAIL",
    finalDetail(verdict, { rows, refreshOk }),
  );
}
