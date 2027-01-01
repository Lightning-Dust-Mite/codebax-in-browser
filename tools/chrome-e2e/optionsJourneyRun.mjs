// Options-page journey (CIB-226) in a real installed Chrome, spawned once by run.mjs (so its rows are REAL only when run hosted).
// One throwaway profile, the BUILT extension loaded unpacked, headed under the parent's Xvfb, every host but 127.0.0.1 unresolvable.
//   launch 1  seed repositories A (7001) and B (7002) through the production analysis path (swHarness `analyze`, the only writer of the
//             extension's own store), open the extension's own options.html, then: clear-all -> Cancel, 'Clear Repository 7001'
//   restart   Browser.close (graceful), same profile, same absolute extension path (the extension id derives from it)
//   launch 2  open options.html again: B listed, A not
// Network: CDP `Network` on every target of both launches (netCaptureSession.mjs); the options page's own chrome-extension:// requests are
// local, anything else fails the run. Clicks are trusted Input.dispatchMouseEvent. Judges: optionsJourney.mjs.
// env: CHROME_BIN EXT_DIR (built extension, absolute) SW_BUNDLE (bundle.mjs output) OUT_DIR (report.json lands here) CHROME_NO_SANDBOX
// Exit 0 when the journey ran to its end (the verdicts are the rows of report.json); exit 1 on a driver error.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "./cdp.mjs";
import {
  childRunning,
  PROFILE_PREFIX,
  pidIsSpawnedChrome,
  readPs,
  removeOwnProfile,
  terminateOwn,
} from "./chromeGuard.mjs";
import { FILES, IDENTITY } from "./fixture.mjs";
import { NetRecorder } from "./netCapture.mjs";
import { CaptureSession } from "./netCaptureSession.mjs";
import {
  buildReport,
  expectedLatest,
  judgeBuildRevision,
  judgeClearOne,
  judgeConfirmAll,
  judgeInventory,
  judgeJobPanel,
  judgeOpened,
  judgeProofKeyPersists,
  judgeQuiet,
  judgeRestart,
  judgeStatsPanel,
  REPO_A,
  REPO_B,
} from "./optionsJourney.mjs";
import { cleanupTracked, installSignalHandlers, launchGuarded, readDebugWsUrl } from "./recoveryKillLib.mjs";

const need = (k) => {
  const v = process.env[k];
  if (v === undefined || v === "") throw new Error(`missing env ${k}`);
  return v;
};
const CHROME_BIN = need("CHROME_BIN");
const EXT_DIR = path.resolve(need("EXT_DIR"));
const SW_BUNDLE = path.resolve(need("SW_BUNDLE"));
const OUT_DIR = path.resolve(need("OUT_DIR"));
const NO_SANDBOX = process.env.CHROME_NO_SANDBOX === "1";
const DEADLINE_MS = 170_000; // run.mjs kills this child at 180 s
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT_DIR, { recursive: true });

const SEED_A = { ...IDENTITY, repoId: REPO_A };
const SEED_B = {
  ...IDENTITY,
  repo: "fixture-repo-b",
  repoId: REPO_B,
  sha: "fedcba9876543210fedcba9876543210fedcba98",
};

// One Manifest record per snapshot, as stored, read through a plain IndexedDB connection (read-only: no version, so never an upgrade).
const FINGERPRINT = `(async () => {
  const db = await new Promise((res, rej) => { const o = indexedDB.open("codebax-shards"); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
  const all = await new Promise((res, rej) => { const r = db.transaction("manifests").objectStore("manifests").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  db.close();
  const text = all.map((m) => JSON.stringify(m)).sort().join("\\n");
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return {
    count: all.length,
    sha256: [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join(""),
    records: all.map((m) => ({ repoId: m.repoId, sha: m.key?.sha, createdAt: m.createdAt, lastUsed: m.lastUsed, state: m.state })),
  };
})()`;

// CIB-228 platform probe. TEST-ONLY and self-contained: it checks what the BROWSER does with a non-extractable ECDSA P-256 key kept in
// IndexedDB (clone, persistence across a graceful restart, same key from the options page and the service worker), not the proofKey module
// (which is deliberately not in the built extension). It uses its own database, "cbx-proof-e2e", and deletes it at the end.
const PROOF_PROBE_PRELUDE = `
  const DB = "cbx-proof-e2e";
  const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const ALG = { name: "ECDSA", hash: "SHA-256" };
  const openDb = (create) => new Promise((res, rej) => {
    const o = indexedDB.open(DB, 1);
    o.onupgradeneeded = () => { if (create) o.result.createObjectStore("keys"); };
    o.onsuccess = () => res(o.result);
    o.onerror = () => rej(o.error);
  });
  const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  const dropDb = () => new Promise((res, rej) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = () => res(true); r.onerror = () => rej(r.error); r.onblocked = () => { /* another context still closing its connection: the delete proceeds when it does */ }; setTimeout(() => rej(new Error("delete timed out")), 10000); });
`;
const PROOF_MSG_1 = "cbx-proof-e2e before restart";
const PROOF_MSG_2 = "cbx-proof-e2e after restart";

/** Before the restart, in the options page: generate, store (one record, add) and sign. */
const PROOF_PROBE_STORE = `(async () => {
  ${PROOF_PROBE_PRELUDE}
  await dropDb();
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const db = await openDb(true);
  const tx = db.transaction("keys", "readwrite");
  tx.objectStore("keys").add({ privateKey: pair.privateKey, publicKey: pair.publicKey }, "install");
  await done(tx);
  db.close();
  const sig = await crypto.subtle.sign(ALG, pair.privateKey, new TextEncoder().encode(${JSON.stringify(PROOF_MSG_1)}));
  return {
    stored: true,
    privateExtractable: pair.privateKey.extractable,
    pub: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
    sig: b64u(new Uint8Array(sig)),
  };
})()`;

/** After the restart, in the page and in the service worker: read the pair, sign anew, verify the new and the old signature. */
const proofProbeRead = (pre, remove) => `(async () => {
  ${PROOF_PROBE_PRELUDE}
  const pre = ${JSON.stringify({ pub: pre.pub, sig: pre.sig })};
  const db = await openDb(false);
  const rec = await new Promise((res, rej) => { const r = db.transaction("keys").objectStore("keys").get("install"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  db.close();
  const out = { found: rec !== undefined && rec.privateKey !== undefined };
  if (out.found) {
    out.privateExtractable = rec.privateKey.extractable;
    out.pub = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", rec.publicKey)));
    const sig = await crypto.subtle.sign(ALG, rec.privateKey, new TextEncoder().encode(${JSON.stringify(PROOF_MSG_2)}));
    const imported = await crypto.subtle.importKey("raw", unb64u(pre.pub), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    out.newSigVerifies = await crypto.subtle.verify(ALG, imported, sig, new TextEncoder().encode(${JSON.stringify(PROOF_MSG_2)}));
    out.oldSigVerifies = await crypto.subtle.verify(ALG, imported, unb64u(pre.sig), new TextEncoder().encode(${JSON.stringify(PROOF_MSG_1)}));
  }
  ${remove ? "out.deleted = await dropDb();" : ""}
  return out;
})()`;

const SNAPSHOT = `(() => {
  const text = (n) => n.textContent ?? "";
  const a = document.activeElement;
  const statsPanel = [...document.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Cache diagnostics");
  const jobPanel = [...document.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Index job");
  return {
    title: document.title,
    h1: document.querySelector("h1")?.textContent ?? null,
    build: document.getElementById("build-revision")?.textContent ?? null,
    sections: [...document.querySelectorAll("section")].map((s) => ({
      heading: s.querySelector("h2")?.textContent ?? null,
      latest: [...s.querySelectorAll(":scope > p")].map(text).find((t) => t.startsWith("Latest indexed:")) ?? null,
      clearLabel: s.querySelector("button")?.getAttribute("aria-label") ?? null,
    })),
    stats: statsPanel === undefined ? null : [...statsPanel.querySelectorAll(":scope > p")].map(text),
    job: jobPanel === undefined ? null : [...jobPanel.querySelectorAll(":scope > p")].map(text),
    buttons: [...document.querySelectorAll("button")].map((b) => ({ text: text(b), label: b.getAttribute("aria-label"), disabled: b.disabled })),
    alerts: [...document.querySelectorAll('[role="alert"]')].map(text),
    active: a === null ? null : \`\${a.tagName.toLowerCase()}\${a.getAttribute("aria-label") ? \`[\${a.getAttribute("aria-label")}]\` : ""}\`,
  };
})()`;

const SETTLED = `(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Refresh"); return !!b && !b.disabled; })()`;
const byText = (t) => `[...document.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(t)})`;
const byLabel = (l) => `document.querySelector(${JSON.stringify(`button[aria-label="${l}"]`)})`;

// ---- state shared with the watchdog ------------------------------------------------------------------------------------------------
const rows = [];
const errors = [];
const informational = { focus: [] };
const spawnedChildren = new Set();
const tempProfiles = new Set();
const cleanupAll = () =>
  cleanupTracked({ children: spawnedChildren, profiles: tempProfiles, rm: (p) => removeOwnProfile(p) });
installSignalHandlers({ proc: process, cleanup: cleanupAll });
process.on("exit", cleanupAll);

function writeReport() {
  const report = buildReport({
    rows,
    errors,
    informational,
    notVerified: [
      "focus restoration after a click: the page rebuilds its DOM with replaceChildren, so focus drops to <body>; recorded as informational evidence only (DEFERRED: a product change, out of scope)",
    ],
  });
  fs.writeFileSync(path.join(OUT_DIR, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`OPTIONS-JOURNEY ${report.verdict} failed=${JSON.stringify(report.failed)} errors=${errors.length}`);
}
const watchdog = setTimeout(() => {
  errors.push(`driver deadline of ${DEADLINE_MS} ms exceeded`);
  writeReport();
  cleanupAll();
  process.exit(1);
}, DEADLINE_MS);

// ---- one browser launch ------------------------------------------------------------------------------------------------------------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
tempProfiles.add(profile);

async function launch(n) {
  for (const f of fs.readdirSync(profile))
    if (f === "DevToolsActivePort" || f.startsWith("Singleton")) fs.rmSync(path.join(profile, f), { force: true });
  let spawnedAtMs = 0;
  const { chrome, cdp, product } = await launchGuarded({
    spawnChrome: () => {
      spawnedAtMs = Date.now();
      return spawn(
        CHROME_BIN,
        [
          `--user-data-dir=${profile}`,
          "--remote-debugging-port=0",
          "--remote-allow-origins=*",
          `--load-extension=${EXT_DIR}`,
          "--disable-features=DisableLoadExtensionCommandLineSwitch",
          "--no-proxy-server",
          "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-sync",
          "--disable-default-apps",
          "--disable-component-extensions-with-background-pages",
          "--disable-gpu",
          "--disable-dev-shm-usage",
          "--window-size=1280,800",
          ...(NO_SANDBOX ? ["--no-sandbox"] : []),
          "about:blank",
        ],
        { stdio: "ignore" },
      );
    },
    readWsUrl: () =>
      readDebugWsUrl({ read: () => fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8"), sleep }),
    connect: (url) => Cdp.connect(url),
    children: spawnedChildren,
  });
  const recorder = new NetRecorder();
  const session = new CaptureSession({ cdp, recorder });
  await session.start();
  const isOwn = () => pidIsSpawnedChrome(chrome.pid, { profile, spawnedAtMs }, readPs);
  return { n, chrome, cdp, product, recorder, session, isOwn, dialogs: [], extensionId: null };
}

/** Graceful close, then wait for the process to leave on its own (only a stuck one is terminated, through the handle). */
async function closeBrowser(L) {
  try {
    await L.cdp.send("Browser.close", {}, undefined, 10_000);
  } catch {
    // the socket may close before the reply
  }
  L.cdp.close();
  for (let i = 0; i < 200 && childRunning(L.chrome); i++) await sleep(100);
  if (childRunning(L.chrome)) {
    informational.restart = { ...informational.restart, stuckTerminated: true };
    await terminateOwn(L.chrome, { isOwn: L.isOwn, sleep });
  }
}

async function swTarget(L, wanted) {
  for (let i = 0; i < 80; i++) {
    const { targetInfos } = await L.cdp.send("Target.getTargets");
    const sw = targetInfos.find(
      (t) => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url),
    );
    if (sw !== undefined && (wanted === null || new URL(sw.url).host === wanted)) return sw;
    await sleep(250);
  }
  return null;
}

/** Evaluates in the extension's service worker; null when it is not running (launch 2 may have none until something wakes it). */
async function evalSw(L, expression) {
  await L.session.sweep();
  await L.session.settle();
  const sw = await swTarget(L, L.extensionId);
  const sessionId = sw === null ? undefined : L.session.sessionFor.get(sw.targetId);
  if (sessionId === undefined) return null;
  const r = await L.cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
    90_000,
  );
  if (r.exceptionDetails) throw new Error(`service worker eval: ${String(r.exceptionDetails.text).slice(0, 120)}`);
  return r.result?.value ?? null;
}

async function injectHarness(L) {
  await evalSw(L, fs.readFileSync(SW_BUNDLE, "utf8"));
  const id = await evalSw(L, "globalThis.__cbx.extensionId");
  if (id !== L.extensionId) throw new Error("the harness bundle does not run in the extension's service worker");
  await evalSw(L, "globalThis.__cbx.watchOffscreen()");
}

async function seed(L) {
  await injectHarness(L);
  await evalSw(L, "globalThis.__cbx.hold()");
  for (let i = 0; i < 30; i++) {
    await L.session.sweep(); // attach the offscreen document so its network is part of the capture
    await L.session.settle();
    await sleep(200);
  }
  for (const identity of [SEED_A, SEED_B])
    await evalSw(L, `globalThis.__cbx.analyze(${JSON.stringify({ files: FILES, identity })})`);
  await evalSw(L, "globalThis.__cbx.release()");
  let contexts = await evalSw(L, "globalThis.__cbx.contexts()");
  for (let i = 0; i < 50 && contexts !== 0; i++) {
    await sleep(200);
    contexts = await evalSw(L, "globalThis.__cbx.contexts()");
  }
  const fp = await evalSw(L, FINGERPRINT);
  if (fp?.count !== 2) throw new Error(`seeding left ${fp?.count} stored snapshots, expected 2`);
  return fp.records;
}

// ---- the options page --------------------------------------------------------------------------------------------------------------
async function openPage(L) {
  const { targetId } = await L.cdp.send("Target.createTarget", { url: "about:blank" });
  let pageSession = null;
  for (let i = 0; i < 50 && pageSession === null; i++) {
    await L.session.settle();
    pageSession = L.session.sessionFor.get(targetId) ?? null;
    if (pageSession === null) await sleep(100);
  }
  if (pageSession === null) throw new Error("the options page target was not attached");
  const prev = L.cdp.onEvent;
  L.cdp.onEvent = (m) => {
    if (m.method === "Page.javascriptDialogOpening" && m.sessionId === pageSession) {
      L.dialogs.push({ type: m.params?.type ?? null });
      L.cdp.send("Page.handleJavaScriptDialog", { accept: false }, pageSession).catch(() => {});
    }
    prev(m);
  };
  await L.cdp.send("Page.enable", {}, pageSession);
  await L.cdp.send("Page.bringToFront", {}, pageSession);
  L.pageSession = pageSession;
  await L.cdp.send("Page.navigate", { url: `chrome-extension://${L.extensionId}/options.html` }, pageSession);
}

const pg = async (L, expression) => {
  const r = await L.cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    L.pageSession,
    30_000,
  );
  if (r.exceptionDetails) throw new Error(`page eval: ${String(r.exceptionDetails.text).slice(0, 120)}`);
  return r.result?.value;
};

/** Polls the page until `predicate` (an expression) is true; false on timeout (the judge then sees whatever the page shows). */
async function waitPage(L, predicate, ms = 20_000) {
  for (let t = 0; t < ms; t += 250) {
    try {
      if ((await pg(L, predicate)) === true) return true;
    } catch {
      // the document may be navigating
    }
    await sleep(250);
  }
  return false;
}

async function click(L, finder) {
  const at = await pg(
    L,
    `(() => { const b = ${finder}; if (!b || b.disabled) return null; b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  if (at === null) throw new Error(`no enabled button for ${finder.slice(0, 80)}`);
  const mouse = (type, extra = {}) =>
    L.cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", ...extra }, L.pageSession);
  await mouse("mouseMoved", { button: "none" });
  await mouse("mousePressed", { clickCount: 1 });
  await mouse("mouseReleased", { clickCount: 1 });
}

async function snapshot(L, step) {
  const snap = await pg(L, SNAPSHOT);
  informational.focus.push({ launch: L.n, step, activeElement: snap.active });
  return snap;
}

/** Opens options.html and waits for it to settle plus 3 s more; returns the page and the around-the-open evidence. */
async function openAndSettle(L, withHarness) {
  const before = withHarness
    ? { creates: await evalSw(L, "globalThis.__cbx.offscreenCreates()"), fp: await evalSw(L, FINGERPRINT) }
    : { creates: null, fp: null };
  await openPage(L);
  if (!(await waitPage(L, SETTLED))) throw new Error("the options page never settled (Refresh stayed disabled)");
  await sleep(3000);
  await L.session.settle();
  const snap = await snapshot(L, "opened");
  const open = { launch: L.n, createsBefore: before.creates, fpBefore: before.fp };
  if (withHarness) {
    open.createsAfter = await evalSw(L, "globalThis.__cbx.offscreenCreates()");
    open.contexts = await evalSw(L, "globalThis.__cbx.contexts()");
    open.fpAfter = await evalSw(L, FINGERPRINT);
  }
  return { snap, open };
}

const collect = (L) => L.recorder.requests().map((r) => ({ ...r, launch: L.n }));

// ---- journey -----------------------------------------------------------------------------------------------------------------------
async function main() {
  const requests = [];
  const opens = [];
  const snaps = [];
  let L = null;
  try {
    L = await launch(1);
    informational.chrome = L.product;
    const sw = await swTarget(L, null);
    if (sw === null) throw new Error("the extension's service worker target was not found");
    L.extensionId = new URL(sw.url).host;
    L.recorder.setExtensionId(L.extensionId);
    informational.extensionId = L.extensionId;
    await L.session.sweep();

    const records = await seed(L);
    const expA = expectedLatest(records, REPO_A, SEED_A.sha);
    const expB = expectedLatest(records, REPO_B, SEED_B.sha);
    if (expA === null || expB === null) throw new Error("the seeded manifest records are missing");
    informational.seeded = records;

    const first = await openAndSettle(L, true);
    snaps.push(first.snap);
    opens.push(first.open);
    rows.push(...judgeInventory(first.snap, [expA, expB]), judgeJobPanel(first.snap), judgeStatsPanel(first.snap));

    // clear-all: ask, then Cancel (never Confirm)
    await click(L, byText("Clear all"));
    await waitPage(L, `${byText("Confirm clear all")} !== undefined`);
    const confirm = await snapshot(L, "clear-all-asked");
    await click(L, byText("Cancel"));
    await waitPage(L, `${byText("Clear all")} !== undefined && ${byText("Confirm clear all")} === undefined`);
    await sleep(500); // a late dialog would land here
    const afterCancel = await snapshot(L, "cancelled");
    rows.push(judgeConfirmAll({ confirm, afterCancel, dialogs: L.dialogs, entryCount: 2 }));

    // clear one repository
    await click(L, byLabel(`Clear Repository ${REPO_A}`));
    await waitPage(
      L,
      `${SETTLED} && ![...document.querySelectorAll("h2")].some((h) => h.textContent === "Repository ${REPO_A}")`,
    );
    const afterClear = await snapshot(L, "cleared-one");
    rows.push(judgeClearOne({ after: afterClear, expectedB: expB }));

    // CIB-228: store a non-extractable key before the restart (null evidence is judged FAIL, never skipped)
    let proofPre = null;
    try {
      proofPre = await pg(L, PROOF_PROBE_STORE);
    } catch (e) {
      errors.push(`proof probe store: ${String(e?.message ?? e).slice(0, 200)}`);
    }

    requests.push(...collect(L));
    await closeBrowser(L);
    L = null;

    // graceful restart on the same profile and the same absolute extension path
    L = await launch(2);
    L.extensionId = informational.extensionId;
    L.recorder.setExtensionId(L.extensionId);
    const woken = await swTarget(L, null);
    informational.restart = {
      ...informational.restart,
      serviceWorkerRunning: woken !== null,
      sameExtensionId: woken === null ? null : new URL(woken.url).host === informational.extensionId,
    };
    await L.session.sweep();
    if (woken !== null) await injectHarness(L);
    const second = await openAndSettle(L, woken !== null);
    snaps.push(second.snap);
    opens.push(second.open);
    rows.push(judgeRestart({ after: second.snap, expectedB: expB }));

    // CIB-228: the same key, read after the restart from the options page and from the service worker (woken by the page's own requests)
    let proofPage = null;
    let proofSw = null;
    if (proofPre !== null) {
      try {
        proofPage = await pg(L, proofProbeRead(proofPre, false));
        proofSw = await evalSw(L, proofProbeRead(proofPre, true));
      } catch (e) {
        errors.push(`proof probe read: ${String(e?.message ?? e).slice(0, 200)}`);
      }
    }
    rows.push(judgeProofKeyPersists({ pre: proofPre, page: proofPage, sw: proofSw }));
    requests.push(...collect(L));

    rows.push(judgeOpened(snaps));
    rows.push(judgeBuildRevision(snaps));
    rows.push(...judgeQuiet({ requests, launches: 2, opens }));
    informational.requests = { total: requests.length, nonLocal: requests.filter((r) => !r.local).length };
    informational.enabledContexts = L.session.enabledContexts();
    errors.push(...L.session.errors);
  } catch (e) {
    errors.push(`driver: ${String(e?.stack ?? e).slice(0, 400)}`);
  } finally {
    try {
      if (L !== null) await closeBrowser(L);
    } catch (e) {
      errors.push(`close: ${String(e?.message ?? e).slice(0, 200)}`);
    }
    removeOwnProfile(profile);
    tempProfiles.delete(profile);
  }
  clearTimeout(watchdog);
  writeReport();
  process.exit(errors.length === 0 ? 0 : 1);
}

await main();
