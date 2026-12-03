// Hosted real-Chrome verification of the extension (CIB-28): loads the BUILT extension unpacked into a pinned Chrome for Testing,
// headed under Xvfb, and drives it over raw CDP. Evidence, not mocks:
//   - the real service worker creates the real offscreen document through chrome.offscreen and the production lifecycle/client/port,
//   - the real TypeScript analyzer runs inside that offscreen document on a fixture snapshot, and its shards are read back from the
//     real IndexedDB shard store and decoded independently (lib.mjs) to check definition and reference positions,
//   - every CSP violation on every target is captured on several independent channels, and negative controls (eval, new Function)
//     prove each channel can see one; the run FAILS if a control is not blocked or not seen, or if a violation happens outside them,
//   - every network request on every target is recorded and anything but the extension and the local fixture server FAILS the run.
// The offscreen memory numbers are informational only: a hosted Linux runner proves nothing about the 30 MiB budget or Mac performance.
//
// env: CHROME_BIN, EXT_DIR (built .output/chrome-mv3), SW_BUNDLE (bundle.mjs output), OUT_DIR. Exit 0 only when every assertion passes.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Cdp } from "./cdp.mjs";
import { PROBES, parseProbeResult, probeSource, WORKER_SELF_SOURCE } from "./egress.mjs";
import { EXPECTED_DEFINITIONS, EXPECTED_REFERENCES, FILES, IDENTITY, locate } from "./fixture.mjs";
import { classifyProbe, classifyUrl, decodeShard, isCspText, occurrenceAt, summarizeEgress, tableOf } from "./lib.mjs";

const need = (k) => {
  const v = process.env[k];
  if (v === undefined || v === "") throw new Error(`missing env ${k}`);
  return v;
};
const CHROME_BIN = need("CHROME_BIN");
const EXT_DIR = path.resolve(need("EXT_DIR"));
const SW_BUNDLE = path.resolve(need("SW_BUNDLE"));
const OUT_DIR = path.resolve(need("OUT_DIR"));
fs.mkdirSync(OUT_DIR, { recursive: true });

const started = Date.now();
const DEADLINE_MS = 12 * 60 * 1000;
const tally = (items, key) => {
  const out = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return out;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() - started;

// ---- report ------------------------------------------------------------------------------------------------------------------
const report = {
  schema: 1,
  verdict: "FAIL",
  provenance: {},
  chrome: {},
  assertions: [],
  informational: {},
  notVerified: [
    "Mac-specific behaviour and the 30 MiB offscreen memory budget (a hosted Linux runner proves neither)",
    "performance or latency on any real device",
    "content script -> background.js handleMessage -> GitHub API and codeload fetch path (needs github.com; this run only allows the local fixture server)",
    "lazy.js delivery and intent trigger on a real github.com page",
    "the exact background.js bytes wiring these same modules: the harness composes the same production modules inside the real service worker (see swHarness.ts)",
    "Safari, Firefox and mobile browsers",
    "complete network containment of the Python worker: the egress probes are a finite set of channels measured in one run on one Chrome version (see report.egress)",
  ],
};
const assertion = (id, ok, detail) => {
  report.assertions.push({ id, result: ok ? "PASS" : "FAIL", detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  return ok;
};

// ---- provenance of the extension under test -----------------------------------------------------------------------------------
function treeHashes(dir) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  const lines = files
    .map(
      (f) =>
        `${crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")}  ${path.relative(dir, f).split(path.sep).join("/")}`,
    )
    .sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1));
  return { lines, treeSha256: crypto.createHash("sha256").update(lines.join("\n")).digest("hex") };
}

// ---- collectors ----------------------------------------------------------------------------------------------------------------
let phase = "setup";
let seq = 0;
const sessions = new Map(); // sessionId -> { targetId, type, url, domains }
const consoleLog = []; // everything Log / Runtime / Audits / securitypolicyviolation reported
const violations = []; // CSP violations, one entry per (channel, event)
const network = []; // every request on every target
const fixtureLog = [];
let extensionId = "";
let fixtureOrigin = "";
const CONTROL_URLS = new Set();

const sess = (id) => sessions.get(id) ?? { targetId: "?", type: "?", url: "?" };
const who = (sessionId) => {
  const s = sess(sessionId);
  return { targetId: s.targetId, targetType: s.type, targetUrl: s.url };
};
function recordViolation(channel, sessionId, detail) {
  violations.push({ seq: ++seq, t: now(), phase, channel, ...who(sessionId), detail });
}

const HOOK = `(() => { try {
  if (globalThis.__cbxHook) return; globalThis.__cbxHook = true;
  const rep = (o) => { try { globalThis.__cbxReport(JSON.stringify(o)); } catch (e) {} };
  globalThis.addEventListener('securitypolicyviolation', (e) => rep({ blockedURI: e.blockedURI, violatedDirective: e.violatedDirective,
    effectiveDirective: e.effectiveDirective, disposition: e.disposition, sourceFile: e.sourceFile, line: e.lineNumber,
    column: e.columnNumber, sample: e.sample, documentURI: e.documentURI }), true);
} catch (e) {} })()`;

function onEvent(msg) {
  const { method, params, sessionId } = msg;
  switch (method) {
    case "Target.attachedToTarget":
      void setupSession(params.sessionId, params.targetInfo, params.waitingForDebugger).catch((e) =>
        consoleLog.push({
          seq: ++seq,
          t: now(),
          kind: "harness-error",
          detail: `attach ${params.targetInfo?.url}: ${e.message}`,
        }),
      );
      break;
    case "Target.targetInfoChanged":
      for (const rec of sessions.values())
        if (rec.targetId === params.targetInfo.targetId) rec.url = params.targetInfo.url;
      break;
    case "Target.detachedFromTarget":
      sess(params.sessionId).detached = now();
      break;
    case "Runtime.bindingCalled": {
      if (params.name !== "__cbxReport") break;
      let detail;
      try {
        detail = JSON.parse(params.payload);
      } catch {
        detail = { raw: params.payload };
      }
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "securitypolicyviolation", ...who(sessionId), detail });
      recordViolation("dom-securitypolicyviolation", sessionId, detail);
      break;
    }
    case "Console.messageAdded": {
      const m = params.message;
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "console-domain", ...who(sessionId), detail: m });
      if (m.source === "security" || isCspText(m.text))
        recordViolation("console", sessionId, { source: m.source, text: m.text });
      break;
    }
    case "Log.entryAdded": {
      const e = params.entry;
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "log", ...who(sessionId), detail: e });
      if (e.source === "security" || isCspText(e.text))
        recordViolation("log", sessionId, { source: e.source, text: e.text, url: e.url });
      break;
    }
    case "Runtime.consoleAPICalled": {
      const text = params.args?.map((a) => a.value ?? a.description ?? "").join(" ");
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: `console.${params.type}`, ...who(sessionId), detail: text });
      if (isCspText(text)) recordViolation("runtime-console", sessionId, { text });
      break;
    }
    case "Runtime.exceptionThrown": {
      const d = params.exceptionDetails;
      const text = `${d.text} ${d.exception?.description ?? ""}`;
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "exception", ...who(sessionId), detail: text });
      if (isCspText(text)) recordViolation("runtime-exception", sessionId, { text });
      break;
    }
    case "Audits.issueAdded": {
      const issue = params.issue;
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "audit-issue", ...who(sessionId), detail: issue });
      if (issue.code === "ContentSecurityPolicyIssue")
        recordViolation("audits", sessionId, issue.details?.contentSecurityPolicyIssueDetails ?? issue);
      break;
    }
    case "Network.requestWillBeSent":
      network.push({
        seq: ++seq,
        t: now(),
        phase,
        ...who(sessionId),
        method: params.request.method,
        url: params.request.url,
        type: params.type,
      });
      break;
    case "Network.webSocketCreated":
      network.push({
        seq: ++seq,
        t: now(),
        phase,
        ...who(sessionId),
        method: "WEBSOCKET",
        url: params.url,
        type: "WebSocket",
      });
      break;
    case "Network.loadingFailed":
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "network-failed", ...who(sessionId), detail: params });
      if (params.blockedReason === "csp") recordViolation("network-blocked-csp", sessionId, params);
      break;
    default:
  }
}

let cdp;
async function setupSession(sessionId, info, waiting) {
  const rec = { targetId: info.targetId, type: info.type, url: info.url, domains: {}, attachedAt: now() };
  sessions.set(sessionId, rec);
  const cmd = async (method, params = {}) => {
    try {
      await cdp.send(method, params, sessionId, 20_000);
      rec.domains[method] = "ok";
    } catch (e) {
      rec.domains[method] = `unsupported or failed: ${e.message}`;
    }
  };
  const isWorker = /worker/.test(info.type);
  await cmd("Runtime.addBinding", { name: "__cbxReport" });
  if (!isWorker) {
    await cmd("Page.enable");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK }, sessionId, 20_000);
      rec.domains["Page.addScriptToEvaluateOnNewDocument"] = "ok";
    } catch (e) {
      rec.domains["Page.addScriptToEvaluateOnNewDocument"] = `failed: ${e.message}`;
    }
  }
  await cmd("Runtime.enable");
  await cmd("Log.enable");
  await cmd("Console.enable");
  await cmd("Audits.enable");
  await cmd("Network.enable");
  await cmd("Performance.enable");
  await cmd("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  if (waiting) await cmd("Runtime.runIfWaitingForDebugger");
  // Installed after resume so a paused worker cannot block it; documents already got the hook through addScriptToEvaluateOnNewDocument.
  // A worker accepts a securitypolicyviolation handler only during its initial evaluation, so the DOM channel exists for documents only;
  // workers are covered by the Log, Audits and Runtime channels.
  if (!isWorker) await cmd("Runtime.evaluate", { expression: HOOK });
  rec.ready = now();
}

const evalIn = async (sessionId, expression, extra = {}) => {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, ...extra }, sessionId, 90_000);
  if (r.exceptionDetails)
    throw new Error(`evaluate failed: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
  return r.result.value;
};
const sessionOf = (pred) => [...sessions.entries()].find(([, s]) => !s.detached && pred(s))?.[0];
async function waitFor(what, fn, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}

// ---- local fixture server ------------------------------------------------------------------------------------------------------
// Per-path request counter (pathname only, query dropped): the ground truth for "did the worker's probe reach the server".
const fixtureHits = new Map();
const countHit = (url) => {
  let p = "<unparseable>";
  try {
    p = new URL(url ?? "/", "http://fixture.invalid").pathname;
  } catch {
    // a malformed request target is still counted, under one bucket
  }
  fixtureHits.set(p, (fixtureHits.get(p) ?? 0) + 1);
};
const server = http.createServer((req, res) => {
  fixtureLog.push({ t: now(), method: req.method, url: req.url, origin: req.headers.origin ?? null });
  countHit(req.url);
  const js = (req.url ?? "").split("?")[0].endsWith(".js");
  res.writeHead(200, {
    "content-type": js ? "application/javascript" : "text/plain",
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
  });
  res.end(js ? "void 0;\n" : "fixture\n");
});
// A WebSocket handshake is an HTTP upgrade, which never reaches the request handler: count it here, then refuse it.
server.on("upgrade", (req, socket) => {
  fixtureLog.push({ t: now(), method: `${req.method} (upgrade)`, url: req.url, origin: req.headers.origin ?? null });
  countHit(req.url);
  socket.destroy();
});

// ---- main ----------------------------------------------------------------------------------------------------------------------
let chrome;
const chromeLog = fs.createWriteStream(path.join(OUT_DIR, "chrome-stderr.log"));
const watchdog = setTimeout(() => {
  console.error("harness deadline exceeded");
  report.deadlineExceeded = true;
  finish(1);
}, DEADLINE_MS);

async function run() {
  const hashes = treeHashes(EXT_DIR);
  report.provenance = {
    ...(process.env.PROVENANCE_JSON && fs.existsSync(process.env.PROVENANCE_JSON)
      ? JSON.parse(fs.readFileSync(process.env.PROVENANCE_JSON, "utf8"))
      : {}),
    extensionTreeSha256: hashes.treeSha256,
    extensionFileCount: hashes.lines.length,
  };
  fs.writeFileSync(path.join(OUT_DIR, "extension-files.sha256"), `${hashes.lines.join("\n")}\n`);
  report.guard = report.provenance.guard ?? null;
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  report.provenance.manifest = {
    name: manifest.name,
    version: manifest.version,
    permissions: manifest.permissions,
    background: manifest.background,
  };

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  fixtureOrigin = `http://127.0.0.1:${port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-chrome-profile-"));
  const noSandbox = process.env.CHROME_NO_SANDBOX === "1";
  const args = [
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    `--load-extension=${EXT_DIR}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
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
    ...(noSandbox ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  report.chrome = {
    binary: path.basename(CHROME_BIN),
    args: args.map((a) => a.replace(profile, "<profile>").replace(EXT_DIR, "<ext>")),
    noSandbox,
    display: process.env.DISPLAY ?? null,
    headed: true,
  };
  assertion(
    "chrome-sandbox-enabled",
    !noSandbox || process.env.CHROME_ALLOW_NO_SANDBOX === "1",
    noSandbox
      ? `Chrome runs with --no-sandbox${process.env.CHROME_ALLOW_NO_SANDBOX === "1" ? " (explicitly allowed by CHROME_ALLOW_NO_SANDBOX=1)" : ", which is not allowed"}`
      : "Chrome runs with its sandbox",
  );
  chrome = spawn(CHROME_BIN, args, { stdio: ["ignore", "ignore", "pipe"] });
  chrome.stderr.pipe(chromeLog);
  let exited = null;
  chrome.on("exit", (code, sig) => {
    exited = { code, sig };
  });

  const portFile = path.join(profile, "DevToolsActivePort");
  const wsUrl = await waitFor(
    "DevToolsActivePort",
    () => {
      if (exited) throw new Error(`chrome exited early: ${JSON.stringify(exited)}`);
      if (!fs.existsSync(portFile)) return null;
      const [p, p2] = fs.readFileSync(portFile, "utf8").trim().split("\n");
      return p2 ? `ws://127.0.0.1:${p}${p2}` : null;
    },
    45_000,
  );

  cdp = await Cdp.connect(wsUrl);
  cdp.onEvent = onEvent;
  const version = await cdp.send("Browser.getVersion");
  report.chrome.product = version.product;
  report.chrome.userAgent = version.userAgent;
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await cdp.send("Target.setDiscoverTargets", { discover: true });

  // 1. The extension loaded: a service worker whose manifest is the extension under test exists (built-in component extensions may
  // have service workers of their own, so the match is by manifest name and version, not by file name).
  const isSw = (t) => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url);
  let swTarget;
  let swSession;
  try {
    await waitFor(
      "extension service worker target",
      async () => {
        const { targetInfos } = await cdp.send("Target.getTargets");
        for (const t of targetInfos.filter(isSw)) {
          const sid = sessionOf((s) => s.targetId === t.targetId && s.ready);
          if (sid === undefined) continue;
          try {
            const m = await evalIn(sid, "(({ name, version }) => ({ name, version }))(chrome.runtime.getManifest())");
            if (m.name === manifest.name && m.version === manifest.version) {
              swTarget = t;
              swSession = sid;
              return true;
            }
          } catch {
            // not ours or not ready yet
          }
        }
        return false;
      },
      40_000,
    );
  } catch (e) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    report.informational.targetsWhenLoadFailed = targetInfos.map((t) => ({ type: t.type, url: t.url }));
    assertion(
      "extension-loaded-in-real-chrome",
      false,
      `${e.message}; Chrome could not load the extension (see targets and chrome-stderr.log)`,
    );
    return;
  }
  extensionId = new URL(swTarget.url).host;
  assertion("extension-loaded-in-real-chrome", true, `service worker ${swTarget.url} running in ${version.product}`);

  // 2. Put the harness in the real service worker and create the offscreen document through the production lifecycle.
  await evalIn(swSession, fs.readFileSync(SW_BUNDLE, "utf8"));
  const swId = await evalIn(swSession, "globalThis.__cbx.extensionId");
  assertion("harness-bundle-running-in-service-worker", swId === extensionId, { swId, extensionId });

  phase = "offscreen-create";
  const before = await evalIn(swSession, "globalThis.__cbx.contexts()", { awaitPromise: true });
  await evalIn(swSession, "globalThis.__cbx.hold()", { awaitPromise: true });
  const offscreenUrl = `chrome-extension://${extensionId}/offscreen.html`;
  const offSession = await waitFor(
    "offscreen document session",
    () => sessionOf((s) => s.url === offscreenUrl && s.ready),
    30_000,
  );
  await waitFor(
    "offscreen document load",
    async () => (await evalIn(offSession, "document.readyState")) === "complete",
    20_000,
  );
  const during = await evalIn(swSession, "globalThis.__cbx.contexts()", { awaitPromise: true });
  assertion("offscreen-document-created-via-chrome-offscreen", before === 0 && during === 1, {
    contextsBefore: before,
    contextsAfterCreate: during,
    url: offscreenUrl,
  });
  const offTarget = sess(offSession);
  report.informational.offscreenSession = { type: offTarget.type, domains: offTarget.domains };
  report.informational.serviceWorkerSession = { domains: sess(swSession).domains };

  const heap = async () => {
    const m = await cdp.send("Performance.getMetrics", {}, offSession, 10_000);
    const g = (n) => m.metrics.find((x) => x.name === n)?.value ?? null;
    return { t: now(), jsHeapUsedBytes: g("JSHeapUsedSize"), jsHeapTotalBytes: g("JSHeapTotalSize") };
  };
  const memory = { idleBeforeAnalysis: await heap(), samples: [] };

  // 3. The real analyzer, in the offscreen document, on the fixture snapshot.
  phase = "analysis";
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      try {
        memory.samples.push(await heap());
      } catch {
        // the document may be busy or gone; a missing sample is not a failure of the run
      }
      await sleep(200);
    }
  })();
  const input = { files: FILES, identity: IDENTITY };
  let result;
  try {
    result = await evalIn(swSession, `globalThis.__cbx.analyze(${JSON.stringify(input)})`, { awaitPromise: true });
  } finally {
    sampling = false;
    await sampler;
  }
  try {
    memory.afterAnalysis = await heap();
  } catch {
    // informational only
  }
  const used = memory.samples.map((s) => s.jsHeapUsedBytes).filter((v) => v !== null);
  report.informational.offscreenMemory = {
    NOTE: "INFORMATIONAL ONLY. JS heap of the offscreen document on a hosted Linux runner. NOT acceptance evidence for the 30 MiB budget or for Mac performance.",
    ...memory,
    peakJsHeapUsedBytes: used.length ? Math.max(...used) : null,
  };
  report.informational.analysisReply = result.reply;
  assertion(
    "analysis-complete-through-real-messaging",
    result.reply.status === "complete" && result.reply.cached === true && result.storeEntries === 1,
    { reply: result.reply, storeEntries: result.storeEntries },
  );

  // 4. Semantic result: decode the stored shards independently and check definitions and references.
  const shards = [];
  const byFile = new Map();
  try {
    for (const [file, b64] of Object.entries(result.shards)) {
      const s = decodeShard(new Uint8Array(Buffer.from(b64, "base64")));
      shards.push(s);
      byFile.set(file, s);
    }
  } catch (e) {
    assertion("shards-decode", false, e.message);
  }
  report.informational.decodedShards = tableOf(shards);
  assertion(
    "shards-published-for-every-source-file",
    ["src/main.ts", "src/util.ts"].every((f) => byFile.has(f)),
    Object.keys(result.shards),
  );
  const defResults = EXPECTED_DEFINITIONS.map((e) => {
    const col = locate(e.from.file, e.from.line, e.from.token, e.from.nth);
    const tcol = locate(e.to.file, e.to.line, e.to.token, e.to.nth);
    const occ = byFile.has(e.from.file) ? occurrenceAt(byFile.get(e.from.file), e.from.line, col) : undefined;
    const ok =
      occ?.kind === "definition" &&
      occ.target.path === e.to.file &&
      occ.target.line === e.to.line &&
      occ.target.start === tcol;
    return {
      ok,
      from: `${e.from.file}:${e.from.line}:${col} ${e.from.token}`,
      expected: `${e.to.file}:${e.to.line}:${tcol}`,
      actual:
        occ === undefined
          ? "no occurrence"
          : occ.kind === "definition"
            ? `${occ.target.path}:${occ.target.line}:${occ.target.start}`
            : occ.kind,
    };
  });
  assertion(
    "definition-positions",
    defResults.every((r) => r.ok),
    defResults,
  );
  const t = EXPECTED_REFERENCES.target;
  const tKey = `${t.file}:${t.line}:${locate(t.file, t.line, t.token, t.nth)}`;
  const actualRefs = tableOf(shards)
    .filter((r) => r.target === tKey)
    .map((r) => `${r.file}:${r.line}:${r.start}`)
    .sort();
  const expectedRefs = EXPECTED_REFERENCES.sites
    .map((s) => `${s.file}:${s.line}:${locate(s.file, s.line, s.token, s.nth)}`)
    .sort();
  assertion("reference-positions-exact-set", JSON.stringify(actualRefs) === JSON.stringify(expectedRefs), {
    definition: tKey,
    expected: expectedRefs,
    actual: actualRefs,
  });

  // 5. CSP: nothing so far, then the negative controls on the SAME offscreen document (and the service worker).
  const beforeControls = violations.filter((v) => v.phase !== "controls");
  assertion("no-csp-violation-before-controls", beforeControls.length === 0, beforeControls.slice(0, 10));

  // The two probes below are the deliberate NEGATIVE CONTROLS: constant strings, no interpolation, run only to be blocked by the CSP.
  phase = "controls";
  const controlsFrom = seq;
  const probe = (kind) =>
    kind === "eval"
      ? `(() => { try { eval("1 + 1 /* cbx-control */"); return "NOT-BLOCKED"; } catch (e) { return e.name; } })()`
      : `(() => { try { return new Function("return 1 /* cbx-control */")() === 1 ? "NOT-BLOCKED" : "weird"; } catch (e) { return e.name; } })()`;
  const noUnsafeEval = { allowUnsafeEvalBlockedByCSP: false };
  const controlResults = {
    offscreen: {
      eval: await evalIn(offSession, probe("eval"), noUnsafeEval),
      newFunction: await evalIn(offSession, probe("fn"), noUnsafeEval),
    },
    serviceWorker: {
      eval: await evalIn(swSession, probe("eval"), noUnsafeEval),
      newFunction: await evalIn(swSession, probe("fn"), noUnsafeEval),
    },
  };
  await sleep(1500); // let every channel deliver
  const inControls = violations.filter((v) => v.seq > controlsFrom && v.phase === "controls");
  phase = "post-controls";
  assertion(
    "control-eval-and-new-function-blocked",
    Object.values(controlResults).every((r) => r.eval === "EvalError" && r.newFunction === "EvalError"),
    controlResults,
  );
  const seen = (which, channel) =>
    inControls.filter(
      (v) =>
        v.channel === channel &&
        (which === "offscreen" ? v.targetId === offTarget.targetId : v.targetId === swTarget.targetId),
    ).length;
  // Channels that must each see the controls on the offscreen document before a zero-violation claim is accepted. `log` and `console`
  // are monitored too (and counted in the matrix) but are not required: in Chrome 158 they may not carry CSP messages at all, and a
  // channel that did not see the controls is reported as such instead of silently backing the claim.
  const REQUIRED = ["dom-securitypolicyviolation", "audits"];
  const CHANNELS = [...REQUIRED, "console", "log"];
  const channelMatrix = {
    offscreen: Object.fromEntries(CHANNELS.map((c) => [c, seen("offscreen", c)])),
    serviceWorker: Object.fromEntries(CHANNELS.map((c) => [c, seen("serviceWorker", c)])),
  };
  report.informational.controlChannelMatrix = channelMatrix;
  // A channel that missed the offscreen controls cannot back a "zero violations" claim; the offscreen document must be seen by all of them.
  const backedOffscreen = CHANNELS.filter((c) => channelMatrix.offscreen[c] >= 2);
  report.informational.channelsBackingTheZeroClaim = backedOffscreen;
  assertion(
    "controls-detected-on-every-required-offscreen-channel",
    REQUIRED.every((c) => backedOffscreen.includes(c)),
    {
      required: REQUIRED,
      backing: backedOffscreen,
      matrix: channelMatrix.offscreen,
    },
  );
  assertion(
    "controls-detected-on-service-worker",
    CHANNELS.some((c) => channelMatrix.serviceWorker[c] >= 2),
    channelMatrix.serviceWorker,
  );
  const strays = violations.filter((v) => v.phase !== "controls");
  const controlOnly = inControls.filter((v) => v.targetId !== offTarget.targetId && v.targetId !== swTarget.targetId);
  assertion("no-csp-violation-outside-controls", strays.length === 0 && controlOnly.length === 0, {
    outside: strays.slice(0, 10),
    controlsOnOtherTargets: controlOnly.slice(0, 5),
  });

  // 6. Network: the channel sees both targets (positive controls), and sees a prohibited host (negative control, which then fails closed).
  phase = "net-control";
  const okSw = `${fixtureOrigin}/control-from-service-worker`;
  const okOff = `${fixtureOrigin}/control-from-offscreen`;
  const bad = "https://cbx-egress-control.invalid/probe";
  CONTROL_URLS.add(bad);
  const swFetch = await evalIn(swSession, `globalThis.__cbx.probeFetch(${JSON.stringify(okSw)})`, {
    awaitPromise: true,
  });
  const offFetch = await evalIn(
    offSession,
    `fetch(${JSON.stringify(okOff)}, { cache: "no-store" }).then((r) => "status " + r.status, (e) => "error " + e.name)`,
    { awaitPromise: true },
  );
  const badFetch = await evalIn(swSession, `globalThis.__cbx.probeFetch(${JSON.stringify(bad)})`, {
    awaitPromise: true,
  });
  await sleep(800);
  const sawNet = (u, pred) => network.some((n) => n.url === u && pred(n));
  assertion(
    "network-channel-sees-service-worker",
    sawNet(okSw, (n) => n.targetId === swTarget.targetId) &&
      fixtureLog.some((f) => f.url === "/control-from-service-worker"),
    { swFetch },
  );
  assertion(
    "network-channel-sees-offscreen",
    sawNet(okOff, (n) => n.targetId === offTarget.targetId) &&
      fixtureLog.some((f) => f.url === "/control-from-offscreen"),
    { offFetch },
  );
  assertion(
    "network-channel-detects-prohibited-host",
    sawNet(bad, () => true) && classifyUrl(bad, { extensionId, fixtureOrigin }).allowed === false,
    { badFetch },
  );
  phase = "post-net-control";

  // 6b. Egress probes from a dedicated worker (CIB-29). No `new Worker` exists in the extension yet, so the HARNESS creates one from the
  // offscreen document (never extension code) and probes the REACHABLE 127.0.0.1 server from inside it. External hosts cannot be used:
  // the resolver rule fails them whatever the CSP says. Each probe is judged by the server's per-path hit count plus CSP signals on
  // the worker target. The assertions below only prove the PROBING WORKED; a probe that reaches the server is a measured GAP, reported
  // in report.egress and egress-probe.json, and deliberately does not fail the run.
  const selfBefore = fixtureHits.get("/egress/selftest") ?? 0;
  await fetch(`${fixtureOrigin}/egress/selftest`, { cache: "no-store" }).then((r) => r.text());
  assertion(
    "egress-hit-counter-selftest",
    (fixtureHits.get("/egress/selftest") ?? 0) === selfBefore + 1,
    "the fixture server's per-path hit counter counted a direct request",
  );
  phase = "egress-worker-spawn";
  const egress = {
    NOTE: "OBSERVED BEHAVIOUR of one Chrome version in one run. Not an enforced boundary, not a static heuristic, not artifact identity (that is provenance.extensionTreeSha256). Finite probes cannot show that no other channel exists, so this is never a containment claim.",
    chromeProduct: report.chrome.product,
    chromeUserAgent: report.chrome.userAgent,
    manifestContentSecurityPolicy: manifest.content_security_policy ?? null,
    status: "PROBES_NOT_EXECUTED",
    probes: [],
  };
  report.egress = egress;
  const spawnResult = await evalIn(
    offSession,
    `(() => { try { globalThis.__cbxProbeWorker = new Worker(chrome.runtime.getURL("pyWorker.js")); return "constructed"; } catch (e) { return "threw " + e.name + ": " + e.message; } })()`,
  );
  let workerSession;
  try {
    workerSession = await waitFor(
      "probe worker session",
      () =>
        sessionOf((x) => x.type === "worker" && x.url === `chrome-extension://${extensionId}/pyWorker.js` && x.ready),
      20_000,
    );
  } catch {
    // reported through the assertion below
  }
  let workerSelf = null;
  if (workerSession !== undefined) {
    const wt = sess(workerSession).targetId;
    workerSelf = await evalIn(workerSession, WORKER_SELF_SOURCE, { awaitPromise: true }).catch(
      (e) => `harness error: ${e.message}`,
    );
    egress.workerSelf = workerSelf;
    egress.observedWorkerScriptCsp = await evalIn(
      offSession,
      `fetch(chrome.runtime.getURL("pyWorker.js")).then((r) => r.headers.get("content-security-policy"), (e) => "error " + e.name)`,
      { awaitPromise: true },
    ).catch((e) => `harness error: ${e.message}`);
    for (const pr of PROBES) {
      const probeUrl = `${pr.ws ? "ws" : "http"}://127.0.0.1:${port}${pr.path}`;
      const before = fixtureHits.get(pr.path) ?? 0;
      phase = `egress-${pr.id}`;
      const raw = await evalIn(workerSession, probeSource(pr, probeUrl), { awaitPromise: true }).catch(
        (e) => `harness error: ${e.message}`,
      );
      const parsed = parseProbeResult(raw);
      const outcome = parsed.outcome;
      await sleep(700); // let the server and every CDP channel deliver
      const hits = (fixtureHits.get(pr.path) ?? 0) - before;
      const cspSignals = violations.filter((v) => v.phase === phase && v.targetId === wt);
      egress.probes.push({
        id: pr.id,
        directive: pr.directive,
        expected: pr.expected,
        path: pr.path,
        outcomeInWorker: outcome,
        serverHits: hits,
        cdpNetworkRequestsSeenFromWorker: network.filter(
          (n) => n.phase === phase && n.targetId === wt && n.url.includes(pr.path),
        ).length,
        cspSignalCount: cspSignals.length,
        cspSignalChannels: [...new Set(cspSignals.map((v) => v.channel))],
        ran: parsed.ran,
        verdict: classifyProbe({ expected: pr.expected, hits, cspSignals: cspSignals.length, ran: parsed.ran }),
      });
    }
    phase = "egress-done";
    egress.status = summarizeEgress(egress.probes);
    await evalIn(offSession, "globalThis.__cbxProbeWorker?.terminate()").catch(() => {});
  }
  egress.workerSpawn = spawnResult;
  egress.serverHitsByPath = Object.fromEntries([...fixtureHits].filter(([k]) => k.startsWith("/egress/")));
  egress.statement =
    egress.status === "MEASURED_GAP"
      ? "MEASURED GAP, not a PASS: a dedicated worker created from the offscreen document under the CURRENT policy reached the local server through the probes marked LEAK_OBSERVED_GAP. This is the baseline that shows the probes can detect a leak. No containment is claimed."
      : egress.status === "UNEXPECTED_REACH"
        ? "UNEXPECTED: a probe predicted to be enforced reached the server. Investigate; no containment is claimed."
        : egress.status === "NO_LEAK_OBSERVED_NOT_A_CONTAINMENT_CLAIM"
          ? "No probe reached the server in this run. That is a finite negative result, NOT evidence of containment: other channels and other conditions were not tested."
          : "One or more worker probes did not run (or none did), so zero hits from them prove nothing; no containment is claimed.";
  report.measuredGaps = egress.probes.filter((x) => x.verdict === "LEAK_OBSERVED_GAP").map((x) => x.id);
  fs.writeFileSync(path.join(OUT_DIR, "egress-probe.json"), `${JSON.stringify(egress, null, 2)}\n`);
  console.log(`EGRESS ${egress.status}: ${egress.probes.map((x) => `${x.id}=${x.serverHits}`).join(" ")}`);
  assertion(
    "egress-worker-probes-executed",
    workerSession !== undefined &&
      egress.probes.length === PROBES.length &&
      egress.probes.every((x) => !String(x.outcomeInWorker).startsWith("harness error")) &&
      egress.probes.filter((x) => x.expected === "gap").every((x) => x.ran),
    {
      workerSpawn: spawnResult,
      workerAttached: workerSession !== undefined,
      outcomes: egress.probes.map((x) => ({ id: x.id, ran: x.ran, outcome: x.outcomeInWorker, hits: x.serverHits })),
    },
  );
  phase = "post-net-control";

  // 7. Close the document: the lifecycle must close it when the last lease leaves.
  await evalIn(swSession, "globalThis.__cbx.release()");
  const closed = await waitFor(
    "offscreen close",
    async () => (await evalIn(swSession, "globalThis.__cbx.contexts()", { awaitPromise: true })) === 0,
    15_000,
  ).then(
    () => true,
    () => false,
  );
  assertion(
    "offscreen-document-closed-after-job",
    closed,
    "chrome.runtime.getContexts reports no OFFSCREEN_DOCUMENT after the lease is released",
  );

  // 8. Network verdict over everything recorded on every target.
  const verdict = network.map((n) => ({
    ...n,
    ...classifyUrl(n.url, { extensionId, fixtureOrigin }, n.targetType),
    control: CONTROL_URLS.has(n.url),
  }));
  const prohibited = verdict.filter((n) => !n.allowed && !n.control);
  report.informational.networkSummary = {
    total: network.length,
    byCategory: tally(verdict, (n) => n.category),
    byTargetType: tally(network, (n) => n.targetType),
    allowedHosts:
      "chrome-extension://<this extension id>, blob: of it, data:/about: (not network), and the local fixture server on 127.0.0.1",
    limits:
      "CDP Network covers every attached renderer, worker and service worker target; Chrome's own browser-process traffic is not visible to it and is suppressed by flags and by the resolver rule MAP * ~NOTFOUND",
  };
  fs.writeFileSync(path.join(OUT_DIR, "network-log.json"), `${JSON.stringify(verdict, null, 2)}\n`);
  assertion("no-prohibited-network-request-on-any-target", prohibited.length === 0, prohibited.slice(0, 10));
  assertion("network-observed-at-all", network.length > 0, { total: network.length });
  report.informational.targets = (await cdp.send("Target.getTargets")).targetInfos.map((x) => ({
    type: x.type,
    url: x.url,
  }));
  report.informational.sessions = [...sessions.values()].map((s) => ({ type: s.type, url: s.url, domains: s.domains }));
}

let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(watchdog);
  report.finishedMs = now();
  const failed = report.assertions.filter((a) => a.result !== "PASS");
  report.verdict = code === 0 && failed.length === 0 && report.assertions.length > 0 ? "PASS" : "FAIL";
  report.failedAssertions = failed.map((a) => a.id);
  fs.writeFileSync(path.join(OUT_DIR, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(
    path.join(OUT_DIR, "console-csp-log.json"),
    `${JSON.stringify({ violations, events: consoleLog }, null, 2)}\n`,
  );
  if (!fs.existsSync(path.join(OUT_DIR, "network-log.json")))
    fs.writeFileSync(path.join(OUT_DIR, "network-log.json"), `${JSON.stringify(network, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT_DIR, "fixture-server-log.json"), `${JSON.stringify(fixtureLog, null, 2)}\n`);
  console.log(`VERDICT ${report.verdict} (${report.assertions.length} assertions, ${failed.length} failed)`);
  try {
    cdp?.close();
    chrome?.kill("SIGTERM"); // only the browser this run started
    server.close();
  } catch {
    // best effort
  }
  setTimeout(() => process.exit(report.verdict === "PASS" ? 0 : 1), 500);
}

run().then(
  () => finish(0),
  (e) => {
    assertion("harness-ran-to-completion", false, e.stack ?? String(e));
    finish(1);
  },
);
