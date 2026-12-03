// Native symbols-panel driver (CIB-21, ADR-0001 falsifier 1 at scale). For labelled corpus packets it opens PUBLIC github.com blob pages at
// the pinned SHA in a pinned Chrome for Testing (no login, no cookies, no token), clicks the labelled token, and dumps the raw text of
// GitHub's native symbols panel per query to JSON. Parsing and scoring happen later (tools/scorer/native_panel.py, panel_evidence.py).
//
// env: CHROME_BIN, LABELS (corpus/heldout/labels-*.json), OUT_DIR; optional MAX_PACKETS (default 3), USES_PER_PACKET (3),
//      MAX_QUERIES (default 20), DELAY_MS (4000 base pause between page loads), DEADLINE_MS (default 600000), CHROME_NO_SANDBOX=1.
// A 429/403 or a rate-limit/captcha page aborts the whole run at once (recorded, never retried). Exit 0 means the run completed or
// aborted with its evidence written; the verdict is never decided here.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "../chrome-e2e/cdp.mjs";
import {
  ABORTING,
  blobUrl,
  checkedDelayMs,
  classifyNavigation,
  EVIDENCE_FORMAT,
  isSymbolsPanel,
  locateToken,
  MAX_CONSECUTIVE_FAILURES,
  nextDelayMs,
  nextFailureStreak,
  planQueries,
  withinBudget,
} from "./lib.mjs";

const need = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const num = (k, d) => {
  const n = Number(process.env[k] ?? d);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${k} must be a non-negative integer`);
  return n;
};
const CHROME_BIN = need("CHROME_BIN");
const OUT_DIR = path.resolve(need("OUT_DIR"));
const labels = JSON.parse(fs.readFileSync(need("LABELS"), "utf8"));
const maxPackets = num("MAX_PACKETS", 3);
const maxQueries = num("MAX_QUERIES", 20);
const delayMs = checkedDelayMs(num("DELAY_MS", 4000));
const deadlineMs = num("DEADLINE_MS", 600_000);
const usesPerPacket = num("USES_PER_PACKET", 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT_DIR, { recursive: true });

const plan = planQueries(labels, { limit: maxPackets, usesPerPacket });
const meta = {
  format: EVIDENCE_FORMAT,
  source: "github.com blob pages, public, no login",
  language: labels.language ?? null,
  startedAt: new Date().toISOString(),
  limits: { maxPackets, maxQueries, delayMs, deadlineMs, usesPerPacket },
  planned: plan.length,
  aborted: null,
};
const queries = [];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-panel-profile-"));
const args = [
  `--user-data-dir=${profile}`,
  "--headless=new",
  "--remote-debugging-port=0",
  "--remote-allow-origins=*",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--window-size=1500,950",
  ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
  "about:blank",
];
meta.chrome = { binary: path.basename(CHROME_BIN), noSandbox: process.env.CHROME_NO_SANDBOX === "1" };
const chrome = spawn(CHROME_BIN, args, { stdio: "ignore" });
let cdp;
const finish = () => {
  meta.finishedAt = new Date().toISOString();
  meta.counts = {};
  for (const q of queries) meta.counts[q.status] = (meta.counts[q.status] ?? 0) + 1;
  fs.writeFileSync(path.join(OUT_DIR, "panel-evidence.json"), `${JSON.stringify({ ...meta, queries }, null, 1)}\n`);
  cdp?.close();
  chrome.kill("SIGTERM");
  fs.rmSync(profile, { recursive: true, force: true });
};

try {
  const portFile = path.join(profile, "DevToolsActivePort");
  let ws = null;
  for (let i = 0; i < 90 && ws === null; i++) {
    if (fs.existsSync(portFile)) {
      const [p, p2] = fs.readFileSync(portFile, "utf8").trim().split("\n");
      if (p2) ws = `ws://127.0.0.1:${p}${p2}`;
    }
    if (ws === null) await sleep(500);
  }
  if (ws === null) throw new Error("Chrome did not publish DevToolsActivePort");
  cdp = await Cdp.connect(ws);
  const version = await cdp.send("Browser.getVersion");
  meta.chrome.product = version.product;
  meta.chrome.userAgent = version.userAgent;
  let sessionId = null;
  const call = (m, p, t) => cdp.send(m, p, sessionId, t);
  const evaluate = async (expression) => {
    const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script failed: ${r.exceptionDetails.text}`);
    return r.result.value;
  };
  let docStatus = 0;
  cdp.onEvent = (msg) => {
    if (msg.sessionId === sessionId && msg.method === "Network.responseReceived" && msg.params.type === "Document")
      docStatus = msg.params.response.status;
  };
  // A fresh tab per query: no panel, scroll or fragment state survives from the previous query, and every load yields a Document response.
  const openTab = async () => {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
    await call("Page.enable");
    await call("Network.enable");
    return targetId;
  };

  const startedMs = Date.now();
  let failureStreak = 0;
  for (const q of plan) {
    if (!withinBudget({ done: queries.length, maxQueries, startedMs, nowMs: Date.now(), deadlineMs })) {
      meta.aborted = meta.aborted ?? "budget-exhausted";
      break;
    }
    if (queries.length > 0) await sleep(nextDelayMs(delayMs, queries.length));
    const rec = { ...q, url: blobUrl(q.repo, q.sha, q.file, q.line) };
    const t0 = Date.now();
    let targetId = null;
    try {
      targetId = await openTab();
      docStatus = 0;
      await call("Page.navigate", { url: rec.url });
      for (let i = 0; i < 60; i++) {
        if ((await evaluate("document.readyState")) === "complete" && docStatus !== 0) break;
        await sleep(500);
      }
      await sleep(3000); // the code view hydrates after load
      const body = await evaluate("document.body ? document.body.innerText.slice(0, 4000) : ''");
      const nav = classifyNavigation(docStatus, body);
      rec.httpStatus = docStatus;
      if (nav !== "ok") {
        rec.status = nav;
        if (ABORTING.has(nav)) meta.aborted = `${nav} at query ${rec.id} (http ${docStatus})`;
      } else {
        const rowText = await evaluate(
          `(() => { const r = document.querySelector("#LC${q.line}") ?? document.querySelector('[data-line-number="${q.line}"]'); return r ? r.textContent : null; })()`,
        );
        if (rowText === null) rec.status = "row-not-found";
        else {
          const loc = locateToken(rowText, q.col_cp, q.token);
          if (loc.error) rec.status = loc.error;
          else {
            const pos = await evaluate(`(() => {
              const row = document.querySelector("#LC${q.line}") ?? document.querySelector('[data-line-number="${q.line}"]'); const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
              let left = ${loc.offset + 1}, n;
              while ((n = w.nextNode())) { if (left <= n.textContent.length) { const r = document.createRange(); r.setStart(n, left - 1); r.setEnd(n, left);
                const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } left -= n.textContent.length; }
              return null; })()`);
            if (pos === null) rec.status = "token-not-in-dom";
            else {
              for (const type of ["mousePressed", "mouseReleased"])
                await call("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y, button: "left", clickCount: 1 });
              await sleep(5000);
              rec.panelText = await evaluate(
                `(() => { const el = document.querySelector('[data-testid="symbols-pane"], [aria-label*="ymbol" i], #symbols-pane') ?? document.querySelector("aside"); return el ? el.innerText.slice(0, 20000) : null; })()`,
              );
              rec.status = isSymbolsPanel(rec.panelText) ? "panel" : "no-panel";
            }
          }
        }
      }
    } catch (e) {
      rec.status = "error";
      rec.error = String(e.message ?? e);
    }
    if (targetId !== null) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    rec.ms = Date.now() - t0;
    queries.push(rec);
    console.log(rec.id, rec.status);
    failureStreak = nextFailureStreak(failureStreak, rec.status);
    if (failureStreak >= MAX_CONSECUTIVE_FAILURES)
      meta.aborted = meta.aborted ?? `${failureStreak} consecutive navigation failures at query ${rec.id}`;
    if (meta.aborted) break;
  }
  if (meta.aborted === null && queries.length < plan.length) meta.aborted = "budget-exhausted";
} catch (e) {
  meta.aborted = `driver-error: ${String(e.message ?? e)}`;
} finally {
  finish();
}
