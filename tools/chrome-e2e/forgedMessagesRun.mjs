// Forged-message driver (CIB-32): a real Chrome for Testing, the BUILT extension loaded unpacked (read-only input), a throwaway profile under
// /private/tmp, and a loopback HTTPS server standing in for github.com / api.github.com / codeload.github.com and one foreign origin
// (evil.example) via host-resolver MAP (every other name fails to resolve). Four fixture pages: A and B (github.com blob pages, the content
// script's world is used for hostile-body sends), C (github.com page with a same-origin and a cross-origin sub-frame) and E (evil.example).
// Every planned case of forgedMessages.mjs runs once, in order: worker state before, the probe, a settle, worker state after; CDP `Network`
// is enabled on every target (netCaptureSession.mjs) and the server logs what reaches it. A control lookup closes the run.
// Output: OUT_DIR/forged-messages.json (schema in forgedMessages.mjs). Exit 0 only when the report is `complete` with zero violations.
// HEAVY (a real browser, ~1 min): register it on the lane (tools/campaign/lane.py); do not run it ad hoc.
//
// env: CHROME_BIN EXT_DIR (built extension dir, read-only) PORT TLS_PORT (free ports; never 9333/9339/9340/3333/9350, 9561-9576, 9581-9598)
//      JOB (default "run") OUT_DIR (default /private/tmp/cbx-cib32-forged/<JOB>) FETCHER_SRC (default apps/extension/src/fetcher.ts here)
// Usage: node tools/chrome-e2e/forgedMessagesRun.mjs
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import { assertPortsFree, killOnExit, pidIsSpawnedChrome, readPs, terminateOwn } from "./chromeGuard.mjs";
import { buildReport, CONTROL, PLAN, reportPasses } from "./forgedMessages.mjs";
import { buildBlobPage, fixtureApiAnswer } from "./ghLib.mjs";
import { evalIn, findIsolatedContext } from "./isolated.mjs";
import { declaredHosts, makePhaseClock, NetRecorder } from "./netCapture.mjs";
import { CaptureSession } from "./netCaptureSession.mjs";

const need = (k) => {
  const v = process.env[k];
  if (v === undefined || v === "") throw new Error(`missing env ${k}`);
  return v;
};
const RESERVED = new Set([9333, 9339, 9340, 3333, 9350]);
for (let p = 9561; p <= 9576; p++) RESERVED.add(p);
for (let p = 9581; p <= 9598; p++) RESERVED.add(p);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = path.dirname(fileURLToPath(import.meta.url));
const KY = { owner: "sindresorhus", repo: "ky", sha: "3541888878c4d303a8bc2ad61815f4e048f55a5d", repoId: 311385786 };
const EVIL = "evil.example";

function treeSha(dir) {
  const lines = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else
        lines.push(`${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}  ${path.relative(dir, p)}`);
    }
  };
  walk(dir);
  return { treeSha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex"), files: lines.length };
}

function makeCert() {
  const dir = fs.mkdtempSync("/private/tmp/cbx-forged-tls-");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      "/CN=github.com",
      "-keyout",
      path.join(dir, "tls.key"),
      "-out",
      path.join(dir, "tls.crt"),
    ],
    { stdio: "ignore" },
  );
  return dir;
}

const innerScript = (ext) =>
  `<!doctype html><meta charset="utf-8"><script>(async()=>{const r=globalThis.chrome&&globalThis.chrome.runtime;const t=typeof (r&&r.sendMessage);let res=null;if(t==="function"){try{res=await r.sendMessage(${JSON.stringify(ext)},{kind:"shard",href:location.href,observed:"0".repeat(40)});if(res===undefined)res={undefinedReply:true}}catch(e){res={threw:String(e&&e.message||e).slice(0,100)}}}parent.postMessage({__cbxFrame:true,origin:location.origin,sendMessageType:t,sendResult:res},"*")})()</script>`;

const framesPage = () =>
  `<!doctype html><meta charset="utf-8"><title>frames</title><script>window.__reports=[];addEventListener("message",e=>{if(e.data&&e.data.__cbxFrame)window.__reports.push(e.data)})</script>` +
  `<iframe id="same" src="https://github.com/forged/inner"></iframe><iframe id="cross" src="https://${EVIL}/inner"></iframe>`;

async function startServer({ tlsDir, port, pages, spec, serverLog, extensionId }) {
  const https = await import("node:https");
  const srv = https.createServer(
    { key: fs.readFileSync(path.join(tlsDir, "tls.key")), cert: fs.readFileSync(path.join(tlsDir, "tls.crt")) },
    (req, res) => {
      const host = String(req.headers.host ?? "")
        .replace(/:\d+$/, "")
        .toLowerCase();
      serverLog.push({ t: Date.now(), host, method: req.method, path: String(req.url).split("?")[0] });
      const url = `https://${host}${req.url}`;
      const page = pages.get(url);
      if (page !== undefined) {
        res.writeHead(200, Object.fromEntries(page.headers.map((h) => [h.name, h.value])));
        res.end(typeof page.html === "function" ? page.html(extensionId()) : page.html);
        return;
      }
      const a = fixtureApiAnswer(req.method, url, spec);
      res.writeHead(a?.status ?? 404, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
      });
      res.end(JSON.stringify(a?.body ?? { message: "not part of the fixture" }));
    },
  );
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  return srv;
}

const htmlPage = (url, html) => ({
  url,
  html,
  headers: [
    { name: "content-type", value: "text/html; charset=utf-8" },
    { name: "cache-control", value: "no-store" },
  ],
});

// The worker-state probe, evaluated in the service worker. Reads only (no database is created or upgraded).
const STATE_EXPR = `(async()=>{
  globalThis.__cbxForgedMarker ??= crypto.randomUUID();
  const hex=async(s)=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))].map(b=>b.toString(16).padStart(2,"0")).join("");
  const names=(await indexedDB.databases()).map(d=>d.name).filter(n=>typeof n==="string").sort();
  const idb=[];
  for(const name of names){
    const db=await new Promise((res,rej)=>{const r=indexedDB.open(name);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);r.onblocked=()=>rej(new Error("blocked"))});
    const stores=[];
    for(const sn of [...db.objectStoreNames].sort()){
      const st=db.transaction(sn,"readonly").objectStore(sn);
      const count=await new Promise((res,rej)=>{const q=st.count();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      const keys=await new Promise((res,rej)=>{const q=st.getAllKeys();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      stores.push({name:sn,count,keysSha256:await hex(JSON.stringify(keys))});
    }
    const version=db.version;db.close();idb.push({name,version,stores});
  }
  const ctxs=await chrome.runtime.getContexts({contextTypes:["OFFSCREEN_DOCUMENT"]});
  return{marker:globalThis.__cbxForgedMarker,idb,offscreenDocuments:ctxs.length,prototypePolluted:Object.prototype.hasOwnProperty("cbxForgedPolluted")||({}).cbxForgedPolluted!==undefined};
})()`;

async function main() {
  const CHROME_BIN = need("CHROME_BIN");
  const EXT_DIR = path.resolve(need("EXT_DIR"));
  const PORT = Number(need("PORT"));
  const TLS_PORT = Number(need("TLS_PORT"));
  const JOB = process.env.JOB ?? "run";
  const OUT_DIR = path.resolve(process.env.OUT_DIR ?? `/private/tmp/cbx-cib32-forged/${JOB}`);
  const FETCHER_SRC = path.resolve(process.env.FETCHER_SRC ?? path.join(here, "../../apps/extension/src/fetcher.ts"));
  for (const p of [PORT, TLS_PORT]) if (RESERVED.has(p)) throw new Error(`port ${p} is reserved for another session`);
  if (PORT === TLS_PORT) throw new Error("PORT and TLS_PORT must differ");
  await assertPortsFree({ PORT, TLS_PORT });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  const { allowed, problems: hostProblems } = declaredHosts({
    fetcherSource: fs.readFileSync(FETCHER_SRC, "utf8"),
    manifest,
  });
  const tree = treeSha(EXT_DIR);
  const build = { dir: EXT_DIR, name: manifest.name, extensionTreeSha256: tree.treeSha256, fileCount: tree.files };
  try {
    build.head = execFileSync("git", ["-C", EXT_DIR, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    build.head = null;
  }

  const pageA = buildBlobPage({ ...KY, path: "source/core/Ky.ts", source: "// forged fixture A\nexport {};\n" });
  const pageB = buildBlobPage({ ...KY, path: "source/core/Options.ts", source: "// forged fixture B\nexport {};\n" });
  const urlC = "https://github.com/forged/frames";
  const urlE = `https://${EVIL}/`;
  const pages = new Map([
    [pageA.url, pageA],
    [pageB.url, pageB],
    [urlC, htmlPage(urlC, framesPage())],
    [urlE, htmlPage(urlE, "<!doctype html><meta charset=utf-8><title>evil</title>")],
    ["https://github.com/forged/inner", htmlPage("", (ext) => innerScript(ext))],
    [`https://${EVIL}/inner`, htmlPage("", (ext) => innerScript(ext))],
  ]);
  let extensionId = null;
  const serverLog = [];
  const tlsDir = makeCert();
  const profile = fs.mkdtempSync("/private/tmp/cbx-forged-profile-");
  const startedAt = new Date().toISOString();
  const captureErrors = [...hostProblems];
  const recorder = new NetRecorder();
  const cases = [];
  let control = null;
  let env = {};
  let srv = null;
  let child = null;
  let cdp = null;
  let session = null;
  let onExit = null;
  let isOwn = () => false;
  try {
    srv = await startServer({
      tlsDir,
      port: TLS_PORT,
      pages,
      spec: { owner: KY.owner, repo: KY.repo, repoId: KY.repoId, shas: [KY.sha] },
      serverLog,
      extensionId: () => extensionId,
    });
    const args = [
      "--headless=new",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${PORT}`,
      "--remote-allow-origins=*",
      `--load-extension=${EXT_DIR}`,
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--no-proxy-server",
      `--host-resolver-rules=MAP github.com 127.0.0.1:${TLS_PORT}, MAP api.github.com 127.0.0.1:${TLS_PORT}, MAP codeload.github.com 127.0.0.1:${TLS_PORT}, MAP ${EVIL} 127.0.0.1:${TLS_PORT}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
      "--ignore-certificate-errors",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--window-size=1280,800",
      "about:blank",
    ];
    child = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "ignore"] });
    const spawnedAtMs = Date.now();
    isOwn = () => pidIsSpawnedChrome(child.pid, { profile, spawnedAtMs }, readPs);
    onExit = () => killOnExit(child, isOwn);
    process.once("exit", onExit);
    let exited = false;
    child.on("exit", () => {
      exited = true;
    });
    let ws = null;
    for (let i = 0; i < 100 && ws === null && !exited; i++) {
      try {
        ws = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
      } catch {
        await sleep(300);
      }
    }
    if (ws === null) throw new Error("chrome did not expose the debug port");
    cdp = await Cdp.connect(ws);
    const version = await cdp.send("Browser.getVersion");
    env = { chrome: version.product, userAgent: version.userAgent, debugPort: PORT, tlsPort: TLS_PORT };
    session = new CaptureSession({ cdp, recorder });
    await session.start();

    for (let i = 0; i < 80 && extensionId === null; i++) {
      const { targetInfos } = await cdp.send("Target.getTargets");
      const sw = targetInfos.find(
        (t) => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url),
      );
      if (sw) extensionId = new URL(sw.url).host;
      else await sleep(250);
    }
    if (extensionId === null) throw new Error("the extension's service worker target was not found");
    recorder.setExtensionId(extensionId);
    await session.sweep();

    const swInfo = (await cdp.send("Target.getTargets")).targetInfos.find(
      (t) => t.type === "service_worker" && t.url === `chrome-extension://${extensionId}/background.js`,
    );
    const swSession = swInfo === undefined ? undefined : session.sessionFor.get(swInfo.targetId);
    if (swSession === undefined) throw new Error("the service worker session is not attached");
    const evalSw = async (expression) => {
      const r = await cdp.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        swSession,
        30_000,
      );
      if (r.exceptionDetails)
        throw new Error(
          `service worker eval: ${String(r.exceptionDetails.text).slice(0, 120)} ${String(r.exceptionDetails.exception?.description ?? "").slice(0, 160)}`,
        );
      return r.result?.value;
    };
    const snapshot = async () => {
      const s = await evalSw(STATE_EXPR);
      const targets = (await cdp.send("Target.getTargets")).targetInfos;
      return { ...s, offscreenTargets: targets.filter((t) => String(t.url).includes("/offscreen.html")).length };
    };

    // ---- pages (opened and settled BEFORE any case: their own document requests are outside every window)
    const open = async (url) => {
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      let ps = null;
      for (let i = 0; i < 50 && ps === null; i++) {
        await session.settle();
        ps = session.sessionFor.get(targetId) ?? null;
        if (ps === null) await sleep(100);
      }
      if (ps === null) throw new Error(`page target for ${url} was not attached`);
      await cdp.send("Page.navigate", { url }, ps);
      await sleep(2500);
      return { targetId, ps, url };
    };
    const A = await open(pageA.url);
    const B = await open(pageB.url);
    const C = await open(urlC);
    const E = await open(urlE);
    const isoA = await findIsolatedContext({ cdp, pageSession: A.ps, sleep, extensionId });
    const isoB = await findIsolatedContext({ cdp, pageSession: B.ps, sleep, extensionId });
    if (isoA === null || isoB === null)
      throw new Error("the extension's isolated world was not found on a fixture page");
    // Extension contexts of page C by frame (the manifest has no all_frames: only the top frame may have one).
    const ctxC = [];
    const prev = cdp.onEvent;
    cdp.onEvent = (m) => {
      prev?.(m);
      if (m.method === "Runtime.executionContextCreated" && m.sessionId === C.ps) ctxC.push(m.params.context);
    };
    await cdp.send("Runtime.disable", {}, C.ps, 20_000);
    await cdp.send("Runtime.enable", {}, C.ps, 20_000);
    await sleep(800);
    cdp.onEvent = prev;
    const topFrame = (await cdp.send("Page.getFrameTree", {}, C.ps)).frameTree.frame.id;
    const isExt = (c) =>
      String(c.origin).startsWith(`chrome-extension://${extensionId}`) ||
      (c.auxData?.type === "isolated" && c.name === manifest.name);
    const subframeExtensionContexts = ctxC.filter((c) => isExt(c) && c.auxData?.frameId !== topFrame).length;
    await session.settle();

    const U = crypto.randomUUID();
    const preamble = (page) =>
      `const H=${JSON.stringify(page.url)},O=${JSON.stringify(page === A ? B.url : A.url)},S=${JSON.stringify(KY.sha)},U=${JSON.stringify(U)},X=${JSON.stringify(extensionId)};`;
    const evalMain = async (page, body) => {
      const r = await cdp.send(
        "Runtime.evaluate",
        { expression: `(()=>{${preamble(page)}return (${body})})()`, awaitPromise: true, returnByValue: true },
        page.ps,
        30_000,
      );
      if (r.exceptionDetails)
        return {
          kind: "probe-error",
          error: String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 200),
        };
      return r.result?.value ?? { kind: "probe-error", error: "no value" };
    };
    const sendIsolated = async (page, iso, expr) => {
      const code = `(async()=>{${preamble(page)}let m;try{m=(${expr})}catch(e){return{kind:"build-error",error:String(e&&e.message||e).slice(0,120)}}try{const r=await chrome.runtime.sendMessage(m);return r===undefined?{kind:"no-reply",error:null}:{kind:"reply",reply:r}}catch(e){return{kind:"no-reply",error:String(e&&e.message||e).slice(0,160)}}})()`;
      const v = await evalIn({ cdp, pageSession: page.ps }, iso.id, code);
      return typeof v === "object" && v !== null ? v : { kind: "build-error", error: String(v).slice(0, 160) };
    };
    const pageOf = { A, B, C, E };
    const isoOf = { A: isoA, B: isoB };

    const clock = makePhaseClock({ sleep });
    const runWindow = async (id, action) => {
      await session.settle();
      const before = await snapshot();
      const sLog = serverLog.length;
      const startedAtMs = clock.stamp();
      const outcome = await action();
      await sleep(600);
      await session.settle();
      const after = await snapshot();
      const endedAtMs = clock.stamp();
      const rec = {
        id,
        ran: true,
        startedAt: startedAtMs,
        endedAt: endedAtMs,
        outcome,
        before,
        after,
        requests: recorder.requests().filter((r) => r.t >= startedAtMs && r.t <= endedAtMs),
        serverRequests: serverLog.slice(sLog).filter((s) => s.t <= endedAtMs),
      };
      await sleep(10);
      return rec;
    };

    for (const def of PLAN) {
      const page = pageOf[def.page];
      const rec = await runWindow(def.id, async () => {
        if (def.world === "isolated") {
          const replies = [];
          for (const expr of def.multi ?? [def.expr]) replies.push(await sendIsolated(page, isoOf[def.page], expr));
          return { kind: "replies", replies };
        }
        if (def.world === "main") {
          const o = await evalMain(page, def.expr);
          if (def.expect.lazyZero) {
            await sleep(500);
            const n = await evalMain(
              page,
              `performance.getEntriesByType("resource").filter(e=>String(e.name).includes("lazy.js")).length`,
            );
            return { ...o, lazyResourceEntries: typeof n === "number" ? n : -1 };
          }
          return o;
        }
        // frames: the sub-frame documents report themselves to page C
        const want = def.frame === "same" ? "https://github.com" : `https://${EVIL}`;
        const all = await evalMain(C, "window.__reports");
        const reports = Array.isArray(all)
          ? all
              .filter((r) => r.origin === want)
              .map(({ origin, sendMessageType, sendResult }) => ({ origin, sendMessageType, sendResult }))
          : [];
        return { kind: "frames", reports, subframeExtensionContexts };
      });
      cases.push(rec);
    }

    // ---- control: a legitimate lookup is still served (and touches only declared hosts)
    const cRec = await runWindow(CONTROL.id, async () => ({
      kind: "replies",
      replies: [await sendIsolated(A, isoA, CONTROL.expr)],
    }));
    control = cRec;
    captureErrors.push(...session.errors);
  } catch (e) {
    captureErrors.push(`driver: ${String(e?.message ?? e).slice(0, 200)}`);
    if (session) captureErrors.push(...session.errors);
  } finally {
    try {
      await cdp?.send("Browser.close", {}, undefined, 5000);
    } catch {
      // already gone
    }
    cdp?.close();
    try {
      if (child) await terminateOwn(child, { isOwn, sleep });
    } catch (e) {
      captureErrors.push(`chrome shutdown: ${String(e?.message ?? e).slice(0, 160)}`);
    } finally {
      if (onExit) process.removeListener("exit", onExit);
    }
    srv?.close();
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(tlsDir, { recursive: true, force: true });
  }
  const report = buildReport({
    build,
    params: { job: JOB, fixture: `${KY.owner}/${KY.repo}@${KY.sha.slice(0, 8)}`, ports: { PORT, TLS_PORT } },
    env,
    setup: { extensionId, fixture: `${KY.owner}/${KY.repo}@${KY.sha}` },
    allowedHosts: allowed,
    cases,
    control: control ?? { id: CONTROL.id, ran: false },
    captureErrors,
    startedAt,
    finishedAt: new Date().toISOString(),
  });
  const file = path.join(OUT_DIR, "forged-messages.json");
  fs.writeFileSync(file, `${JSON.stringify(report, null, 1)}\n`);
  console.log(
    JSON.stringify({
      outcome: report.outcome,
      violations: report.violations.length,
      incompleteReasons: report.incompleteReasons.slice(0, 5),
      file,
    }),
  );
  process.exit(reportPasses(report) ? 0 : 1);
}

await main();
