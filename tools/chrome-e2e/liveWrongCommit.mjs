// Live github.com wrong-commit check (CIB-25 row 14b, release-blocking). Design: docs/engineering/evidence/CIB-25/14b-live-wrong-commit-design-2026-12-12.md.
// One real Chrome for Testing, the BUILT extension (Tier A build, as the live G2 run), a throw-away profile, anonymous (no token, no login),
// real CDP input. Nothing is created in or pushed to any repository. The decisions live in liveWrongCommitLib.mjs (pure, unit tested); this file
// only observes.
// Usage: node liveWrongCommit.mjs --chrome <bin> --ext <dir> --out <dir> --port <9500-9599> [--max-calls 36]
// Exit: 0 PASS, 1 FAIL, 2 NOT_VERIFIED, 3 BLOCKED (budget, network, browser), 4 usage error.
// Heavy work: run `memory-admission.py check --weight heavy` first (see the design, section 6).

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "./cdp.mjs";
import {
  assertPortsFree,
  installReaper,
  PROFILE_PREFIX,
  pidIsSpawnedChrome,
  readPs,
  removeOwnProfile,
  terminateOwn,
} from "./chromeGuard.mjs";
import {
  buildReport,
  checkPort,
  DEFAULT_MAX_CALLS,
  foreignShaIn,
  judgeRun,
  LINE,
  makeBudget,
  SCENARIOS,
  SHA_A,
  SHA_B,
  TOKEN,
} from "./liveWrongCommitLib.mjs";
import { cardsFromTree } from "./partialFixture.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (k) => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? null : process.argv[i + 1];
};
const META = 4;
const UA = { "user-agent": "codebax-live-wrong-commit/1 (read-only)", accept: "application/vnd.github+json" };

async function rateLimit() {
  const res = await fetch("https://api.github.com/rate_limit", { signal: AbortSignal.timeout(15_000), headers: UA });
  if (res.status !== 200) throw new Error(`rate_limit HTTP ${res.status}`);
  return (await res.json()).resources.core.remaining; // free call, not counted
}

const blocked = (why) => {
  console.error(`BLOCKED: ${why}`);
  process.exit(3);
};

let port;
let maxCalls;
try {
  port = checkPort(arg("port"));
  maxCalls = Number(arg("max-calls") ?? DEFAULT_MAX_CALLS);
  if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > DEFAULT_MAX_CALLS)
    throw new Error(`--max-calls must be 1 to ${DEFAULT_MAX_CALLS}`);
  for (const k of ["chrome", "ext", "out"]) if (arg(k) === null) throw new Error(`--${k} is required`);
} catch (e) {
  console.error(`usage: ${e.message}`);
  process.exit(4);
}
const chromeBin = arg("chrome");
const extDir = path.resolve(arg("ext"));
const outDir = path.resolve(arg("out"));

const budget = makeBudget({ maxCalls });
let before;
try {
  before = await rateLimit();
} catch (e) {
  blocked(`github.com API not reachable: ${e.message}`);
}
const started = budget.start(before);
if (!started.ok) blocked(started.reason);
try {
  await assertPortsFree({ PORT: port });
} catch (e) {
  blocked(e.message);
}

fs.mkdirSync(outDir, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), `${PROFILE_PREFIX}live-wrong-commit-`));
const child = spawn(
  chromeBin,
  [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    "--remote-allow-origins=*",
    `--load-extension=${extDir}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1200,900",
    "about:blank",
  ],
  { stdio: "ignore" },
);
const spawnedAtMs = Date.now();
const isOwn = () => pidIsSpawnedChrome(child.pid, { profile, spawnedAtMs }, readPs);
let cdp = null;
let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    cdp?.close();
    await terminateOwn(child, { isOwn, sleep });
  } catch (e) {
    console.error(`cleanup: ${e.message}`);
  }
  removeOwnProfile(profile);
};
installReaper(process, {
  child,
  isOwn,
  profile,
  onSignal: async () => {
    await shutdown();
    process.exit(3);
  },
});

const observations = {};
let browser = null;
let exitCode = 3;
let stoppedBecause = null;
try {
  let version = null;
  for (let i = 0; i < 60 && version === null; i++) {
    await sleep(500);
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then(
      (r) => r.json(),
      () => null,
    );
  }
  if (version === null) throw new Error("the browser did not start");
  browser = version.Browser;
  cdp = await Cdp.connect(version.webSocketDebuggerUrl);
  const { targetInfos } = await cdp.send("Target.getTargets");
  const pg = targetInfos.find((t) => t.type === "page");
  const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId: pg.targetId, flatten: true });
  const P = (m, p = {}) => cdp.send(m, p, s);
  const docRequests = [];
  const mainStatuses = [];
  const swSessions = new Set();
  const swNet = []; // requests the extension's service worker made to github hosts
  cdp.onEvent = (msg) => {
    if (msg.method === "Target.attachedToTarget" && msg.params.targetInfo.type === "service_worker") {
      swSessions.add(msg.params.sessionId);
      cdp.send("Network.enable", {}, msg.params.sessionId).catch(() => {});
    }
    if (swSessions.has(msg.sessionId)) {
      if (msg.method === "Network.requestWillBeSent" && /github/.test(msg.params.request.url))
        swNet.push({
          url: msg.params.request.url.replace(/\?.*$/, ""),
          status: null,
          id: msg.params.requestId,
          sid: msg.sessionId,
        });
      if (msg.method === "Network.responseReceived") {
        const r = swNet.find((x) => x.id === msg.params.requestId);
        if (r) {
          r.status = msg.params.response.status;
          budget.status(r.status);
        }
      }
      return;
    }
    if (msg.sessionId !== s) return;
    if (msg.method === "Network.requestWillBeSent" && msg.params.type === "Document")
      docRequests.push(msg.params.request.url);
    if (msg.method === "Network.responseReceived" && msg.params.type === "Document") {
      mainStatuses.push(msg.params.response.status);
      budget.status(msg.params.response.status);
    }
  };
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  for (const d of ["Page", "Runtime", "DOM", "Network"]) await P(`${d}.enable`);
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
  const rawCards = async () => {
    try {
      return cardsFromTree((await P("DOM.getDocument", { depth: -1, pierce: true })).root);
    } catch {
      return [];
    }
  };
  const cards = async () =>
    (await rawCards()).map((c) => ({ text: c.text, shown: c.buttons.filter((b) => b.visible).map((b) => b.label) }));
  const waitButton = (label, ms) => waitFor(async () => (await cards()).some((c) => c.shown.includes(label)), ms);
  const mouse = (type, x, y, extra = {}) => P("Input.dispatchMouseEvent", { type, x, y, ...extra });
  const click = async (x, y, modifiers = 0) => {
    await mouse("mouseMoved", x, y, { modifiers });
    await mouse("mousePressed", x, y, { button: "left", clickCount: 1, modifiers });
    await mouse("mouseReleased", x, y, { button: "left", clickCount: 1, modifiers });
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
  const tokenPoint = (col) =>
    `(() => { const el = document.getElementById('LC${LINE}'); if (!el) return null; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let at = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.textContent || ""; if (${col} >= at && ${col} + ${TOKEN.length} <= at + t.length) { const r = document.createRange(); r.setStart(n, ${col} - at); r.setEnd(n, ${col} + ${TOKEN.length} - at); const b = r.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; } at += t.length; } return null; })()`;
  const metaClick = async () => {
    const col = String(await ev(`document.getElementById('LC${LINE}')?.textContent`)).indexOf(TOKEN);
    if (col < 0) return false;
    await ev("window.scrollTo(0,0)");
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
  const hintOid = () =>
    ev(
      `(() => { const n = document.querySelectorAll('script[type="application/json"][data-target="react-app.embeddedData"]'); if (n.length !== 1) return null; try { return JSON.parse(n[0].textContent).payload.codeViewLayoutRoute.refInfo.currentOid; } catch { return null; } })()`,
    );
  const forgeHint = (sha) =>
    ev(
      `(() => { const el = document.querySelector('script[data-target="react-app.embeddedData"]'); const d = JSON.parse(el.textContent); d.payload.codeViewLayoutRoute.refInfo.currentOid = ${JSON.stringify(sha)}; el.textContent = JSON.stringify(d); return true; })()`,
    );
  const load = async (u) => {
    mainStatuses.length = 0;
    await P("Page.navigate", { url: u });
    const ok = await waitFor(() => ev(`!!document.getElementById('LC${LINE}')`), 45_000, 500);
    if (!ok) return false;
    await sleep(2500);
    return true;
  };
  const afterStep = async (tag) => {
    const c = budget.check(await rateLimit());
    if (!c.ok) {
      stoppedBecause = `${tag}: ${c.reason}`;
      return false;
    }
    if (budget.stopped() !== null) {
      stoppedBecause = `${tag}: ${budget.stopped()}`;
      return false;
    }
    return true;
  };
  const isAnswer = (c) => /definition at|Not found|No definition/i.test(c.text);
  const isOffer = (c) => c.shown.includes("Index this version") || /not indexed|unindexed/i.test(c.text);
  const apiSince = (k) => swNet.slice(k).filter((r) => /^https:\/\/api\.github\.com\//.test(r.url));
  const tipOf = async (r) => {
    try {
      const b = await cdp.send("Network.getResponseBody", { requestId: r.id }, r.sid);
      return JSON.parse(b.body)?.[0]?.object?.sha ?? null;
    } catch {
      return null;
    }
  };

  // One negative scenario on a fresh document. `displayedSha` null means a branch page: the commit it displays is its own embedded oid.
  const negative = async (id, { forge = null } = {}) => {
    const sc = SCENARIOS[id];
    const loaded = await load(sc.page);
    const pageOid = loaded ? await hintOid() : null;
    const displayed = sc.displayed ?? pageOid;
    const precondition =
      loaded &&
      typeof pageOid === "string" &&
      (sc.displayed === null ? pageOid !== SHA_A && pageOid !== SHA_B : pageOid === sc.displayed);
    if (forge !== null && loaded) await forgeHint(forge);
    const k = swNet.length;
    const d0 = docRequests.length;
    const tokenFound = loaded ? await metaClick() : false;
    await sleep(6000);
    await waitFor(
      async () => (await cards()).some((c) => isAnswer(c) || isOffer(c) || /out of date/.test(c.text)),
      8000,
    );
    const cs = await cards();
    const calls = apiSince(k);
    const heads = calls.find((r) => /\/git\/matching-refs\/heads\//.test(r.url));
    const tip = heads ? await tipOf(heads) : null;
    observations[id] = {
      precondition,
      tokenFound,
      answers: cs.filter(isAnswer).length,
      navigations: docRequests.slice(d0).length,
      replyShaMismatch: foreignShaIn(
        cs.filter(isAnswer).map((c) => c.text),
        displayed,
      ),
      staleChip: cs.some((c) => /out of date/i.test(c.text)),
      offerShown: cs.some(isOffer),
      swCalls: calls.length,
      swIsCommitCalls: calls.filter((r) => /\/commits\//.test(r.url)).length,
      branchMoved: sc.displayed === null && tip !== null && pageOid !== null && tip !== pageOid,
      cards: cs,
    };
    await press("Dismiss");
  };

  // S0: control. Index A (explicit offer, as the G2 flow), then the next lookup must answer for A.
  {
    const loaded = await load(SCENARIOS.S0.page);
    const oid = loaded ? await hintOid() : null;
    let answered = [];
    let tokenFound = false;
    if (loaded) {
      tokenFound = await metaClick();
      if (await waitButton("Index this version", 15_000)) {
        await press("Index this version");
        if (await waitButton("Start indexing", 8000)) {
          await press("Start indexing");
          await waitFor(
            async () => (await cards()).some((c) => /Partial index:|Indexing complete/.test(c.text)),
            4 * 60_000,
          );
        }
      }
      await metaClick();
      await waitFor(async () => (await cards()).some(isAnswer), 20_000);
      answered = (await cards()).filter(isAnswer);
    }
    observations.S0 = {
      precondition: loaded && oid === SHA_A,
      tokenFound,
      answers: answered.length,
      navigations: 0,
      replyShaMismatch: foreignShaIn(
        answered.map((c) => c.text),
        SHA_A,
      ),
    };
    await press("Dismiss");
  }
  if (!(await afterStep("S0"))) throw new Error("stop");
  if (judgeRun(observations).scenarios.S0.status === "PASS") {
    const plan = [
      ["S1", {}],
      ["S2", { forge: SCENARIOS.S2.forge }],
      ["S3", { forge: SCENARIOS.S3.forge }],
      ["S4", { forge: SCENARIOS.S4.forge }],
      ["S5", {}],
      ["S6", {}],
    ];
    for (const [id, opts] of plan) {
      await negative(id, opts);
      if (!(await afterStep(id))) break;
    }
  }
} catch (e) {
  if (e.message !== "stop") stoppedBecause = stoppedBecause ?? `error: ${e.message}`;
} finally {
  await shutdown();
}

let rateAfter = null;
try {
  rateAfter = await rateLimit();
} catch {
  rateAfter = null;
}
const sha256 = (f) => {
  try {
    return crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(extDir, f)))
      .digest("hex");
  } catch {
    return null;
  }
};
let head = null;
try {
  head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  head = null;
}
const report = buildReport({
  observations,
  browser,
  rateLimitBefore: before,
  rateLimitAfter: rateAfter,
  callsUsed: rateAfter === null ? null : before - rateAfter,
  stoppedBecause,
  head,
  build: { "background.js": sha256("background.js"), "lazy.js": sha256("lazy.js") },
  startedAt: new Date().toISOString(),
});
fs.writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ overall: report.verdict.overall, stoppedBecause, callsUsed: report.callsUsed }));
exitCode = { PASS: 0, FAIL: 1, NOT_VERIFIED: 2 }[report.verdict.overall] ?? 3;
process.exit(exitCode);
