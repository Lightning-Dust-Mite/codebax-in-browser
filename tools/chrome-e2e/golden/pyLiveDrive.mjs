// Browser driver of the live Python journey (GJ-PY-JOURNEY-001, CIB-45): the steps after the index job of g2.mjs `liveFlow` finished, on the
// SAME real Chrome for Testing tab: definition (Meta-click), history back, usages (Alt-click), then the extension's own options page in a
// second tab (dashboard) and its Clear button. It records observations only; pyLive.mjs judges them. Not unit-testable without a browser:
// the pure parts (rows text, options snapshot) are small and judged in pyLive.test.mjs through the recorded shapes.
import { closedPanelFromTree } from "../ghLib.mjs";

const ALT = 1;
const SNAPSHOT = `(() => {
  const text = (n) => n.textContent ?? "";
  return {
    h1: document.querySelector("h1")?.textContent ?? null,
    sections: [...document.querySelectorAll("section")].map((s) => ({
      heading: s.querySelector("h2")?.textContent ?? null,
      latest: [...s.querySelectorAll(":scope > p")].map(text).find((t) => t.startsWith("Latest indexed:")) ?? null,
      clearLabel: s.querySelector("button")?.getAttribute("aria-label") ?? null,
    })),
    empty: [...document.querySelectorAll("p")].some((p) => text(p) === "No indexes are stored."),
  };
})()`;
const SETTLED = `(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Refresh"); return !!b && !b.disabled; })()`;

/** Visible text of an outer-HTML fragment: tags dropped, whitespace collapsed. */
export const textOfHtml = (html) =>
  String(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Brings line `line` fully into view and waits for the layout to settle: GitHub's long files re-measure lazily after a scroll, so a single
 * scrollIntoView can leave the line far off screen (measured: scrollY 10867 but the line still at y=1991). Stops as soon as the line is
 * on screen below the sticky header; gives up after a bounded number of tries (the click then finds no token and the run says so).
 */
export async function scrollLineIntoView(ev, sleep, line) {
  const expr = `(() => { const el = document.getElementById('LC${line}'); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return r.top >= 100 && r.bottom <= innerHeight; })()`;
  for (let i = 0; i < 12; i++) {
    const seen = await ev(expr);
    await sleep(400);
    if (seen === true && (await ev(expr)) === true) return true;
  }
  return false;
}

const lineView = (line) =>
  `(() => { const el = document.getElementById('LC${line}'); if (!el) return { rendered: false, inView: false }; const r = el.getBoundingClientRect(); return { rendered: true, inView: r.top >= 0 && r.bottom <= innerHeight, top: Math.round(r.top) }; })()`;
const CHIP_TEXT = /^Back to line \d+$/;

/**
 * Step 3b: press the usages row of the SECOND use (a same-file jump: a scroll, no navigation) with a real trusted mouse press at the row's
 * box-model point, then press the product's own Back chip it leaves. Records observations only (flow.rowPress, flow.backChip); pyLive.mjs
 * judges them. `panel` is the settled panel of the last DOM.getDocument (node ids are only valid until the next one), `rows` their texts.
 */
export async function pressRowAndChip(c, panel, rows) {
  const { P, ev, flow, cards, press, click, shot, waitFor, sleep, expect } = c;
  const chipOf = async () => (await cards()).find((x) => CHIP_TEXT.test(x.text))?.text ?? null;
  const idx = rows.indexOf(expect.rowPress.row);
  flow.rowPress = { found: idx >= 0, pressed: false };
  if (idx < 0) return;
  await ev("window.__rowMarker = 1");
  const state = async () => ({
    href: await ev("location.href"),
    reloaded: (await ev("window.__rowMarker")) !== 1,
  });
  const box = await P("DOM.scrollIntoViewIfNeeded", { nodeId: panel.rowIds[idx] })
    .then(() => P("DOM.getBoxModel", { nodeId: panel.rowIds[idx] }))
    .catch(() => null);
  if (box === null) return;
  const q = box.model.content;
  await click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2);
  await waitFor(async () => (await ev(lineView(expect.rowPress.line))).inView, 6_000, 400);
  await sleep(800);
  flow.rowPress = {
    found: true,
    pressed: true,
    row: rows[idx],
    ...(await state()),
    line: await ev(lineView(expect.rowPress.line)),
    chipText: await chipOf(),
  };
  await shot("row-press");
  if (flow.rowPress.chipText === null) {
    flow.backChip = { present: false, pressed: false };
    return;
  }
  const pressed = await press("Back");
  flow.backChip = { present: true, text: flow.rowPress.chipText, pressed };
  if (!pressed) return;
  await waitFor(async () => (await ev(lineView(expect.backChip.line))).inView, 6_000, 400);
  await sleep(800);
  Object.assign(flow.backChip, await state(), {
    line: await ev(lineView(expect.backChip.line)),
    chipAfter: (await chipOf()) !== null,
  });
  await shot("chip-back");
}

/** @param c the closures and facts of liveFlow (see g2.mjs). Mutates c.flow; never throws for a missing observation. */
export async function driveJourneyTail(c) {
  const { P, ev, cdp, flow, cards, press, mouse, click, shot, waitFor, sleep, startUrl, subject, metaClick } = c;
  flow.error = null;

  // 1. definition: the index is complete, so the gesture navigates to the definition at the same commit
  await press("Dismiss");
  await sleep(600);
  await metaClick();
  await waitFor(async () => (await ev("location.href")).split("#")[0] !== startUrl, 20_000);
  await sleep(2000);
  flow.definitionCards = await cards();
  flow.openUrl = await ev("location.href");
  await shot("definition");

  // 2. back: the browser's own history entry, no reload of our making
  await ev("history.back()");
  await waitFor(async () => (await ev("location.href")) === startUrl, 20_000);
  flow.backUrl = await ev("location.href");
  const loaded = await waitFor(() => ev(`!!document.getElementById('LC${subject.startLine}')`), 45_000, 500);
  if (!loaded) {
    flow.error = `after history back line ${subject.startLine} was not found`;
    return;
  }
  await sleep(2500);
  await shot("back");

  // 3. usages: Alt-click on the same token; the panel is in a closed shadow root, read through the DevTools DOM domain
  const col = String(await ev(`document.getElementById('LC${subject.startLine}')?.textContent`)).indexOf(
    subject.startToken,
  );
  await scrollLineIntoView(ev, sleep, subject.startLine);
  const point = await ev(c.tokenPoint(subject.startLine, col, subject.startToken.length));
  if (point === null) flow.error = "the usages token point was not found";
  else {
    await mouse("mouseMoved", point.x, point.y);
    await sleep(700);
    await P("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Alt",
      code: "AltLeft",
      windowsVirtualKeyCode: 18,
      modifiers: ALT,
    });
    await click(point.x, point.y, ALT);
    await P("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Alt",
      code: "AltLeft",
      windowsVirtualKeyCode: 18,
      modifiers: 0,
    });
    const panel = async () => {
      const { root } = await P("DOM.getDocument", { depth: -1, pierce: true });
      return closedPanelFromTree(root);
    };
    const settled = await waitFor(
      async () => {
        const p = await panel();
        return p.usages && p.state !== "loading" ? p : null;
      },
      20_000,
      500,
    );
    if (settled === null) flow.usages = null;
    else {
      const rows = [];
      for (const nodeId of settled.rowIds) {
        const { outerHTML } = await P("DOM.getOuterHTML", { nodeId }).catch(() => ({ outerHTML: "" }));
        rows.push(textOfHtml(outerHTML));
      }
      flow.usages = { state: settled.state, rows };
    }
    await shot("usages");
    if (settled !== null) await pressRowAndChip(c, settled, flow.usages.rows);
    for (const type of ["rawKeyDown", "keyUp"])
      await P("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }

  // 4. dashboard and Clear: the extension's own options page, a second tab of the same browser and profile
  const { targetInfos } = await cdp.send("Target.getTargets");
  // Chrome for Testing carries component extensions with their own workers, so the extension id is found by asking each worker's origin
  // for options.html and keeping the one that renders this product's page (anything else stays blank and is closed again).
  const origins = [
    ...new Set(
      targetInfos
        .filter((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://"))
        .map((t) => /^chrome-extension:\/\/[^/]+/.exec(t.url)[0]), // URL.origin is "null" for this scheme,
    ),
  ];
  let targetId = null;
  let sessionId = null;
  const tried = [];
  for (const origin of origins) {
    // a blank tab navigated from its own session, as the harness does: a chrome-extension:// URL given to createTarget stays about:blank
    const created = await cdp.send("Target.createTarget", { url: "about:blank" });
    const attached = await cdp.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
    await cdp.send("Page.enable", {}, attached.sessionId);
    await cdp.send("Runtime.enable", {}, attached.sessionId);
    await cdp.send("Page.navigate", { url: `${origin}/options.html` }, attached.sessionId);
    const isOurs = await waitFor(
      async () =>
        (
          await cdp.send(
            "Runtime.evaluate",
            {
              expression: `document.querySelector("h1")?.textContent === "RefWing index storage"`,
              returnByValue: true,
            },
            attached.sessionId,
          )
        ).result.value,
      6_000,
      500,
    );
    if (isOurs) {
      targetId = created.targetId;
      sessionId = attached.sessionId;
      break;
    }
    const seen = await cdp
      .send(
        "Runtime.evaluate",
        {
          expression: "JSON.stringify([location.href, document.title, document.body?.innerText.slice(0, 120)])",
          returnByValue: true,
        },
        attached.sessionId,
      )
      .catch(() => null);
    tried.push(seen?.result?.value ?? "not readable");
    await cdp.send("Target.closeTarget", { targetId: created.targetId }).catch(() => null);
  }
  if (targetId === null) {
    flow.error ??= `no extension origin rendered the options page (${origins.length} candidate(s)): ${tried.join(" ; ")}`;
    return;
  }
  try {
    await cdp.send("Target.activateTarget", { targetId });
    const O = (m, p = {}) => cdp.send(m, p, sessionId);
    const oev = async (expression) =>
      (await O("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
    const oshot = async (name) => {
      const r = await O("Page.captureScreenshot", { format: "png" });
      await c.saveShot(`options-${name}`, r.data);
    };
    await waitFor(() => oev(SETTLED), 20_000, 500);
    await sleep(500);
    flow.dashboard = await oev(SNAPSHOT);
    await oshot("dashboard");
    const label = `Clear Repository ${subject.repoId}`;
    const at = await oev(
      `(() => { const b = document.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
    if (at !== null) {
      for (const [type, extra] of [
        ["mouseMoved", {}],
        ["mousePressed", { button: "left", clickCount: 1 }],
        ["mouseReleased", { button: "left", clickCount: 1 }],
      ])
        await O("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...extra });
      await waitFor(
        async () => (await oev(SNAPSHOT)).sections.every((s) => s.heading !== `Repository ${subject.repoId}`),
        15_000,
        500,
      );
    }
    await sleep(500);
    flow.afterClear = await oev(SNAPSHOT);
    await oshot("after-clear");
  } finally {
    await cdp.send("Target.closeTarget", { targetId }).catch(() => null);
  }
}
