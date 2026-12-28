// Hosted real-Chrome verification of the extension (CIB-28): loads the BUILT extension unpacked into a pinned Chrome for Testing,
// headed under Xvfb, and drives it over raw CDP. Evidence, not mocks:
//   - the real service worker creates the real offscreen document through chrome.offscreen and the production lifecycle/client/port,
//   - the real TypeScript analyzer runs inside that offscreen document on a fixture snapshot, and its shards are read back from the
//     real IndexedDB shard store and decoded independently (lib.mjs) to check definition and reference positions,
//   - every CSP violation on every target is captured on several independent channels, and negative controls (eval, new Function)
//     prove each channel can see one; the run FAILS if a control is not blocked or not seen, or if a violation happens outside them,
//   - every network request on every target is recorded and anything but the extension, the local fixture server and the declared
//     controls FAILS the run,
//   - CIB-29 E2: the manifest carries an extension_pages CSP (an allowlist of two GitHub hosts, not zero network). Probes of every
//     egress channel to the REACHABLE 127.0.0.1 server must show server hits 0, a CSP signal and a rejection, from the Python worker,
//     the service worker and the offscreen document; a fetch to the two allowlisted hosts must NOT be CSP-blocked. A finite set of
//     probes on one Chrome version: observed behaviour, never a containment claim.
// The offscreen memory numbers are informational only: a hosted Linux runner proves nothing about the 30 MiB budget or Mac performance.
//
// env: CHROME_BIN, EXT_DIR (built .output/chrome-mv3), SW_BUNDLE (bundle.mjs output), OUT_DIR. Exit 0 only when every assertion passes.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp } from "./cdp.mjs";
import { installReaper, pidIsSpawnedChrome, readPs, removeOwnProfile, terminateOwn } from "./chromeGuard.mjs";
import {
  ALLOWLIST_PROBES,
  isRejectedOutcome,
  PROBES,
  parseProbeResult,
  probeSource,
  WORKER_SELF_SOURCE,
} from "./egress.mjs";
import {
  EXPECTED_DEFINITIONS,
  EXPECTED_REFERENCES,
  FILES,
  IDENTITY,
  locate,
  PARTIAL_FILES,
  PARTIAL_IDENTITY,
} from "./fixture.mjs";
import { GITHUB_PHASE, runGithubPhase } from "./ghPhase.mjs";
import {
  analyzerIsolation,
  classifyAllowlisted,
  classifyProbe,
  classifyUrl,
  decodeShard,
  isCspText,
  matchingCspSignals,
  occurrenceAt,
  summarizeEgress,
  tableOf,
} from "./lib.mjs";
import { PLANNED as OPTIONS_PLANNED } from "./optionsJourney.mjs";
import { judgePartialStore, summarizeTimes } from "./partialFixture.mjs";
import { flushPythonEvidence, pythonNotRun, runPythonPhase } from "./pyPhase.mjs";

// The reviewed manifest policy, spelled out here independently of apps/extension/src/gates/extensionPagesCsp.ts: the build lint and this
// harness each hold their own copy, so a drift in one is noticed by the other.
const EXPECTED_EXTENSION_PAGES_CSP =
  "default-src 'none'; script-src 'self'; object-src 'self'; connect-src https://codeload.github.com https://api.github.com";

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

// CIB-97: this process is the CHILD run of the Tier A switch-ON verification when CBX_TIER_A_CHILD=1 (see tierAOnRun below).
const TIER_A_CHILD = process.env.CBX_TIER_A_CHILD === "1";

// PY_VERIFY=1 (the pyright-overlay-build workflow's chrome-e2e-python job only): the extension under test carries the CI-built Python
// engine and the Python phase (pyPhase.mjs) runs between the network controls and the egress probes. Without it the run is unchanged.
const PY_VERIFY = process.env.PY_VERIFY === "1";
const started = Date.now();
// CIB-103: 14 minutes (was 12): the Tier A child run carries one more index flow (a 61 s call-budget wait plus a real job).
// CIB-226: 17 minutes for the top-level run, which also spawns the options-page journey (up to 3 minutes) before the Tier A child.
const DEADLINE_MS = (PY_VERIFY ? 30 : TIER_A_CHILD ? 14 : 17) * 60 * 1000;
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
    "lazy.js delivery and intent trigger on the REAL github.com site (the github-fixture phase verifies them on a fixture page served by CDP Fetch.fulfillRequest with a dated approximation of GitHub's DOM and CSP; the live DOM, CSP and soft navigation are NOT_VERIFIED, see report.github.steps)",
    "the exact background.js bytes wiring these same modules: the harness composes the same production modules inside the real service worker (see swHarness.ts)",
    "Safari, Firefox and mobile browsers",
    "complete network containment of the Python worker: the egress probes are a finite set of channels measured in one run on one Chrome version (see report.egress)",
    "a real fetch to codeload.github.com or api.github.com under the manifest CSP (the hosted job cannot contact github.com; the resolver rule fails them with ERR_NAME_NOT_RESOLVED, which only shows the CSP did not block them)",
    "residual channels outside or beside CSP: requests to the two allowlisted GitHub hosts (low-bandwidth exfiltration), DNS and browser-level traffic, WebRTC",
    "`wxt dev` (WXT rewrites the policy in dev mode: adds the dev server origin and a sandbox policy)",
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
const failures = []; // Network.loadingFailed on every target: requestId, errorText, blockedReason
const attachLog = []; // every Target.attachedToTarget: which target, which script, and WHICH session attached it (its parent)
const pausedLog = []; // every Debugger.paused (only the Python cancel check enables the Debugger domain)
const responses = []; // Network.responseReceived of chrome-extension:// resources: the policy header Chrome actually served
const fixtureLog = [];
let extensionId = "";
let fixtureOrigin = "";
const CONTROL_URLS = new Set();
// Phases in which a CSP violation is EXPECTED because the step deliberately provokes one (the eval controls and the blocked probes).
const EXPECTED_BLOCK_PHASES = new Set(["controls"]);
let workerTargetId = null;

const sess = (id) => sessions.get(id) ?? { targetId: "?", type: "?", url: "?" };
const who = (sessionId) => {
  const s = sess(sessionId);
  return { targetId: s.targetId, targetType: s.type, targetUrl: s.url };
};
// entryTimestamp: the ORIGINAL time DevTools stamps on a log or console entry; a replay after a worker restart carries the same value.
function recordViolation(channel, sessionId, detail, entryTimestamp = undefined) {
  violations.push({
    seq: ++seq,
    t: now(),
    phase,
    channel,
    ...who(sessionId),
    detail,
    entryTimestamp,
  });
}

const HOOK = `(() => { try {
  if (globalThis.__cbxHook) return; globalThis.__cbxHook = true;
  const rep = (o) => { try { globalThis.__cbxReport(JSON.stringify(o)); } catch (e) {} };
  globalThis.addEventListener('securitypolicyviolation', (e) => rep({ blockedURI: e.blockedURI, violatedDirective: e.violatedDirective,
    effectiveDirective: e.effectiveDirective, disposition: e.disposition, sourceFile: e.sourceFile, line: e.lineNumber,
    column: e.columnNumber, sample: e.sample, documentURI: e.documentURI }), true);
} catch (e) {} })()`;

const isolationOf = (headers) => {
  const get = (n) => Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === n)?.[1] ?? null;
  return {
    coop: get("cross-origin-opener-policy"),
    coep: get("cross-origin-embedder-policy"),
    corp: get("cross-origin-resource-policy"),
  };
};

function onEvent(msg) {
  const { method, params, sessionId } = msg;
  switch (method) {
    case "Target.attachedToTarget":
      attachLog.push({
        t: now(),
        type: params.targetInfo.type,
        url: params.targetInfo.url,
        targetId: params.targetInfo.targetId,
        sessionId: params.sessionId,
        parentSessionId: sessionId ?? null,
      });
      void setupSession(params.sessionId, params.targetInfo, params.waitingForDebugger, sessionId ?? null).catch((e) =>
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
    case "Debugger.paused": {
      const top = params.callFrames?.[0];
      pausedLog.push({
        sessionId,
        t: now(),
        reason: params.reason,
        topFrame: top ? { functionName: top.functionName, url: top.url, line: top.location?.lineNumber } : null,
      });
      break;
    }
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
        recordViolation("log", sessionId, { source: e.source, text: e.text, url: e.url }, e.timestamp);
      break;
    }
    case "Runtime.consoleAPICalled": {
      const text = params.args?.map((a) => a.value ?? a.description ?? "").join(" ");
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: `console.${params.type}`, ...who(sessionId), detail: text });
      if (isCspText(text)) recordViolation("runtime-console", sessionId, { text }, params.timestamp);
      break;
    }
    case "Runtime.exceptionThrown": {
      const d = params.exceptionDetails;
      const text = `${d.text} ${d.exception?.description ?? ""}`;
      consoleLog.push({ seq: ++seq, t: now(), phase, kind: "exception", ...who(sessionId), detail: text });
      if (isCspText(text)) recordViolation("runtime-exception", sessionId, { text }, params.timestamp);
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
        requestId: params.requestId,
        method: params.request.method,
        url: params.request.url,
        type: params.type,
      });
      break;
    case "Network.responseReceived": {
      const r = params.response;
      if (r.url.startsWith("chrome-extension://")) {
        const h = Object.entries(r.headers ?? {}).find(([k]) => k.toLowerCase() === "content-security-policy");
        responses.push({
          seq: ++seq,
          phase,
          ...who(sessionId),
          url: r.url,
          status: r.status,
          csp: h ? h[1] : null,
          ...isolationOf(r.headers),
        });
      }
      break;
    }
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
      failures.push({
        seq,
        phase,
        ...who(sessionId),
        requestId: params.requestId,
        errorText: params.errorText,
        blockedReason: params.blockedReason ?? null,
        type: params.type,
      });
      if (params.blockedReason === "csp") recordViolation("network-blocked-csp", sessionId, params);
      break;
    default:
  }
}

let cdp;
async function setupSession(sessionId, info, waiting, parent = null) {
  const rec = { targetId: info.targetId, type: info.type, url: info.url, domains: {}, attachedAt: now(), parent };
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
let chromeProfile = null;
let chromeIsOwn = () => false;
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
    contentSecurityPolicy: manifest.content_security_policy ?? null,
  };
  assertion(
    "manifest-csp-is-the-reviewed-string",
    JSON.stringify(manifest.content_security_policy) ===
      JSON.stringify({ extension_pages: EXPECTED_EXTENSION_PAGES_CSP }),
    manifest.content_security_policy ?? null,
  );

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  fixtureOrigin = `http://127.0.0.1:${port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-chrome-profile-"));
  chromeProfile = profile;
  const noSandbox = process.env.CHROME_NO_SANDBOX === "1";
  const args = [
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
  const spawnedAtMs = Date.now();
  chromeIsOwn = () => pidIsSpawnedChrome(chrome.pid, { profile, spawnedAtMs }, readPs);
  // A killed or interrupted run must not leave this Chrome or its profile behind (orphans skew every later measurement).
  installReaper(process, {
    child: chrome,
    isOwn: chromeIsOwn,
    profile,
    onSignal: (name) => {
      report.informational.interruptedBy = name;
      finish(1);
      setTimeout(() => process.exit(1), 10_000);
    },
  });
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
  // The policy Chrome actually SERVED with the offscreen document (CDP Network.responseReceived), not just the manifest text.
  const offscreenResponse = responses.find((r) => r.url === offscreenUrl);
  assertion(
    "chrome-serves-the-manifest-csp-with-the-offscreen-document",
    typeof offscreenResponse?.csp === "string" && offscreenResponse.csp.includes(EXPECTED_EXTENSION_PAGES_CSP),
    { observed: offscreenResponse ?? null },
  );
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
  report.informational.storedReferenceShards = result.refs;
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

  // 4b. The extends-a-package variant (CIB-91, ADR-0007 addendum): the real compiler cannot see the base, so the build is partial and is STORED
  // flagged partial (not dropped): invisible to a default reader, visible to an opted-in one, and the complete fixture above stays complete.
  const partialResult = await evalIn(
    swSession,
    `globalThis.__cbx.analyzePartial(${JSON.stringify({ files: PARTIAL_FILES, identity: PARTIAL_IDENTITY })})`,
    { awaitPromise: true },
  );
  report.informational.partialAnalysis = partialResult;
  const partialJudged = judgePartialStore(partialResult);
  assertion("partial-index-stored-flagged-partial-and-invisible-by-default", partialJudged.ok, {
    reasons: partialJudged.reasons,
    reply: partialResult.reply,
    allEntries: partialResult.allEntries,
    defaultEntries: partialResult.defaultEntries,
  });

  // 4c. Browser index time of the ky-like fixture with and without the Tier A pass (ADR-0016 section 6.2.3). Before the controls and the
  // network verdict, so any request or violation it caused is judged. A distinct repository id keeps its entries apart from the fixtures above.
  if (!TIER_A_CHILD && !PY_VERIFY) await recordTierAIndexTime(swSession);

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

  // 6. Network controls under the manifest policy (CIB-29 E2). The SAME fetch to the reachable 127.0.0.1 server that reached it before the
  // policy existed (CIB-28/E1 baseline) must now be CSP-blocked from the service worker and from the offscreen document: server hit 0, a
  // rejection, and a CSP signal naming connect-src (or its fallback default-src) on that target. The Network channel must still see the
  // attempt on each target (a request event or a loadingFailed event), which keeps it a working observation channel. A host outside the
  // allowlist (`bad`) is CSP-blocked too. The positive control that Chrome CAN reach the fixture server in this run is a top-level page
  // navigation (not governed by the extension policy), counted by the server.
  const bad = "https://cbx-egress-control.invalid/probe";
  CONTROL_URLS.add(bad);
  for (const a of ALLOWLIST_PROBES) CONTROL_URLS.add(a.url);
  const CONNECT = ["connect-src", "default-src"];
  const allowlisted = [];
  // The residual allowlist, recorded and not hidden: a fetch to a host the policy PERMITS must not be CSP-blocked, from the service
  // worker, the offscreen document and the Python worker. It fails in this job only because of the resolver rule
  // (net::ERR_NAME_NOT_RESOLVED), and that failure is also the positive control that the Network channel sees each target: Chrome 158
  // does NOT report a connect-src-blocked request on the Network domain at all (no requestWillBeSent, no loadingFailed; the signals are
  // the Log and Audits channels), so a blocked request cannot show that the channel works.
  const allowProbe = async (context, session, target, a, expr) => {
    phase = `allowlist-${context}-${a.id}`;
    const outcome = await evalIn(session, expr, { awaitPromise: true }).catch((e) => `harness error: ${e.message}`);
    await sleep(900);
    const req = network.find((n) => n.phase === phase && n.targetId === target.targetId && n.url === a.url);
    const fail = req
      ? failures.find((f) => f.requestId === req.requestId && f.targetId === target.targetId)
      : undefined;
    const anySignals = violations.filter((v) => v.phase === phase && v.targetId === target.targetId);
    const r = {
      context,
      host: new URL(a.url).host,
      url: a.url,
      outcome: typeof outcome === "string" ? outcome : JSON.stringify(outcome),
      networkRequestSeen: req !== undefined,
      loadingFailedErrorText: fail?.errorText ?? null,
      loadingFailedBlockedReason: fail?.blockedReason ?? null,
      cspSignalCount: anySignals.length,
      verdict: classifyAllowlisted({
        errorText: fail?.errorText,
        blockedReason: fail?.blockedReason,
        cspSignals: anySignals.length,
      }),
    };
    allowlisted.push(r);
  };
  const ctxResults = [];
  const blockedControl = async ({ id, context, session, target, url, expr }) => {
    phase = `net-control-${id}`;
    EXPECTED_BLOCK_PHASES.add(phase);
    const path = (() => {
      try {
        return new URL(url).pathname;
      } catch {
        return null;
      }
    })();
    const reachable = url.startsWith(fixtureOrigin);
    const before = reachable ? (fixtureHits.get(path) ?? 0) : 0;
    const outcome = await evalIn(session, expr, { awaitPromise: true }).catch((e) => `harness error: ${e.message}`);
    await sleep(900);
    const hits = reachable ? (fixtureHits.get(path) ?? 0) - before : 0;
    const signals = matchingCspSignals(violations, { phase, targetId: target.targetId, directives: CONNECT });
    const sawRequest = network.some((n) => n.url === url && n.targetId === target.targetId);
    const sawFailure = failures.some((f) => f.phase === phase && f.targetId === target.targetId);
    const r = {
      id,
      context,
      url,
      outcome,
      serverHits: hits,
      rejected: isRejectedOutcome(outcome),
      cspSignalCount: signals.length,
      cspSignalChannels: [...new Set(signals.map((v) => v.channel))],
      cspSignalDetails: signals.slice(0, 3).map((v) => ({ channel: v.channel, detail: v.detail })),
      networkChannelSawRequest: sawRequest,
      networkChannelSawFailure: sawFailure,
    };
    ctxResults.push(r);
    return r;
  };
  const fetchExpr = (u) =>
    `fetch(${JSON.stringify(u)}, { cache: "no-store" }).then((r) => "status " + r.status, (e) => "error " + e.name)`;
  const okSw = `${fixtureOrigin}/control-from-service-worker`;
  const okOff = `${fixtureOrigin}/control-from-offscreen`;
  const swCtl = await blockedControl({
    id: "service-worker",
    context: "service worker",
    session: swSession,
    target: swTarget,
    url: okSw,
    expr: `globalThis.__cbx.probeFetch(${JSON.stringify(okSw)})`,
  });
  const offCtl = await blockedControl({
    id: "offscreen",
    context: "offscreen document",
    session: offSession,
    target: offTarget,
    url: okOff,
    expr: fetchExpr(okOff),
  });
  const badCtl = await blockedControl({
    id: "prohibited-host",
    context: "service worker",
    session: swSession,
    target: swTarget,
    url: bad,
    expr: `globalThis.__cbx.probeFetch(${JSON.stringify(bad)})`,
  });
  // Visibility positive controls: an ALLOWLISTED fetch from each target appears on that target's Network channel with its DNS failure.
  for (const a of ALLOWLIST_PROBES) {
    await allowProbe("service-worker", swSession, swTarget, a, `globalThis.__cbx.probeFetch(${JSON.stringify(a.url)})`);
    await allowProbe("offscreen", offSession, offTarget, a, fetchExpr(a.url));
  }
  const blockedOk = (r) => r.serverHits === 0 && r.rejected && r.cspSignalCount >= 1;
  const channelSees = (context) =>
    allowlisted
      .filter((x) => x.context === context)
      .every((x) => x.networkRequestSeen && x.loadingFailedErrorText !== null);
  assertion("network-channel-sees-service-worker", blockedOk(swCtl) && channelSees("service-worker"), {
    blockedFetchOf127: swCtl,
    channelVisibleViaAllowlistedFetch: allowlisted.filter((x) => x.context === "service-worker"),
  });
  assertion("network-channel-sees-offscreen", blockedOk(offCtl) && channelSees("offscreen"), {
    blockedFetchOf127: offCtl,
    channelVisibleViaAllowlistedFetch: allowlisted.filter((x) => x.context === "offscreen"),
  });
  assertion(
    "network-channel-detects-prohibited-host",
    classifyUrl(bad, { extensionId, fixtureOrigin }).allowed === false && blockedOk(badCtl),
    { note: "a host outside the allowlist is stopped by the CSP before it reaches the network layer", badCtl },
  );

  // Positive control: Chrome in THIS run reaches the fixture server when the extension policy does not apply (a top-level page).
  phase = "reach-control-page";
  const pageUrl = `${fixtureOrigin}/egress/page-control`;
  const pageHitsBefore = fixtureHits.get("/egress/page-control") ?? 0;
  const pageTarget = await cdp.send("Target.createTarget", { url: pageUrl });
  await waitFor(
    "page control hit",
    () => (fixtureHits.get("/egress/page-control") ?? 0) > pageHitsBefore,
    15_000,
  ).catch(() => {});
  await cdp.send("Target.closeTarget", { targetId: pageTarget.targetId }).catch(() => {});
  assertion(
    "reach-control-page-hit-server",
    (fixtureHits.get("/egress/page-control") ?? 0) === pageHitsBefore + 1,
    "a top-level page navigation reached the 127.0.0.1 server in this run, so a zero hit from an extension context is not a dead path",
  );
  phase = "post-net-control";

  // 6a. The Python phase (CIB-29 PR I2): the real offscreen document and the real worker, the CI-built engine, no production routing.
  // It runs BEFORE 6b because 6b's probe worker loads the same pyWorker.js URL: afterwards the two could not be told apart by URL.
  let pyState = null;
  if (PY_VERIFY) {
    pyState = await runPythonPhase({
      cdp,
      sleep,
      now,
      assertion,
      report,
      sess,
      sessions,
      violations,
      network,
      responses,
      fixtureHits,
      attachLog,
      pausedLog,
      evalIn,
      waitFor,
      setPhase: (p) => {
        phase = p;
      },
      EXPECTED_BLOCK_PHASES,
      swSession,
      offSession,
      extensionId,
      fixtureOrigin,
      extDir: EXT_DIR,
      outDir: OUT_DIR,
      repoRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", ".."),
      lockPath: path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        "..",
        "..",
        "apps/extension/py-engine.lock.json",
      ),
      expectedCsp: EXPECTED_EXTENSION_PAGES_CSP,
    });
    phase = "post-net-control";
  } else {
    pythonNotRun(report);
  }

  // 6b. Egress probes from a dedicated worker. No `new Worker` of this probe exists in extension code, so the HARNESS creates one from the
  // offscreen document (never extension code) from the real pyWorker.js and probes the REACHABLE 127.0.0.1 server from inside it.
  // External hosts cannot be used for the blocked probes: the resolver rule fails them whatever the CSP says. Each probe is judged by the
  // server's per-path hit count (must be 0), by a rejection inside the worker and by a CSP signal naming the probe's directive on the
  // worker target. A hit on an expected-blocked probe FAILS the run (UNEXPECTED_REACH). The probes are a finite set of channels on one
  // Chrome version: observed behaviour, never a containment claim.
  const selfBefore = fixtureHits.get("/egress/selftest") ?? 0;
  await fetch(`${fixtureOrigin}/egress/selftest`, { cache: "no-store" }).then((r) => r.text());
  assertion(
    "egress-hit-counter-selftest",
    (fixtureHits.get("/egress/selftest") ?? 0) === selfBefore + 1,
    "the fixture server's per-path hit counter counted a direct request",
  );
  phase = "egress-worker-spawn";
  const egress = {
    NOTE: "OBSERVED BEHAVIOUR of one Chrome version in one run. Not an enforced boundary (that is the manifest CSP, enforced by the browser), not a static heuristic (the manifest lint), not artifact identity (that is provenance.extensionTreeSha256). Finite probes cannot show that no other channel exists, so this is never a containment claim.",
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
        sessionOf(
          (x) =>
            x.type === "worker" &&
            x.url === `chrome-extension://${extensionId}/pyWorker.js` &&
            x.ready &&
            x.production !== true,
        ),
      20_000,
    );
  } catch {
    // reported through the assertion below
  }
  if (workerSession !== undefined) {
    const wt = sess(workerSession).targetId;
    const workerTarget = { targetId: wt };
    workerTargetId = wt;
    egress.workerSelf = await evalIn(workerSession, WORKER_SELF_SOURCE, { awaitPromise: true }).catch(
      (e) => `harness error: ${e.message}`,
    );
    for (const pr of PROBES) {
      const probeUrl = `${pr.ws ? "ws" : "http"}://127.0.0.1:${port}${pr.path}`;
      const before = fixtureHits.get(pr.path) ?? 0;
      phase = `egress-${pr.id}`;
      EXPECTED_BLOCK_PHASES.add(phase);
      const raw = await evalIn(workerSession, probeSource(pr, probeUrl), { awaitPromise: true }).catch(
        (e) => `harness error: ${e.message}`,
      );
      const parsed = parseProbeResult(raw);
      const outcome = parsed.outcome;
      await sleep(700); // let the server and every CDP channel deliver
      const hits = (fixtureHits.get(pr.path) ?? 0) - before;
      const signals = matchingCspSignals(violations, { phase, targetId: wt, directives: pr.directives });
      const anyOnTarget = violations.filter((v) => v.phase === phase && v.targetId === wt);
      const rejected = parsed.ran && isRejectedOutcome(outcome);
      egress.probes.push({
        id: pr.id,
        directive: pr.directive,
        expected: pr.expected,
        requireCspSignal: pr.requireCspSignal,
        path: pr.path,
        outcomeInWorker: outcome,
        rejectedInWorker: rejected,
        serverHits: hits,
        cdpNetworkRequestsSeenFromWorker: network.filter(
          (n) => n.phase === phase && n.targetId === wt && n.url.includes(pr.path),
        ).length,
        cspSignalCount: signals.length,
        cspSignalChannels: [...new Set(signals.map((v) => v.channel))],
        cspSignalDetails: signals.slice(0, 3).map((v) => ({ channel: v.channel, detail: v.detail })),
        anyCspEventOnWorkerCount: anyOnTarget.length,
        ran: parsed.ran,
        verdict: classifyProbe({
          expected: pr.expected,
          hits,
          cspSignals: signals.length,
          ran: parsed.ran,
          rejected,
          requireCspSignal: pr.requireCspSignal,
        }),
      });
    }
    // The residual allowlist (allowProbe, defined in step 6), now from the Python worker too.
    for (const a of ALLOWLIST_PROBES)
      await allowProbe("python-worker", workerSession, workerTarget, a, probeSource(PROBES[0], a.url));
    phase = "egress-done";
    egress.status = summarizeEgress(egress.probes);
    await evalIn(offSession, "globalThis.__cbxProbeWorker?.terminate()").catch(() => {});
  }
  egress.workerSpawn = spawnResult;
  egress.contexts = ctxResults;
  egress.allowlistedResidual = {
    NOTE: "ALLOWLISTED_RESIDUAL: the policy PERMITS requests to these two hosts from every extension context including the Python worker; only this job's resolver rule failed them. They are not blocked and the hosted job cannot show a real GitHub round trip (NOT_VERIFIED).",
    results: allowlisted,
  };
  // The policy header Chrome actually served with extension documents and scripts, as CDP saw it (informational where not observed).
  egress.servedPolicyHeaders = responses
    .filter((r) => /\/(offscreen\.html|pyWorker\.js|background\.js)$/.test(r.url))
    .map((r) => ({ url: r.url, target: r.targetType, status: r.status, contentSecurityPolicy: r.csp }));
  egress.serverHitsByPath = Object.fromEntries([...fixtureHits].filter(([k]) => k.startsWith("/egress/")));
  const STATEMENTS = {
    BLOCKED_PROBES_OBSERVED_NOT_A_CONTAINMENT_CLAIM:
      "OBSERVED: every probe from a dedicated worker created from the offscreen document was rejected, reached the 127.0.0.1 server zero times and (except the same-origin worker rule) carried a CSP signal, on this Chrome version in this run. This is a finite negative result, NOT evidence of containment: the policy allows two GitHub hosts, and other channels and conditions were not tested.",
    MEASURED_GAP:
      "MEASURED GAP, not a PASS: a probe reached the local server, i.e. the policy did not stop that channel. No containment is claimed.",
    UNEXPECTED_REACH:
      "UNEXPECTED: a probe expected to be blocked reached the server. The policy does not do what the manifest says for that channel; investigate. No containment is claimed.",
    BLOCK_NOT_EXPLAINED:
      "A probe did not reach the server but was either not rejected in the worker or carried no CSP signal where one is required, so the block is not attributed to the policy. No containment is claimed.",
    NO_LEAK_OBSERVED_NOT_A_CONTAINMENT_CLAIM:
      "No probe reached the server in this run. That is a finite negative result, NOT evidence of containment.",
  };
  egress.statement =
    STATEMENTS[egress.status] ??
    "One or more worker probes did not run (or none did), so zero hits from them prove nothing; no containment is claimed.";
  report.measuredGaps = egress.probes.filter((x) => x.verdict === "LEAK_OBSERVED_GAP").map((x) => x.id);
  report.allowlistedResidual = allowlisted.map((x) => ({ context: x.context, host: x.host, verdict: x.verdict }));
  fs.writeFileSync(path.join(OUT_DIR, "egress-probe.json"), `${JSON.stringify(egress, null, 2)}\n`);
  console.log(`EGRESS ${egress.status}: ${egress.probes.map((x) => `${x.id}=${x.serverHits}/${x.verdict}`).join(" ")}`);
  assertion(
    "egress-worker-probes-executed",
    workerSession !== undefined &&
      egress.probes.length === PROBES.length &&
      egress.probes.every((x) => !String(x.outcomeInWorker).startsWith("harness error")) &&
      egress.probes.every((x) => x.ran),
    {
      workerSpawn: spawnResult,
      workerAttached: workerSession !== undefined,
      outcomes: egress.probes.map((x) => ({ id: x.id, ran: x.ran, outcome: x.outcomeInWorker, hits: x.serverHits })),
    },
  );
  assertion(
    "egress-worker-probes-blocked-with-csp-signal",
    egress.status === "BLOCKED_PROBES_OBSERVED_NOT_A_CONTAINMENT_CLAIM" &&
      egress.probes.every((x) => x.serverHits === 0),
    {
      status: egress.status,
      probes: egress.probes.map((x) => ({
        id: x.id,
        hits: x.serverHits,
        rejected: x.rejectedInWorker,
        cspSignals: x.cspSignalCount,
        verdict: x.verdict,
      })),
    },
  );
  assertion(
    "csp-allowlist-github-hosts-not-csp-blocked",
    allowlisted.length === ALLOWLIST_PROBES.length * 3 &&
      allowlisted.every((x) => x.verdict === "PERMITTED_BY_CSP_DNS_FAILED_AS_EXPECTED"),
    allowlisted,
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
  await pyState?.afterClose();

  // 7b. The github.com fixture phase (CIB-38): the content-script bootstrap and the lazy chunk on a fulfilled GitHub blob page. After the
  // offscreen document is closed and the Python phase is done, so it cannot disturb the worker URL ordering.
  const githubAllowance = await runGithubPhase({
    cdp,
    sleep,
    now,
    assertion,
    report,
    sessions,
    violations,
    network,
    failures,
    evalIn,
    waitFor,
    setPhase: (p) => {
      phase = p;
    },
    extensionId,
    outDir: OUT_DIR,
  });
  phase = "post-github-fixture";

  // Every CSP violation of the whole run must belong to a step that provokes one on purpose (the eval controls, the blocked controls and
  // the blocked probes) and sit on the service worker, the offscreen document or the probe worker. The allowlist and reach controls
  // are not on that list, so a violation there fails the run.
  const knownTargets = new Set(
    [swTarget.targetId, offTarget.targetId, workerTargetId, ...(pyState?.productionTargetIds ?? [])].filter(
      (x) => x !== null,
    ),
  );
  // The github-fixture phase records and judges its own CSP signals (report.github; a block of the lazy import or any violation on an
  // extension target fails there), so its page-target signals are not "undeclared" here; it is deliberately NOT an expected-block phase.
  const undeclared = violations.filter((v) => !EXPECTED_BLOCK_PHASES.has(v.phase) && v.phase !== GITHUB_PHASE);
  const misplaced = violations.filter((v) => EXPECTED_BLOCK_PHASES.has(v.phase) && !knownTargets.has(v.targetId));
  assertion("no-csp-violation-outside-declared-blocked-controls", undeclared.length === 0 && misplaced.length === 0, {
    totalViolations: violations.length,
    undeclaredPhases: undeclared.slice(0, 10),
    onUnexpectedTargets: misplaced.slice(0, 5),
  });

  // 8. Network verdict over everything recorded on every target.
  const verdict = network.map((n) => {
    const phaseCategory = githubAllowance.allowedCategory(n); // github.com answered by the harness itself; the dynamic-URL lazy chunk
    return {
      ...n,
      ...(phaseCategory === null
        ? classifyUrl(n.url, { extensionId, fixtureOrigin }, n.targetType)
        : { allowed: true, category: phaseCategory }),
      control: CONTROL_URLS.has(n.url),
    };
  });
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
  // V2 / ADR-0002 analyzer network isolation: stricter scope (analyzer phases, every target except the service worker; not even the fixture).
  const analyzerNet = analyzerIsolation(verdict);
  report.analyzerNetworkIsolation = analyzerNet;
  fs.writeFileSync(path.join(OUT_DIR, "analyzer-network-isolation.json"), `${JSON.stringify(analyzerNet, null, 2)}\n`);
  assertion("analyzer-network-isolation", analyzerNet.verdict === "PASS", analyzerNet);
  report.informational.targets = (await cdp.send("Target.getTargets")).targetInfos.map((x) => ({
    type: x.type,
    url: x.url,
  }));
  report.informational.sessions = [...sessions.values()].map((s) => ({ type: s.type, url: s.url, domains: s.domains }));

  if (!TIER_A_CHILD && !PY_VERIFY) {
    await optionsJourneyRun();
    await tierAOnRun();
  }
}

/**
 * CIB-226: the options page in a real installed Chrome (its own browser and profile, so a restart cannot disturb this run). The child's rows
 * are copied in as `options-<id>`; `options-journey-ran` fails when the child did not finish, left no report, or skipped a planned row.
 */
async function optionsJourneyRun() {
  const childOut = path.join(OUT_DIR, "options-journey");
  const child = spawn(
    process.execPath,
    [path.join(path.dirname(fileURLToPath(import.meta.url)), "optionsJourneyRun.mjs")],
    {
      env: { ...process.env, OUT_DIR: childOut },
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  // SIGTERM first: the driver's handler ends its own Chrome; SIGKILL only if it does not leave.
  const term = setTimeout(() => child.kill("SIGTERM"), 180_000);
  const kill = setTimeout(() => child.kill("SIGKILL"), 190_000);
  const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c)));
  clearTimeout(term);
  clearTimeout(kill);
  let childReport = null;
  try {
    childReport = JSON.parse(fs.readFileSync(path.join(childOut, "report.json"), "utf8"));
  } catch {
    // judged below
  }
  const rows = childReport?.rows ?? [];
  for (const r of rows) assertion(`options-${r.id}`, r.result === "PASS", r.detail);
  const missing = OPTIONS_PLANNED.filter((id) => !rows.some((r) => r.id === id));
  assertion("options-journey-ran", code === 0 && childReport !== null && missing.length === 0, {
    exitCode: code,
    report: childReport !== null,
    missing,
    errors: childReport?.errors ?? null,
  });
}

/**
 * ADR-0016 section 6.2.3: browser index time of the ky-like fixture with and without the Tier A pass, through the production analysis path in
 * the real service worker and offscreen document. Informational only (a hosted Linux runner): never an assertion on a number.
 */
async function recordTierAIndexTime(swSession) {
  try {
    const t = await evalIn(
      swSession,
      `globalThis.__cbx.timeIndex(${JSON.stringify({ identity: { ...PARTIAL_IDENTITY, repoId: PARTIAL_IDENTITY.repoId + 1 }, runs: 7 })})`,
      { awaitPromise: true },
    );
    report.informational.tierAIndexTimeMs = {
      fixture:
        "ky-like (tests/support/tierAFixtures.ts: 4 source files, package extends, ./x.js imports, export * barrel)",
      withTierAPass: summarizeTimes(t.withPass),
      withoutTierAPass: summarizeTimes(t.withoutPass),
      withoutMeans: "input incomplete: the build gate is closed, so the per-hop pass is skipped for every file",
      warmUp: "one discarded analysis first",
      note: "wall time of the whole analysis in the service worker, offscreen round trip included; hosted Linux, informational; the live ky@3541888 build is NOT_RUN here (no network)",
    };
  } catch (e) {
    report.informational.tierAIndexTimeMs = { status: "NOT_RUN", reason: String(e).slice(0, 200) };
  }
}

/**
 * CIB-97: the whole verification again, in a child process, against a COPY of the build whose SERVE_PARTIAL_TIER_A literal is flipped ON.
 * The shipped build keeps the switch OFF, so the serving path is otherwise never exercised in a browser. The flip is the one literal
 * `servePartialTierA:!1}` that the bundler's define leaves in background.js (exactly one occurrence is required), the same bytes
 * `CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm build` produces; the child runs ghPhase with the Tier A expectations (TIER_A_ON).
 */
async function tierAOnRun() {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "cbx-tier-a-on-"));
  fs.cpSync(EXT_DIR, copy, { recursive: true });
  const bg = path.join(copy, "background.js");
  const src = fs.readFileSync(bg, "utf8");
  const OFF = "servePartialTierA:!1}";
  const count = src.split(OFF).length - 1;
  if (!assertion("tier-a-switch-literal-found-once-in-the-build", count === 1, { occurrences: count })) return;
  fs.writeFileSync(bg, src.replace(OFF, "servePartialTierA:!0}"));
  const childOut = path.join(OUT_DIR, "tier-a-on");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, CBX_TIER_A_CHILD: "1", EXT_DIR: copy, OUT_DIR: childOut, PROVENANCE_JSON: "" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c)));
  let childReport = null;
  try {
    childReport = JSON.parse(fs.readFileSync(path.join(childOut, "report.json"), "utf8"));
  } catch {
    // judged below
  }
  report.informational.tierAOnRun = {
    exitCode: code,
    verdict: childReport?.verdict ?? null,
    assertions: childReport?.assertions?.length ?? 0,
    failed: childReport?.failedAssertions ?? null,
    tierAAssertions: (childReport?.assertions ?? [])
      .filter((a) => a.id.startsWith("tier-a-"))
      .map((a) => `${a.result} ${a.id}`),
    evidence: "tier-a-on/report.json",
  };
  assertion(
    "tier-a-switch-on-run-passed",
    code === 0 &&
      childReport?.verdict === "PASS" &&
      (childReport?.assertions ?? []).filter((a) => a.id.startsWith("tier-a-") && a.result === "PASS").length >= 4,
    report.informational.tierAOnRun,
  );
}

let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(watchdog);
  report.finishedMs = now();
  try {
    flushPythonEvidence();
  } catch {
    // best effort: the report still says what ran
  }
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
    server.close();
  } catch {
    // best effort
  }
  // Only the browser this run started: SIGTERM, SIGKILL after a grace when it is still verifiably ours; then its temp profile goes.
  const reaped = chrome
    ? terminateOwn(chrome, { isOwn: chromeIsOwn, sleep }).catch((e) => console.error(`chrome cleanup: ${e.message}`))
    : Promise.resolve();
  reaped.finally(() => {
    removeOwnProfile(chromeProfile);
    setTimeout(() => process.exit(report.verdict === "PASS" ? 0 : 1), 500);
  });
}

run().then(
  () => finish(0),
  (e) => {
    assertion("harness-ran-to-completion", false, e.stack ?? String(e));
    finish(1);
  },
);
