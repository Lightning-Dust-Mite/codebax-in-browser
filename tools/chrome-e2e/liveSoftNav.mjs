// Live (github.com) verification of the stale-page chip (CIB-78, D4) and soft-navigation commit-change detection (CIB-79, D5).
// One real Chrome for Testing, the BUILT extension (shipped tree, no patch), a throw-away profile, anonymous (no token), real CDP input.
// Usage: node liveSoftNav.mjs --chrome <bin> --ext <dir> --out <dir> --port <9500-9599> [--explore]
// Budget (anonymous 60/h): the run reads api.github.com/rate_limit (free) between steps and stops on any drop over the cap or any 403/429.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "./cdp.mjs";
import { cardsFromTree } from "./partialFixture.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (k) => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? null : process.argv[i + 1];
};
const chromeBin = arg("chrome");
const extDir = path.resolve(arg("ext"));
const outDir = path.resolve(arg("out"));
const port = Number(arg("port"));
const MAX_CALLS = Number(arg("max-calls") ?? 18);
const FORBIDDEN = new Set([9333, 9339, 9340, 3333, 9350, 9361, 9362, 9461, 9471, 9481]);
if (!(port >= 9500 && port <= 9599) || FORBIDDEN.has(port)) throw new Error(`port ${port} not allowed`);

const REPO = "sindresorhus/ky";
const FILE = "source/errors/HTTPError.ts";
const SHA_A = "3541888878c4d303a8bc2ad61815f4e048f55a5d";
const SHA_B = "c426f19597777ba0c060250ba55f166422e8832b";
const url = (ref) => `https://github.com/${REPO}/blob/${ref}/${FILE}`;
const LINE = 4;
const TOKEN = "KyError";
const META = 4;
const STALE_TEXT = "This page may be out of date";

async function rateLimit() {
  const res = await fetch("https://api.github.com/rate_limit", {
    signal: AbortSignal.timeout(15_000),
    headers: { "user-agent": "codebax-live-check/1 (read-only)", accept: "application/vnd.github+json" },
  });
  if (res.status !== 200) throw new Error(`rate_limit HTTP ${res.status}`);
  const j = (await res.json()).resources.core;
  return { remaining: j.remaining, reset: j.reset };
}

fs.mkdirSync(path.join(outDir, "screens"), { recursive: true });
const report = { label: "live github.com, anonymous, no token", steps: [], notes: [] };
const rl0 = await rateLimit();
report.rateLimitBefore = rl0.remaining;
if (rl0.remaining < MAX_CALLS + 4) {
  console.log(`BLOCKED: only ${rl0.remaining} anonymous calls left`);
  process.exit(3);
}
async function guardBudget(tag) {
  const r = await rateLimit();
  const used = rl0.remaining - r.remaining;
  report.steps.push({ step: `budget-after-${tag}`, remaining: r.remaining, usedSinceStart: used });
  if (used > MAX_CALLS) throw new Error(`budget cap ${MAX_CALLS} exceeded (${used} used)`);
  return used;
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-live-softnav-"));
const chrome = spawn(
  chromeBin,
  [
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profile}`,
    `--load-extension=${extDir}`,
    `--disable-extensions-except=${extDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1200,900",
    "about:blank",
  ],
  { stdio: "ignore" },
);
let cdp = null;
let exitCode = 0;
try {
  let version = null;
  for (let i = 0; i < 60 && version === null; i++) {
    await sleep(500);
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then(
      (r) => r.json(),
      () => null,
    );
  }
  if (version === null) throw new Error("browser did not start");
  report.browser = version.Browser;
  cdp = await Cdp.connect(version.webSocketDebuggerUrl);
  const { targetInfos } = await cdp.send("Target.getTargets");
  const pg = targetInfos.find((t) => t.type === "page");
  const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId: pg.targetId, flatten: true });
  const P = (m, p = {}) => cdp.send(m, p, s);
  const docRequests = [];
  const mainStatuses = [];
  const swSessions = new Set();
  const swNet = []; // requests the extension's service worker made (github hosts), with status
  let rateStop = null;
  cdp.onEvent = (msg) => {
    if (msg.method === "Target.attachedToTarget" && msg.params.targetInfo.type === "service_worker") {
      swSessions.add(msg.params.sessionId);
      cdp.send("Network.enable", {}, msg.params.sessionId).catch(() => {});
    }
    if (swSessions.has(msg.sessionId)) {
      if (msg.method === "Network.requestWillBeSent" && /github/.test(msg.params.request.url))
        swNet.push({ url: msg.params.request.url.replace(/\?.*$/, ""), status: null, id: msg.params.requestId });
      if (msg.method === "Network.responseReceived") {
        const r = swNet.find((x) => x.id === msg.params.requestId);
        if (r) r.status = msg.params.response.status;
        if (msg.params.response.status === 403 || msg.params.response.status === 429)
          rateStop = `service worker request got HTTP ${msg.params.response.status}`;
      }
      return;
    }
    if (msg.sessionId !== s) return;
    if (msg.method === "Network.requestWillBeSent" && msg.params.type === "Document")
      docRequests.push(msg.params.request.url);
    if (msg.method === "Network.responseReceived" && msg.params.type === "Document")
      mainStatuses.push(msg.params.response.status);
  };
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await P("Page.enable");
  await P("Runtime.enable");
  await P("DOM.enable");
  await P("Network.enable");
  await P("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  const ev = async (expression) => {
    const r = await P("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result.value;
  };
  const waitFor = async (fn, ms, step = 250) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn().catch(() => null);
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  };
  let n = 0;
  const shot = async (name) => {
    const r = await P("Page.captureScreenshot", { format: "png" });
    const rel = path.join("screens", `${String(++n).padStart(2, "0")}-${name}.png`);
    fs.writeFileSync(path.join(outDir, rel), Buffer.from(r.data, "base64"));
    return rel;
  };
  const cards = async () => {
    try {
      return cardsFromTree((await P("DOM.getDocument", { depth: -1, pierce: true })).root).map((c) => ({
        text: c.text,
        shown: c.buttons.filter((b) => b.visible).map((b) => b.label),
        _b: c.buttons,
      }));
    } catch {
      return [];
    }
  };
  const pubCards = async () => (await cards()).map(({ text, shown }) => ({ text, shown }));
  const mouse = (type, x, y, extra = {}) => P("Input.dispatchMouseEvent", { type, x, y, ...extra });
  const click = async (x, y, modifiers = 0) => {
    await mouse("mouseMoved", x, y, { modifiers });
    await mouse("mousePressed", x, y, { button: "left", clickCount: 1, modifiers });
    await mouse("mouseReleased", x, y, { button: "left", clickCount: 1, modifiers });
  };
  const press = async (label) => {
    for (const c of await cards()) {
      const b = c._b.find((x) => x.label === label && x.visible);
      if (b === undefined) continue;
      const r = await P("DOM.getBoxModel", { nodeId: b.nodeId }).catch(() => null);
      if (r === null) return false;
      const q = r.model.content;
      await click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2);
      return true;
    }
    return false;
  };
  const hint = () =>
    ev(
      `(() => { const n = document.querySelectorAll('script[type="application/json"][data-target="react-app.embeddedData"]'); if (n.length !== 1) return { scripts: n.length }; try { const r = JSON.parse(n[0].textContent).payload.codeViewLayoutRoute; return { scripts: 1, oid: r.refInfo.currentOid, name: r.refInfo.name, path: r.path }; } catch (e) { return { scripts: 1, unreadable: true }; } })()`,
    );
  const state = async () => ({
    href: await ev("location.href"),
    hint: await hint(),
    scrollY: await ev("Math.round(window.scrollY)"),
    marker: await ev("window.__liveMarker ?? null"),
    lineText: await ev(`document.getElementById('LC${LINE}')?.textContent ?? null`),
    cards: await pubCards(),
  });
  const tokenPoint = (col) =>
    `(() => { const el = document.getElementById('LC${LINE}'); if (!el) return null; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let at = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.textContent || ""; if (${col} >= at && ${col} + ${TOKEN.length} <= at + t.length) { const r = document.createRange(); r.setStart(n, ${col} - at); r.setEnd(n, ${col} + ${TOKEN.length} - at); const b = r.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; } at += t.length; } return null; })()`;
  const metaClick = async () => {
    const col = String(await ev(`document.getElementById('LC${LINE}')?.textContent`)).indexOf(TOKEN);
    if (col < 0) return false;
    const p0 = await ev(tokenPoint(col));
    if (p0 === null) return false;
    await mouse("mouseMoved", p0.x, p0.y);
    await sleep(700);
    const p = (await ev(tokenPoint(col))) ?? p0;
    await P("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Meta",
      code: "MetaLeft",
      windowsVirtualKeyCode: 91,
      modifiers: META,
    });
    await click(p.x, p.y, META);
    await P("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      windowsVirtualKeyCode: 91,
      modifiers: 0,
    });
    return true;
  };
  const load = async (u) => {
    mainStatuses.length = 0;
    await P("Page.navigate", { url: u });
    const ok = await waitFor(() => ev(`!!document.getElementById('LC${LINE}')`), 45_000, 500);
    if (!ok) throw new Error(`page did not load: ${u} statuses ${JSON.stringify(mainStatuses)}`);
    if (mainStatuses.some((c) => c === 403 || c === 429)) throw new Error("403/429 from github.com: stop");
    await sleep(2500);
    await ev(`window.__liveMarker = 'live-no-reload-marker'`);
  };
  const rec = (step, data) => {
    report.steps.push({ step, ...data });
    console.log(step, JSON.stringify(data).slice(0, 400));
  };
  // ---- Step 1: baseline, permalink A, hint is A's commit.
  await load(url(SHA_A));
  rec("1-load-permalink-A", { ...(await state()), shot: await shot("permalink-A-loaded") });

  const swSince = (k) => swNet.slice(k).map(({ url, status }) => ({ url, status }));
  const checkStop = async (tag) => {
    if (rateStop !== null) throw new Error(`stop: ${rateStop}`);
    return guardBudget(tag);
  };
  const softNav = (u) =>
    ev(
      `(() => { history.pushState(history.state, '', ${JSON.stringify(u)}); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); })()`,
    );
  const waitHint = (sha) =>
    waitFor(
      async () => (await hint()).oid === sha && (await ev(`!!document.getElementById('LC${LINE}')`)),
      15_000,
      300,
    );
  const waitCard = (re, ms) => waitFor(async () => (await pubCards()).some((c) => re.test(c.text)), ms);

  // Extension isolated-world context of the CURRENT document (changes on every document load); BOOTED is set once the lazy chunk booted.
  const isoCtx = async () => {
    const ctxs = [];
    const prev = cdp.onEvent;
    cdp.onEvent = (m) => {
      prev?.(m);
      if (m.method === "Runtime.executionContextCreated" && m.sessionId === s) ctxs.push(m.params.context);
    };
    await P("Runtime.disable");
    await P("Runtime.enable");
    await sleep(600);
    cdp.onEvent = prev;
    return (
      ctxs.find(
        (c) => c.auxData?.type === "isolated" && c.auxData?.isDefault !== true && c.name === "Codebax in Browser",
      )?.id ?? null
    );
  };
  const booted = async (ctx) => {
    const r = await P("Runtime.evaluate", {
      expression: "!!document[Symbol.for('cib.lazy.booted')]",
      contextId: ctx,
      returnByValue: true,
    });
    return r.result?.value === true;
  };

  // ---- Part 1 (D5): soft navigation to another commit's permalink; nothing may navigate, nothing may answer for the wrong commit.
  let k = swNet.length;
  const docs1 = docRequests.length;
  await softNav(url(SHA_B));
  const rebound = await waitHint(SHA_B);
  rec("2-D5-soft-nav-A-to-B", {
    ...(await state()),
    pageHintFollowedToB: rebound !== null,
    documentRequestsDuringSoftNav: docRequests.length - docs1,
    shot: await shot("soft-nav-B"),
  });
  await mouse("mouseMoved", 600, 600);
  await sleep(300);
  await metaClick();
  await sleep(4000);
  rec("3-D5-cmd-click-after-soft-nav", {
    ...(await state()),
    swRequests: swSince(k),
    documentRequestsSinceLoad: docRequests.slice(1),
    shot: await shot("cmd-click-after-soft-nav"),
  });
  await checkStop("part1");

  if (process.argv.includes("--race")) {
    // ---- Part 2 (D4): the reply for commit A arrives after the page moved to B: stale chip, no navigation, Refresh only on explicit click.
    await load(url(SHA_A));
    const ctx = await isoCtx();
    const docs2 = docRequests.length;
    const scrollBefore = await ev("Math.round(window.scrollY)");
    k = swNet.length;
    const col = String(await ev(`document.getElementById('LC${LINE}')?.textContent`)).indexOf(TOKEN);
    const p0 = await ev(tokenPoint(col));
    await mouse("mouseMoved", p0.x, p0.y); // first intent: the shard request for A starts (API calls)
    let bootedAt = null;
    const t0 = Date.now();
    while (ctx !== null && Date.now() - t0 < 8000 && !(await booted(ctx))) await sleep(15);
    bootedAt = Date.now() - t0;
    await P("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Meta",
      code: "MetaLeft",
      windowsVirtualKeyCode: 91,
      modifiers: META,
    });
    await click(p0.x, p0.y, META);
    await P("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Meta",
      code: "MetaLeft",
      windowsVirtualKeyCode: 91,
      modifiers: 0,
    });
    await sleep(Number(arg("race-ms") ?? 60));
    const swAtMove = swNet.length;
    await softNav(url(SHA_B)); // the page moves to B while A's lookup is still in flight
    await waitHint(SHA_B);
    const stale = await waitCard(new RegExp(STALE_TEXT), 20_000);
    await sleep(1500);
    rec("4-D4-stale-chip", {
      ...(await state()),
      staleChipShown: stale !== null,
      bootedWaitMs: bootedAt,
      scrollBefore,
      swRequestsBeforeMove: swSince(k).slice(0, swAtMove - k),
      swRequests: swSince(k),
      documentRequestsDuringPart2: docRequests.slice(docs2),
      shot: await shot("stale-chip"),
    });
    await checkStop("part2");
    await sleep(6000);
    rec("5-D4-no-auto-reload", {
      marker: await ev("window.__liveMarker ?? null"),
      href: await ev("location.href"),
      documentRequestsDuringPart2: docRequests.slice(docs2),
    });
    if (stale !== null) {
      const docs3 = docRequests.length;
      const pressed = await press("Refresh");
      await sleep(1000);
      await waitFor(
        async () =>
          (await ev("window.__liveMarker ?? null")) === null && (await ev(`!!document.getElementById('LC${LINE}')`)),
        30_000,
        500,
      );
      await sleep(2500);
      rec("6-D4-after-refresh", {
        pressed,
        ...(await state()),
        documentRequestsAfterRefresh: docRequests.slice(docs3),
        shot: await shot("after-refresh"),
      });
    }
  }

  // ---- Part 3 (D4, zero API calls): the URL names another commit than the page content shows (replaceState, no content change), so the page hint is
  // NOT the URL's commit. The extension must refuse (stale chip with Refresh), never navigate, never reload by itself, keep the reader's position.
  // SYNTHETIC trigger: it stands in for "the page is stale relative to the observed commit"; GitHub itself did not move a branch.
  await load(url(SHA_A));
  const ctx3 = await isoCtx();
  await ev("window.scrollTo(0, 300)");
  await sleep(500);
  const scrollBefore3 = await ev("Math.round(window.scrollY)");
  const docs3 = docRequests.length;
  k = swNet.length;
  await ev(`history.replaceState(history.state, '', ${JSON.stringify(url(SHA_B))})`);
  await sleep(800);
  rec("7-D4-url-vs-content-mismatch", { ...(await state()), scrollBefore: scrollBefore3, hintIsUrlCommit: false });
  const col3 = String(await ev(`document.getElementById('LC${LINE}')?.textContent`)).indexOf(TOKEN);
  const q = await ev(tokenPoint(col3));
  await mouse("mouseMoved", q.x, q.y); // intent: the lazy chunk boots; the page has no valid hint so no API call is expected
  const tb = Date.now();
  while (ctx3 !== null && Date.now() - tb < 8000 && !(await booted(ctx3))) await sleep(20);
  await sleep(1500);
  const usedAfterIntent = await checkStop("intent-mismatch");
  rec("8-D4-intent-on-mismatched-page", {
    chunkBooted: ctx3 !== null && (await booted(ctx3)),
    apiCallsUsed: usedAfterIntent,
    swRequests: swSince(k),
  });
  if (usedAfterIntent > 0) throw new Error("unexpected API calls on a mismatched page: stop");
  await P("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Alt",
    code: "AltLeft",
    windowsVirtualKeyCode: 18,
    modifiers: 1,
  });
  await click(q.x, q.y, 1); // Alt-click: Find Usages gesture
  await P("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Alt",
    code: "AltLeft",
    windowsVirtualKeyCode: 18,
    modifiers: 0,
  });
  const stale3 = await waitCard(new RegExp(STALE_TEXT), 10_000);
  await sleep(1000);
  rec("9-D4-stale-chip", {
    ...(await state()),
    staleChipShown: stale3 !== null,
    scrollBefore: scrollBefore3,
    swRequests: swSince(k),
    documentRequestsSinceLoad: docRequests.slice(docs3),
    shot: await shot("stale-chip"),
  });
  await checkStop("stale-chip");
  await sleep(6000);
  rec("10-D4-no-auto-reload", {
    marker: await ev("window.__liveMarker ?? null"),
    href: await ev("location.href"),
    documentRequestsSinceLoad: docRequests.slice(docs3),
  });
  if (stale3 !== null) {
    const docs4 = docRequests.length;
    const pressed = await press("Refresh");
    await sleep(1000);
    await waitFor(
      async () =>
        (await ev("window.__liveMarker ?? null")) === null && (await ev(`!!document.getElementById('LC${LINE}')`)),
      30_000,
      500,
    );
    await sleep(2500);
    rec("11-D4-after-refresh", {
      pressed,
      ...(await state()),
      documentRequestsAfterRefresh: docRequests.slice(docs4),
      shot: await shot("after-refresh"),
    });
    await checkStop("after-refresh");
  }
  report.documentRequests = docRequests;
  report.serviceWorkerRequests = swNet.map(({ url, status }) => ({ url, status }));
} catch (e) {
  report.error = String(e?.message ?? e);
  console.log("ERROR", report.error);
  exitCode = 1;
} finally {
  try {
    report.rateLimitAfter = (await rateLimit()).remaining;
  } catch {
    // no rate limit read
  }
  cdp?.close();
  chrome.kill();
  await sleep(500);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.exit(exitCode);
