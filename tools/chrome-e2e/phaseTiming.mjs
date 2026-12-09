// Per-phase timing of the click path and the click-before-boot race, measured from OUTSIDE the product (CIB-143, cold lookup memo sections 2.4, 5).
// ZERO shipped code: the built extension is loaded unmodified. Everything below is harness-side:
//   - the page-side marks (trusted pointerover / pointerdown / click, the moment the chunk registers its click listener, the shard
//     message send and its reply) come from a harness-installed wrapper and listeners inside the extension's isolated world, reported
//     through a CDP binding. The wrapper PERTURBS the message path by one function call and one promise hop; it is declared in the report.
//   - API start/end per call comes from the fixture HTTPS server (arrival and response end, with an injected per-answer delay).
//   - worker start comes from ServiceWorker.workerVersionUpdated arrival times at the harness (CDP latency included, no debugger on the worker).
//   - the click endpoint is the product's first visible reaction (a host element mounted under <body>: with a PARTIAL index a cross-file hit is only
//     offered with an Open action, so no navigation happens on the first click) plus two animation frames. No navigation or same-file scroll is timed.
//   - the store open / list / get, base64, and the message hop are NOT observable from here: they are the `lastApiEndToReplyMs` residual.
//
//   mode phases   per API delay: batches of one cold sample (service worker stopped) then warm samples, each on a NEW tab and a NEW file (so the
//                 per-tab route memo cannot answer); intent = hover, press only after the reply (shard held), so P and C are measured apart.
//   mode race     click-before-boot: hover then press with a given dwell, fresh document each; plus a settled positive control.
//   mode explore  ingest, list the definition candidates, exit.
//
// Not the founder protocol: loopback, one machine, no CPU throttle, a fixture page. Numbers are informational. The call budget (3 SHA routes per
// tab / 6 per minute / 13 per hour per worker lifetime at 4 calls each) is respected by pacing and by one worker restart per batch; it is never raised.
//
// env: CHROME_BIN EXT_DIR SW_BUNDLE OUT_DIR PORT (free port, never 9333/9339/9340) KY_TARBALL KY_DIR (the extracted tarball) TLS_DIR TLS_PORT
//      DELAYS (ms list, default 0,40,100) BATCHES (default 2) WARM (default 9) PACE_MS (default 11000) RACE_DWELLS RACE_N
// Usage: node tools/chrome-e2e/phaseTiming.mjs phases|race|explore

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cdp } from "./cdp.mjs";
import { buildBlobPage, definitionModifier, fixtureApiAnswer, tokenPointExpression } from "./ghLib.mjs";
import { decodeShard } from "./lib.mjs";
import { apiKind, derivePhases, medianOf } from "./phaseTimeline.mjs";
import { summary } from "./timingStats.mjs";

const need = (k) => {
  const v = process.env[k];
  if (v === undefined || v === "") throw new Error(`missing env ${k}`);
  return v;
};
const CHROME_BIN = need("CHROME_BIN");
const EXT_DIR = path.resolve(need("EXT_DIR"));
const SW_BUNDLE = path.resolve(need("SW_BUNDLE"));
const OUT_DIR = path.resolve(need("OUT_DIR"));
const PORT = Number(need("PORT"));
const KY_TARBALL = need("KY_TARBALL");
const KY_DIR = path.resolve(need("KY_DIR"));
const TLS_DIR = need("TLS_DIR");
const TLS_PORT = Number(need("TLS_PORT"));
if ([9333, 9339, 9340].includes(PORT) || [9333, 9339, 9340].includes(TLS_PORT)) throw new Error("port reserved");
fs.mkdirSync(OUT_DIR, { recursive: true });

const KY = {
  owner: "sindresorhus",
  repo: "ky",
  sha: "3541888878c4d303a8bc2ad61815f4e048f55a5d",
  repoId: 311385786,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DELAYS = (process.env.DELAYS ?? "0,40,100").split(",").map(Number);
const BATCHES = Number(process.env.BATCHES ?? 2);
const WARM = Number(process.env.WARM ?? 9);
const PACE_MS = Number(process.env.PACE_MS ?? 11_000);
const RACE_DWELLS = (process.env.RACE_DWELLS ?? "0,5,20,50,100").split(",").map(Number);
const RACE_N = Number(process.env.RACE_N ?? 6);

const report = { schema: 1, startedAt: new Date().toISOString(), modes: {} };
const save = () => fs.writeFileSync(path.join(OUT_DIR, "raw.json"), `${JSON.stringify(report, null, 1)}\n`);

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

// ---- chrome ------------------------------------------------------------------------------------------------------------------------
async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-phase-profile-"));
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${PORT}`,
    "--remote-allow-origins=*",
    `--load-extension=${EXT_DIR}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    "--no-proxy-server",
    `--host-resolver-rules=MAP api.github.com 127.0.0.1:${TLS_PORT}, MAP github.com 127.0.0.1:${TLS_PORT}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`,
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
  const child = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "ignore"] });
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
  const cdp = await Cdp.connect(ws);
  const version = await cdp.send("Browser.getVersion");
  return {
    cdp,
    version,
    async quit() {
      try {
        await cdp.send("Browser.close");
      } catch {
        // already gone
      }
      cdp.close();
      await sleep(500);
      if (!exited) child.kill("SIGTERM");
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
}

async function evalIn(cdp, sessionId, expression, { contextId, awaitPromise = true } = {}) {
  const r = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise, returnByValue: true, ...(contextId === undefined ? {} : { contextId }) },
    sessionId,
    120_000,
  );
  if (r.exceptionDetails)
    throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result?.value;
}

// ---- fixture "github.com" ----------------------------------------------------------------------------------------------------------
function makeServer() {
  const state = { delayMs: 0, log: [] };
  const apiSpec = { owner: KY.owner, repo: KY.repo, repoId: KY.repoId, shas: [KY.sha] };
  const make = async () => {
    const https = await import("node:https");
    const s = https.createServer(
      { key: fs.readFileSync(path.join(TLS_DIR, "tls.key")), cert: fs.readFileSync(path.join(TLS_DIR, "tls.crt")) },
      (req, res) => {
        const arrive = Date.now();
        if (process.env.DEBUG_SERVER === "1") console.error("req", req.headers.host, req.url);
        const host = req.headers.host?.replace(/:\d+$/, "");
        const url = `https://${host}${req.url}`;
        const done = (kind, status, headers, body, delay) => {
          const send = () => {
            res.writeHead(status, headers);
            res.end(body);
          };
          res.on("finish", () => state.log.push({ kind, url, arrive, end: Date.now() }));
          if (delay > 0) setTimeout(send, delay);
          else send();
        };
        if (host === "github.com") {
          const m = /^\/sindresorhus\/ky\/blob\/[0-9a-f]{40}\/(.+)$/.exec(new URL(url).pathname);
          const rel = m === null ? null : decodeURIComponent(m[1] ?? "");
          const file = rel === null ? null : path.join(KY_DIR, rel);
          if (rel !== null && file !== null && !rel.split("/").includes("..") && fs.existsSync(file)) {
            const page = buildBlobPage({ ...KY, path: rel, source: fs.readFileSync(file, "utf8") });
            done("page", 200, Object.fromEntries(page.headers.map((h) => [h.name, h.value])), page.html, 0);
            return;
          }
          done("other", 404, { "content-type": "text/plain" }, "not part of the fixture", 0);
          return;
        }
        const a = fixtureApiAnswer(req.method, url, apiSpec);
        done(
          a === null ? "other" : apiKind(new URL(url).pathname),
          a?.status ?? 404,
          {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*",
          },
          JSON.stringify(a?.body ?? { message: "not part of the fixture" }),
          state.delayMs,
        );
      },
    );
    s.keepAliveTimeout = 60_000;
    await new Promise((r) => s.listen(TLS_PORT, "127.0.0.1", r));
    return s;
  };
  return { state, make };
}

// ---- setup: ingest the pinned ky tarball into the extension's store through the production path ------------------------------------
async function setup() {
  const b = await launch();
  try {
    return await setupOn(b);
  } catch (e) {
    await b.quit();
    throw e;
  }
}

async function setupOn(b) {
  const { cdp } = b;
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  // Chrome for Testing 158 ships a built-in component extension with its own `background.js`: pick the worker by manifest name, not by file name.
  let sw = null;
  const seen = [];
  for (let i = 0; i < 40 && sw === null; i++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    for (const t of targetInfos.filter(
      (x) => x.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(x.url),
    )) {
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
      await cdp.send("Runtime.enable", {}, sessionId).catch(() => {});
      let name;
      for (let k = 0; k < 12 && name === undefined; k++) {
        name = await evalIn(cdp, sessionId, "chrome.runtime.getManifest().name").catch(() => undefined);
        if (name === undefined) await sleep(150);
      }
      seen.push(name);
      if (name === manifest.name) {
        sw = { sessionId, target: t };
        break;
      }
      await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
    if (sw === null) await sleep(250);
  }
  if (sw === null) throw new Error(`extension service worker not found (saw ${JSON.stringify(seen)})`);
  await evalIn(cdp, sw.sessionId, fs.readFileSync(SW_BUNDLE, "utf8"));
  const extensionId = new URL(sw.target.url).host;
  await evalIn(cdp, sw.sessionId, "globalThis.__cbx.hold()");
  const gz = fs.readFileSync(KY_TARBALL);
  const ing = await evalIn(
    cdp,
    sw.sessionId,
    `globalThis.__cbx.ingestTarball(${JSON.stringify({ gzB64: gz.toString("base64"), identity: { ...KY } })})`,
  );
  const stored = await evalIn(
    cdp,
    sw.sessionId,
    `globalThis.__cbx.analyzeIngested(${JSON.stringify({ identity: { ...KY }, complete: true })})`,
  );
  await evalIn(cdp, sw.sessionId, "globalThis.__cbx.release()").catch(() => {});
  await cdp.send("Target.detachFromTarget", { sessionId: sw.sessionId }).catch(() => {});
  // Candidates: a definition occurrence whose target is ANOTHER file (a cross-file jump = one hard load), with its page coordinates.
  const candidates = [];
  for (const [file, b64] of Object.entries(stored.shards)) {
    const shard = decodeShard(new Uint8Array(Buffer.from(b64, "base64")));
    const src = path.join(KY_DIR, file);
    if (!fs.existsSync(src)) continue;
    const lines = fs.readFileSync(src, "utf8").split("\n");
    for (const o of shard.occurrences) {
      if (o.kind !== "definition" || o.target === null || o.target.path === file) continue;
      const text = lines[o.line - 1]?.slice(o.start, o.end) ?? "";
      if (!/^[A-Za-z_$][\w$]*$/.test(text)) continue;
      candidates.push({ file, line: o.line, start: o.start, len: o.end - o.start, text, targetPath: o.target.path });
      break; // one per file: every sample is a different route
    }
  }
  return {
    b,
    extensionId,
    ing,
    stored: { reply: stored.reply, entry: stored.entry, shardPaths: Object.keys(stored.shards).length },
    candidates,
  };
}

// ---- one sample ---------------------------------------------------------------------------------------------------------------------
const PAGE_INSTRUMENT = `(() => {
  const T = performance.timeOrigin;
  const mark = (k, extra) => { try { cbxMark(JSON.stringify({ k, t: T + performance.now(), ...extra })); } catch {} };
  globalThis.__cbxWrapped = false;
  try {
    const rt = chrome.runtime;
    const orig = rt.sendMessage.bind(rt);
    rt.sendMessage = (msg, ...rest) => {
      mark("send", { kind: msg && msg.kind });
      const p = orig(msg, ...rest);
      Promise.resolve(p).then(
        (v) => mark("reply", { ok: !!(v && v.ok), status: v && v.status, reason: v && v.reason, bytes: v && typeof v.data === "string" ? v.data.length : 0 }),
        () => mark("reply-error"),
      );
      return p;
    };
    globalThis.__cbxWrapped = rt.sendMessage !== orig;
  } catch (e) { mark("wrap-error", { error: String(e) }); }
  for (const type of ["pointerover", "pointerdown", "pointerup", "click"])
    document.addEventListener(type, (e) => mark(type, { trusted: e.isTrusted, eventT: T + e.timeStamp }), true);
  // Bubble phase on window runs after every capture handler of the product: defaultPrevented there is the product's own no-default decision.
  window.addEventListener("click", (e) => mark("click-bubble", { trusted: e.isTrusted, prevented: e.defaultPrevented }));
  // The product's first visible reaction to a click is a host element under <body> (notice, Back chip, panel). Two animation frames later is the
  // earliest the user can have SEEN it (a floor of about 33 ms at 60 Hz, not a paint timestamp).
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) {
      mark("ui-mounted", { tag: n.tagName });
      requestAnimationFrame(() => requestAnimationFrame(() => mark("ui-two-frames")));
      return;
    }
  }).observe(document.body, { childList: true });
  const add = document.addEventListener.bind(document);
  document.addEventListener = (type, listener, opts) => {
    if (type === "click") mark("click-listener-registered");
    return add(type, listener, opts);
  };
  return globalThis.__cbxWrapped;
})()`;

async function runSample(env, { file, cand, mode, dwellMs = 0, expectCold = false }) {
  const { cdp, server, extensionId } = env;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId: ps } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const marks = [];
  const contexts = [];
  const handler = (m) => {
    if (m.sessionId !== ps) return;
    if (m.method === "Runtime.executionContextCreated") contexts.push(m.params.context);
    if (m.method === "Runtime.bindingCalled" && m.params.name === "cbxMark") {
      try {
        marks.push({ ...JSON.parse(m.params.payload), arrivedAt: Date.now() });
      } catch {
        // malformed mark: ignored
      }
    }
  };
  env.handlers.add(handler);
  const out = { file, mode, dwellMs, expectCold };
  try {
    await cdp.send("Runtime.enable", {}, ps);
    await cdp.send("Page.enable", {}, ps);
    // The headful window can sit under the REAL pointer; a real hover over the code lines would start the intent by itself while the page
    // loads. Real input is ignored until the bootstrap is armed and the marks are installed; ignoring also drops CDP input, so it is switched
    // off again before the harness's own Input.dispatchMouseEvent calls.
    await cdp.send("Input.setIgnoreInputEvents", { ignore: true }, ps).catch(() => {});
    // Diagnostic only (main world, harness-installed): every trusted pointerover/pointermove/keydown the document sees, from document start.
    await cdp.send(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `window.__ev = []; for (const t of ["pointerover","pointermove","keydown","mouseover"]) document.addEventListener(t, (e) => window.__ev.push({ t, trusted: e.isTrusted, x: e.clientX, y: e.clientY, id: e.target && e.target.id, at: performance.timeOrigin + performance.now() }), true);`,
      },
      ps,
    );
    const url = `https://github.com/${KY.owner}/${KY.repo}/blob/${KY.sha}/${file}`;
    server.state.log.length = 0;
    await cdp.send("Page.navigate", { url }, ps);
    let iso = null;
    for (let i = 0; i < 150 && iso === null; i++) {
      await sleep(100);
      iso =
        contexts
          .filter(
            (c) =>
              c.auxData?.type === "isolated" && String(c.origin ?? "").startsWith(`chrome-extension://${extensionId}`),
          )
          .at(-1) ?? null;
    }
    if (iso === null) return { ...out, status: "NOT_RUN", reason: "isolated world not found" };
    // The bootstrap's listeners must be armed before the pointer moves (otherwise the hover is not an intent at all).
    let armed = false;
    let seenListeners = null;
    for (let i = 0; i < 100 && !armed; i++) {
      try {
        const doc = await cdp.send("Runtime.evaluate", { expression: "document", contextId: iso.id }, ps, 20_000);
        const { listeners } = await cdp.send(
          "DOMDebugger.getEventListeners",
          { objectId: doc.result.objectId },
          ps,
          20_000,
        );
        seenListeners = listeners.map((l) => `${l.type}${l.useCapture ? "(capture)" : ""}`);
        armed = listeners.some((l) => l.type === "pointerover" && l.useCapture);
      } catch (e) {
        seenListeners = `error: ${String(e).slice(0, 120)}`;
      }
      if (!armed) await sleep(100);
    }
    if (!armed)
      return {
        ...out,
        status: "NOT_RUN",
        reason: "bootstrap listeners not armed",
        diag: {
          early: await evalIn(cdp, ps, "window.__ev").catch(() => null),
          seenListeners,
          contexts: contexts.map((c) => ({ id: c.id, type: c.auxData?.type, origin: c.origin })),
          marks: marks.length,
        },
      };
    await cdp.send("Runtime.addBinding", { name: "cbxMark", executionContextId: iso.id }, ps);
    const wrapped = await evalIn(cdp, ps, PAGE_INSTRUMENT, { contextId: iso.id });
    await cdp.send("Input.setIgnoreInputEvents", { ignore: false }, ps).catch(() => {});
    const platform = await evalIn(cdp, ps, "navigator.platform");
    const mod = definitionModifier(platform);
    const point = await evalIn(cdp, ps, tokenPointExpression(cand.line, cand.start, cand.len));
    if (point === null) return { ...out, status: "NOT_RUN", reason: "token point not measurable" };
    // Worker status as of the moment before the pointer moves (watcher events; the last one wins).
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 }, ps, 20_000);
    const workerBefore = env.workerStatus();
    const apiBeforeMove = server.state.log.length;
    const workerEventsFrom = Date.now();
    const move = (type, extra = {}) =>
      cdp.send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, modifiers: mod, ...extra }, ps, 20_000);
    const tMove = Date.now();
    await move("mouseMoved");
    const press = async () => {
      await move("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
      await move("mouseReleased", { button: "left", buttons: 0, clickCount: 1 });
    };
    const cleanReply = () => marks.find((m) => m.k === "reply" || m.k === "reply-error");
    let tPress;
    if (mode === "phases") {
      for (let i = 0; i < 200 && cleanReply() === undefined; i++) await sleep(50);
      await sleep(300);
      tPress = Date.now();
      await press();
    } else {
      if (dwellMs === -1) {
        // settled positive control: press only after the chunk booted AND the reply arrived
        for (let i = 0; i < 200 && cleanReply() === undefined; i++) await sleep(50);
        await sleep(300);
      } else if (dwellMs > 0) await sleep(dwellMs);
      tPress = Date.now();
      await press();
    }
    // Outcome: the product handled the click (it prevented the default) or showed a UI, within the bound; otherwise nothing happened.
    const handled = () =>
      marks.some((m) => m.k === "click-bubble" && m.prevented === true) || marks.some((m) => m.k === "ui-two-frames");
    const bound = mode === "phases" ? 4000 : 2500;
    for (let i = 0; i < bound / 50 && !handled(); i++) await sleep(50);
    await sleep(300);
    const log = server.state.log.slice();
    const api = log.filter((l) => !["page", "other"].includes(l.kind));
    const workerEvents = env.workerEvents.filter((w) => w.t >= workerEventsFrom - 1);
    const phases = derivePhases({ marks, api, worker: workerEvents });
    const reply = cleanReply();
    const pressMark = marks.find((m) => m.k === "pointerdown" && m.trusted === true);
    const bootMark = marks.find((m) => m.k === "click-listener-registered");
    return {
      ...out,
      status: "RAN",
      wrapperInstalled: wrapped === true,
      workerBefore,
      workerEventsSeen: workerEvents.map((w) => w.status),
      apiCallsMade: api.length,
      replyStatus:
        reply === undefined
          ? null
          : { k: reply.k, ok: reply.ok, status: reply.status, reason: reply.reason, bytes: reply.bytes },
      chunkBootedBeforePress: bootMark !== undefined && pressMark !== undefined ? bootMark.t < pressMark.t : null,
      clickListenerRegisteredAfterPressMs:
        bootMark !== undefined && pressMark !== undefined ? Math.round((bootMark.t - pressMark.t) * 100) / 100 : null,
      handled: handled(),
      productPrevented: marks.some((m) => m.k === "click-bubble" && m.prevented === true),
      uiMounted: marks.some((m) => m.k === "ui-mounted"),
      phases,
      harness: { moveToPressMs: tPress - tMove, apiBeforeMove },
      marks: marks.map(({ arrivedAt, ...m }) => m),
    };
  } finally {
    env.handlers.delete(handler);
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

// ---- driver --------------------------------------------------------------------------------------------------------------------------
async function main() {
  const mode = process.argv[2] ?? "phases";
  if (!["phases", "race", "explore"].includes(mode)) throw new Error("mode: phases | race | explore");
  report.build = treeSha(EXT_DIR);
  report.tarballSha256 = crypto.createHash("sha256").update(fs.readFileSync(KY_TARBALL)).digest("hex");
  const server = makeServer();
  const httpsServer = await server.make();
  const s = await setup();
  const { b } = s;
  const { cdp } = b;
  try {
    report.env = {
      chrome: b.version.product,
      userAgent: b.version.userAgent,
      os: `${os.type()} ${os.release()} ${os.arch()}`,
      machine: {
        cpus: os.cpus().length,
        model: os.cpus()[0]?.model ?? null,
        memGiB: Math.round(os.totalmem() / 2 ** 30),
      },
      extensionId: s.extensionId,
      debugPort: PORT,
      keepAliveTimeoutMs: 60_000,
    };
    report.setup = {
      ingest: { status: s.ing.status, files: s.ing.files, bytes: s.ing.bytes },
      stored: s.stored,
      candidateFiles: s.candidates.length,
    };
    if (mode === "explore") {
      report.candidates = s.candidates.slice(0, 20);
      save();
      return;
    }
    if (s.candidates.length < 10) throw new Error(`only ${s.candidates.length} cross-file candidates`);
    // Watcher tab: ServiceWorker.workerVersionUpdated arrivals (the worker itself carries no debugger).
    const { targetId: wt } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: ws } = await cdp.send("Target.attachToTarget", { targetId: wt, flatten: true });
    const versions = new Map();
    const workerEvents = [];
    const handlers = new Set();
    cdp.onEvent = (m) => {
      if (m.method === "ServiceWorker.workerVersionUpdated" && m.sessionId === ws)
        for (const v of m.params.versions)
          if (String(v.scriptURL).startsWith(`chrome-extension://${s.extensionId}/`)) {
            const prev = versions.get(v.versionId);
            versions.set(v.versionId, v);
            if (prev === undefined || prev.runningStatus !== v.runningStatus)
              workerEvents.push({ t: Date.now(), status: v.runningStatus });
          }
      for (const h of handlers) h(m);
    };
    await cdp.send("ServiceWorker.enable", {}, ws);
    await sleep(500);
    const workerStatus = () => [...versions.values()].at(-1)?.runningStatus ?? "unknown";
    const stopWorker = async () => {
      const v = [...versions.values()].at(-1);
      if (v === undefined) return { stopped: false, why: "no worker version seen" };
      await cdp.send("ServiceWorker.stopWorker", { versionId: v.versionId }, ws).catch(() => {});
      for (let k = 0; k < 40; k++) {
        await sleep(100);
        if (workerStatus() === "stopped") break;
      }
      await sleep(400);
      return { stopped: workerStatus() === "stopped" };
    };
    const env = { cdp, server, extensionId: s.extensionId, handlers, workerEvents, workerStatus };
    let pick = 0;
    const nextCandidate = () => s.candidates[pick++ % s.candidates.length];

    if (mode === "phases") {
      const rows = [];
      for (const delay of DELAYS) {
        server.state.delayMs = delay;
        for (let batch = 0; batch < BATCHES; batch++) {
          const st = await stopWorker();
          for (let i = 0; i <= WARM; i++) {
            const cand = nextCandidate();
            const cold = i === 0;
            const t0 = Date.now();
            const r = await runSample(env, { file: cand.file, cand, mode: "phases", expectCold: cold });
            rows.push({ delayMs: delay, batch, index: i, cold, stopInfo: cold ? st : undefined, ...r });
            report.modes.phases = { note: "see summary", rows };
            save();
            const wait = PACE_MS - (Date.now() - t0);
            if (wait > 0 && i < WARM) await sleep(wait);
          }
          await sleep(1000);
        }
      }
      report.modes.phases = { rows, summary: summarizePhases(rows) };
    } else {
      server.state.delayMs = Number(process.env.RACE_DELAY ?? 0);
      const rows = [];
      const plan = [];
      for (const d of RACE_DWELLS) for (let i = 0; i < RACE_N; i++) plan.push({ dwellMs: d, warm: false });
      for (let i = 0; i < 3; i++) plan.push({ dwellMs: -1, warm: false });
      // interleave so no dwell level owns a stretch of time; shuffle deterministically
      plan.sort((a, c) => ((plan.indexOf(a) * 7919) % 31) - ((plan.indexOf(c) * 7919) % 31));
      let sinceRestart = 0;
      for (const p of plan) {
        if (sinceRestart === 0 || sinceRestart >= 9) {
          await stopWorker();
          sinceRestart = 0;
        }
        const cand = nextCandidate();
        const t0 = Date.now();
        const r = await runSample(env, {
          file: cand.file,
          cand,
          mode: "race",
          dwellMs: p.dwellMs,
          expectCold: sinceRestart === 0,
        });
        rows.push({ cold: sinceRestart === 0, ...r });
        sinceRestart++;
        report.modes.race = { note: "see summary", rows };
        save();
        const wait = PACE_MS - (Date.now() - t0);
        if (wait > 0) await sleep(wait);
      }
      report.modes.race = { rows, summary: summarizeRace(rows) };
    }
    report.finishedAt = new Date().toISOString();
    save();
  } finally {
    await b.quit();
    httpsServer.close();
  }
}

function summarizePhases(rows) {
  const out = {};
  for (const delay of DELAYS)
    for (const kind of ["cold", "warm"]) {
      const sel = rows.filter((r) => r.delayMs === delay && (kind === "cold") === r.cold && r.status === "RAN");
      const served = sel.filter((r) => r.replyStatus?.ok === true && r.replyStatus?.status === "partial" && r.handled);
      const col = (f) => served.map((r) => f(r.phases));
      out[`delay${delay}_${kind}`] = {
        ran: sel.length,
        served: served.length,
        notServed: sel.length - served.length,
        apiCallsMadeMedian: medianOf(sel.map((r) => r.apiCallsMade)),
        intentToReplyMs: summary(col((p) => p.intentToReplyMs).filter((x) => x !== null)),
        intentToBootMs: summary(col((p) => p.intentToBootMs).filter((x) => x !== null)),
        sendToReplyMs: summary(col((p) => p.sendToReplyMs).filter((x) => x !== null)),
        sendToFirstApiMs: summary(col((p) => p.sendToFirstApiMs).filter((x) => x !== null)),
        apiSpanMs: summary(col((p) => p.apiSpanMs).filter((x) => x !== null)),
        lastApiEndToReplyMs: summary(col((p) => p.lastApiEndToReplyMs).filter((x) => x !== null)),
        workerStartMs: summary(col((p) => p.workerStartMs).filter((x) => x !== null)),
        repoIdWithGapMs: summary(col((p) => p.repoIdWithGapMs).filter((x) => x !== null)),
        repoIdShareOfIntentToReply: summary(col((p) => p.repoIdShareOfIntentToReply).filter((x) => x !== null)),
        pressToHandledMs: summary(col((p) => p.pressToHandledMs).filter((x) => x !== null)),
        pressToUiMountedMs: summary(col((p) => p.pressToUiMountedMs).filter((x) => x !== null)),
        pressToUiTwoFramesMs: summary(col((p) => p.pressToUiTwoFramesMs).filter((x) => x !== null)),
      };
    }
  return out;
}

function summarizeRace(rows) {
  const by = {};
  for (const r of rows) {
    const k = String(r.dwellMs);
    by[k] ??= { trials: 0, ran: 0, handled: 0, bootedBeforePress: 0, listenerAfterPress: 0 };
    by[k].trials++;
    if (r.status !== "RAN") continue;
    by[k].ran++;
    if (r.handled) by[k].handled++;
    if (r.chunkBootedBeforePress === true) by[k].bootedBeforePress++;
    if (r.chunkBootedBeforePress === false) by[k].listenerAfterPress++;
  }
  return by;
}

main().catch((e) => {
  report.error = String(e?.stack ?? e);
  save();
  console.error(e);
  process.exit(1);
});
