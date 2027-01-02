// G2: the golden journey on LIVE github.com at the pinned subject (sindresorhus/ky @ 3541888), in a real Chrome for Testing with the built
// extension (Tier A switch ON, the experimental behaviour the journey exercises) and a throw-away profile. Real CDP input events. Bounded and
// rate-limit aware: a preflight reads GitHub's unauthenticated rate limit (that call is free) and refuses to start below the budget; every
// failure that is the network's, GitHub's or the browser launch's is BLOCKED, never PASS and never FAIL; a product failure is FAIL and is
// never retried. Infrastructure failures are retried a bounded number of times with a backoff.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "../cdp.mjs";
import { cardsFromTree } from "../partialFixture.mjs";
import { driveJourneyTail, scrollLineIntoView } from "./pyLiveDrive.mjs";
import { KY, PY_EXPECT, PY_LIVE } from "./scenarios.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const FORBIDDEN_PORTS = new Set([9333, 9339, 9340, 3333, 9350]); // other sessions' browsers: never touched
export const MIN_RATE_LIMIT_PER_FLOW = 8; // unauthenticated core calls one flow may use (measured: 4 per flow, a lookup of an unseen commit and one index job; cancel-retry runs two jobs)
const FLOW_BUDGET_MS = 4 * 60_000;
export const MARKER = "golden-no-reload-marker";
const META = 4;

const asCards = (root) =>
  cardsFromTree(root).map((c) => ({ text: c.text, shown: c.buttons.filter((b) => b.visible).map((b) => b.label) }));

/** Preflight: GitHub reachable and enough unauthenticated rate limit for `flows` flows. Free call (rate_limit is not counted). */
export async function preflight(flows, fetchImpl = fetch) {
  try {
    const res = await fetchImpl("https://api.github.com/rate_limit", {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": "codebax-golden-journey/1 (read-only)", accept: "application/vnd.github+json" },
    });
    if (res.status !== 200) return { ok: false, reason: `api.github.com/rate_limit answered HTTP ${res.status}` };
    const j = await res.json();
    const remaining = j?.resources?.core?.remaining;
    const reset = j?.resources?.core?.reset;
    if (typeof remaining !== "number") return { ok: false, reason: "the rate limit answer has no core.remaining" };
    const need = flows * MIN_RATE_LIMIT_PER_FLOW;
    if (remaining < need)
      return {
        ok: false,
        reason: `rate limit: ${remaining} core calls left, ${need} needed; resets at ${new Date(reset * 1000).toISOString()}`,
        remaining,
        reset,
      };
    return { ok: true, remaining };
  } catch (e) {
    return { ok: false, reason: `github.com is not reachable: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

async function waitFor(fn, ms, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

/** One live flow. Returns { flow } (observations) or { blocked } (infrastructure) or { error } (the browser could not be driven). */
async function liveFlow({ mode, chromeBin, extDir, outDir, port, log }) {
  if (FORBIDDEN_PORTS.has(port)) throw new Error(`port ${port} belongs to another session`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `golden-g2-${mode}-`));
  const shots = [];
  // the "journey" mode is the Python live subject (GJ-PY-JOURNEY-001, CIB-45); every other mode is the TypeScript subject
  const subject = mode === "journey" ? PY_LIVE : KY;
  const startUrl = `https://github.com/${subject.repo}/blob/${subject.sha}/${subject.startPath}`;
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
      // Optional egress evidence (eval-build verify): Chrome's own net log lists every request of the browser, the extension included.
      // The browser's own background services are switched off then, so the log is not full of Google hosts unrelated to the extension.
      ...(process.env.CBX_GOLDEN_NETLOG_DIR
        ? [
            `--log-net-log=${path.join(process.env.CBX_GOLDEN_NETLOG_DIR, `${mode}.netlog.json`)}`,
            "--disable-background-networking",
            "--disable-sync",
            "--disable-component-update",
            "--disable-default-apps",
            "--disable-features=AutofillServerCommunication,OptimizationHints",
          ]
        : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let spawnError = null;
  chrome.on("error", (e) => {
    spawnError = e;
  });
  let cdp = null;
  const flow = {
    offer: null,
    idle: null,
    afterIdleDismiss: null,
    afterCancel: null,
    retryRunning: null,
    retryEnded: null,
    jobEnded: null,
    afterFinishedDismiss: null,
    next: null,
    progress: [],
    marker: null,
    markerExpected: MARKER,
    documentRequests: null,
    openUrl: null,
    pipelineEvidence: null,
  };
  let browser = { product: null };
  try {
    await sleep(500);
    if (spawnError !== null)
      return {
        blocked: `the browser could not be started: ${String(spawnError.message).slice(0, 120)}`,
        retryable: false,
      };
    const version = await waitFor(
      async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).json(),
      30_000,
      500,
    );
    if (version === null)
      return { blocked: "the browser did not start (no DevTools endpoint in 30 s)", retryable: true };
    browser = { product: version.Browser, protocol: version["Protocol-Version"] };
    cdp = await Cdp.connect(version.webSocketDebuggerUrl);
    const { targetInfos } = await cdp.send("Target.getTargets");
    const pg = targetInfos.find((t) => t.type === "page");
    const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId: pg.targetId, flatten: true });
    const P = (m, p = {}, to) => cdp.send(m, p, s, to);
    const docRequests = [];
    let mainStatus = null;
    cdp.onEvent = (msg) => {
      if (msg.sessionId !== s) return;
      if (msg.method === "Network.requestWillBeSent" && msg.params.type === "Document")
        docRequests.push(msg.params.request.url);
      if (
        msg.method === "Network.responseReceived" &&
        msg.params.type === "Document" &&
        msg.params.response.url.split("#")[0] === startUrl
      )
        mainStatus = msg.params.response.status;
    };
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
    let n = 0;
    const saveShot = async (name, base64) => {
      const rel = path.join("screens", `g2-${mode}-${String(++n).padStart(2, "0")}-${name}.png`);
      fs.mkdirSync(path.join(outDir, "screens"), { recursive: true });
      fs.writeFileSync(path.join(outDir, rel), Buffer.from(base64, "base64"));
      shots.push(rel);
    };
    const shot = async (name) => saveShot(name, (await P("Page.captureScreenshot", { format: "png" })).data);
    const mouse = (type, x, y, extra = {}) => P("Input.dispatchMouseEvent", { type, x, y, ...extra });
    const click = async (x, y, modifiers = 0) => {
      await mouse("mouseMoved", x, y, { modifiers });
      await mouse("mousePressed", x, y, { button: "left", clickCount: 1, modifiers });
      await mouse("mouseReleased", x, y, { button: "left", clickCount: 1, modifiers });
    };
    const cards = async () => {
      try {
        return asCards((await P("DOM.getDocument", { depth: -1, pierce: true })).root);
      } catch {
        return [];
      }
    };
    const rawCards = async () => {
      try {
        return cardsFromTree((await P("DOM.getDocument", { depth: -1, pierce: true })).root);
      } catch {
        return [];
      }
    };
    const press = async (label) => {
      for (const c of await rawCards()) {
        const b = c.buttons.find((x) => x.label === label && x.visible);
        if (b === undefined) continue;
        const r = await P("DOM.getBoxModel", { nodeId: b.nodeId }).catch(() => null);
        if (r === null) return false;
        const q = r.model.content;
        await click((q[0] + q[4]) / 2, (q[1] + q[5]) / 2);
        return true;
      }
      return false;
    };
    const waitButton = (label, ms) => waitFor(async () => (await cards()).some((c) => c.shown.includes(label)), ms);
    const pressEscape = async () => {
      for (const type of ["rawKeyDown", "keyUp"])
        await P("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    };
    const tokenPoint = (line, col, len) =>
      `(() => { const el = document.getElementById('LC${line}'); if (!el) return null; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let at = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.textContent || ""; if (${col} >= at && ${col} + ${len} <= at + t.length) { const r = document.createRange(); r.setStart(n, ${col} - at); r.setEnd(n, ${col} + ${len} - at); const b = r.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; } at += t.length; } return null; })()`;
    let col = -1;
    const metaClick = async () => {
      // bring the token line into view and settled (a call site far down a Python file is off the first screen; line 4 of the TypeScript subject stays at the top)
      await scrollLineIntoView(ev, sleep, subject.startLine);
      const p0 = await ev(tokenPoint(subject.startLine, col, subject.startToken.length));
      if (p0 === null) return false;
      await mouse("mouseMoved", p0.x, p0.y);
      await sleep(700);
      const p = (await ev(tokenPoint(subject.startLine, col, subject.startToken.length))) ?? p0;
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

    await P("Page.navigate", { url: startUrl });
    const loaded = await waitFor(() => ev(`!!document.getElementById('LC${subject.startLine}')`), 45_000, 500);
    if (!loaded) {
      if (mainStatus !== null && mainStatus !== 200)
        return { blocked: `github.com answered HTTP ${mainStatus} for the pinned page`, retryable: mainStatus >= 500 };
      if (mainStatus === null) return { blocked: "the pinned page did not load in 45 s (network)", retryable: true };
      return {
        flow,
        shots,
        browser,
        error: `the pinned page loaded (HTTP 200) but line ${subject.startLine} was not found: live DOM drift`,
      };
    }
    await sleep(2500);
    await ev(`window.__goldenMarker = ${JSON.stringify(MARKER)}`);
    const line = await ev(`document.getElementById('LC${subject.startLine}')?.textContent`);
    col = String(line).indexOf(subject.startToken);
    if (col < 0)
      return {
        flow,
        shots,
        browser,
        error: `token ${subject.startToken} not on line ${subject.startLine}: ${JSON.stringify(line)}`,
      };

    // 1. unindexed
    log(`${mode}: first lookup`);
    await metaClick();
    const offered = await waitButton("Index this version", 15_000);
    flow.offer = await cards();
    await shot("unindexed-offer");
    if (!offered && mode === "journey")
      return { flow, shots, browser, error: `the first lookup did not offer indexing: ${JSON.stringify(flow.offer)}` }; // no 4-minute wait for a job that never starts
    // 2. real indexing
    await press("Index this version");
    await waitButton("Start indexing", 8_000);
    flow.idle = await cards();
    await shot("index-view-idle");
    if (mode === "idle-dismiss" || mode === "idle-escape") {
      // CIB-144: the idle view is dismissed before any job starts; the run ends here (one lookup of the unseen commit, no index job)
      if (mode === "idle-dismiss") await press("Dismiss");
      else await pressEscape();
      await sleep(600);
      flow.afterIdleDismiss = await cards();
      await shot(mode === "idle-dismiss" ? "idle-dismissed" : "idle-escaped");
      return { flow, shots, browser };
    }
    await press("Start indexing");
    if (mode === "cancel-retry") {
      // CIB-144: cancel the running job, then Try again starts a second job that runs to the end
      flow.cancelPressed = (await waitButton("Cancel", 20_000)) ? await press("Cancel") : false;
      if (flow.cancelPressed) {
        await waitFor(async () => (await cards()).some((c) => /cancelled/i.test(c.text)), 15_000);
        flow.afterCancel = await cards();
        await shot("cancelled");
        flow.retryPressed = await press("Try again");
        if (flow.retryPressed) {
          flow.retryRunning = (await waitButton("Cancel", 20_000)) ? await cards() : null;
          await waitFor(
            async () => (await cards()).some((c) => /Partial index:|Indexing complete/.test(c.text)),
            FLOW_BUDGET_MS,
          );
          flow.retryEnded = await cards();
          await shot("retry-finished");
        }
      }
      return { flow, shots, browser };
    }
    const t0 = Date.now();
    let last = "";
    while (Date.now() - t0 < FLOW_BUDGET_MS) {
      const text = (await cards()).map((c) => c.text).join(" | ");
      if (text !== last) {
        last = text;
        flow.progress.push(text);
      }
      if (/Partial index:|Indexing complete|failed|cancelled|unavailable/i.test(text)) break;
      await sleep(250);
    }
    await sleep(500);
    flow.jobEnded = await cards();
    await shot("finished");
    const sawProgress = flow.progress.some((t) => /Indexing \d+ of \d+ files/.test(t));
    flow.pipelineEvidence = {
      jobRequests: sawProgress ? 1 : 0,
      source: "live progress text from the worker (Indexing N of M files)",
    };
    const finishedText = flow.jobEnded.map((c) => c.text).join(" | ");
    if (!/Partial index:|Indexing complete/.test(finishedText)) {
      const after = await preflight(1);
      if (!after.ok) return { blocked: `the index job did not finish and then: ${after.reason}`, retryable: false };
    }
    if (mode === "journey") {
      await driveJourneyTail({
        P,
        ev,
        cdp,
        flow,
        cards,
        press,
        mouse,
        click,
        shot,
        saveShot,
        waitFor,
        sleep,
        startUrl,
        subject,
        metaClick,
        tokenPoint,
        expect: PY_EXPECT.g2,
      });
      return { flow, shots, browser };
    }
    // 3. dismiss / escape / direct, then the very next lookup on the same document
    if (mode === "dismiss") {
      await press("Dismiss");
      await sleep(600);
      flow.afterFinishedDismiss = await cards();
      await shot("dismissed");
    } else if (mode === "escape") {
      await pressEscape();
      await sleep(600);
      flow.afterFinishedDismiss = await cards();
      await shot("escaped");
    }
    const docsBefore = docRequests.length;
    await metaClick();
    await waitFor(
      async () => (await cards()).some((c) => /definition at|Not found|No definition/i.test(c.text)),
      20_000,
    );
    flow.next = await cards();
    flow.marker = await ev("window.__goldenMarker").catch(() => null);
    flow.documentRequests = docRequests.length - docsBefore;
    await shot("next-lookup-label");
    // 4. Open
    if (await press("Open")) {
      await waitFor(async () => (await ev("location.href")) !== startUrl, 15_000);
      await sleep(1500);
      flow.openUrl = await ev("location.href");
      await shot("opened-definition");
    }
    return { flow, shots, browser };
  } finally {
    cdp?.close();
    chrome.kill();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true }); // own throw-away profile under the OS temp dir
  }
}

/**
 * @returns {Promise<{ flows: Record<string, object>, screenshots: Record<string,string[]>, browser: object|null, notes: string[] }>}
 */
export async function runG2({
  modes,
  chromeBin,
  extDir,
  outDir,
  port,
  retries = 1,
  backoffMs = 10_000,
  log = console.log,
  preflightImpl = preflight,
  liveFlowImpl = liveFlow,
}) {
  const flows = {};
  const screenshots = {};
  const notes = [];
  let browser = null;
  const pre = await preflightImpl(modes.length);
  if (!pre.ok) {
    for (const m of modes) flows[m] = { blocked: pre.reason };
    return { flows, screenshots, browser, notes: [`preflight: ${pre.reason}`] };
  }
  notes.push(`rate limit remaining before the run: ${pre.remaining}`);
  for (const mode of modes) {
    let result = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        result = await liveFlowImpl({ mode, chromeBin, extDir, outDir, port, log });
      } catch (e) {
        result = { blocked: `could not drive the browser: ${String(e?.message ?? e).slice(0, 160)}`, retryable: true };
      }
      if (result.blocked !== undefined && result.retryable === true && attempt < retries) {
        notes.push(
          `${mode}: attempt ${attempt + 1} BLOCKED (${result.blocked}); retrying after ${backoffMs} ms (infrastructure only)`,
        );
        await sleep(backoffMs);
        continue;
      }
      break; // a product failure (a flow was observed) is never retried
    }
    if (result.blocked !== undefined) flows[mode] = { blocked: result.blocked };
    else {
      flows[mode] = result.flow;
      screenshots[mode] = result.shots;
      browser = result.browser ?? browser;
      if (result.error) notes.push(`${mode}: ${result.error}`);
    }
  }
  return { flows, screenshots, browser, notes };
}
