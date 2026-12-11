import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  buildReport,
  classifyTarget,
  declaredHosts,
  evaluate,
  HOLD_POLL_MS,
  HOLD_SLACK_MS,
  judgeAnalysis,
  judgeDownload,
  judgeIdle,
  judgeLookup,
  judgeServerView,
  MIN_HOLD_POLL_MS,
  MIN_IDLE_MS,
  MONOTONIC_TOLERANCE_MS,
  makePhaseClock,
  NetRecorder,
  normalizeRequest,
  reportPasses,
  reportProblems,
} from "./netCapture.mjs";
import { CaptureSession } from "./netCaptureSession.mjs";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const ALLOWED = ["api.github.com", "codeload.github.com"];
const FETCHER = 'export const ALLOWED_HOSTS: readonly string[] = ["api.github.com", "codeload.github.com"];\n';
const MANIFEST = {
  content_security_policy: {
    extension_pages:
      "default-src 'none'; script-src 'self'; connect-src https://codeload.github.com https://api.github.com",
  },
  host_permissions: ["https://codeload.github.com/*"],
};

const req = (over = {}) => ({
  t: 1500,
  context: "service_worker",
  targetUrl: `chrome-extension://${EXT}/background.js`,
  method: "GET",
  type: "Fetch",
  scheme: "https:",
  host: "api.github.com",
  url: "https://api.github.com/repos/x/y",
  headerNames: ["accept"],
  local: false,
  ...over,
});
const server = (over = {}) => ({ t: 1500, host: "api.github.com", method: "GET", path: "/repos/x/y", ...over });

const idle = (over = {}) => ({
  name: "idle",
  plannedMs: MIN_IDLE_MS,
  startedAt: 0,
  endedAt: MIN_IDLE_MS,
  requests: [],
  serverRequests: [],
  ...over,
});
const lookup = (over = {}) => ({
  name: "lookup",
  plannedMs: 4000,
  startedAt: 70_000,
  endedAt: 74_000,
  lookup: { replyReceived: true },
  requests: [req({ t: 71_000 })],
  serverRequests: [server({ t: 71_000 })],
  ...over,
});
const analysis = (over = {}) => ({
  name: "analysis",
  plannedMs: 9000,
  startedAt: 80_000,
  endedAt: 89_000,
  analysis: { status: "complete", cached: true, storeEntries: 1, offscreenBefore: 0, offscreenDuring: 1 },
  requests: [],
  serverRequests: [],
  ...over,
});
const TARBALL = "/o/r/tar.gz/0123456789abcdef0123456789abcdef01234567";
const download = (over = {}) => ({
  name: "download",
  plannedMs: 9000,
  startedAt: 100_000,
  endedAt: 109_000,
  download: { started: true, terminal: "complete", offscreenBefore: 0 },
  requests: [
    req({ t: 101_000, host: "codeload.github.com", url: `https://codeload.github.com${TARBALL}`, type: "Fetch" }),
  ],
  serverRequests: [server({ t: 101_000, host: "codeload.github.com", path: TARBALL })],
  ...over,
});
const attachRec = (over = {}) => ({
  targetId: "T-off",
  context: "offscreen",
  type: "other",
  url: `chrome-extension://${EXT}/offscreen.html`,
  attachMode: "paused-before-resume",
  attachedAt: 79_000,
  networkEnabledAt: 79_001,
  resumedAt: 79_002,
  ...over,
});
const attachRecDl = (over = {}) =>
  attachRec({ targetId: "T-off-dl", attachedAt: 100_500, networkEnabledAt: 100_501, resumedAt: 100_502, ...over });
const SETUP = {
  enabledContexts: ["offscreen", "page", "service_worker"],
  observedContexts: ["offscreen", "page", "service_worker"],
  attach: [attachRec(), attachRecDl()],
  pageNavigationSeen: true,
};
// Most tests below vary one of the first three phases: an array of exactly idle, lookup, analysis gets the clean download phase appended.
const withDownload = (phases) =>
  phases.length === 3 && phases.map((p) => p.name).join() === "idle,lookup,analysis" ? [...phases, download()] : phases;
const report = ({ phases = [idle(), lookup(), analysis()], ...over } = {}) =>
  buildReport({
    build: {},
    params: {},
    env: {},
    phases: withDownload(phases),
    setup: SETUP,
    allowedHosts: ALLOWED,
    hostProblems: [],
    captureErrors: [],
    startedAt: "a",
    finishedAt: "b",
    ...over,
  });
const kinds = (vs) => vs.map((x) => x.kind).sort();

test("a clean idle + lookup + analysis run is complete with zero violations and passes the done-check", () => {
  const r = report();
  assert.equal(r.outcome, "complete");
  assert.deepEqual(r.violations, []);
  assert.deepEqual(reportProblems(r), []);
  assert.equal(reportPasses(r), true);
});

test("classifyTarget: service worker, offscreen, analyzer worker, extension page, tab, foreign", () => {
  const u = (p) => `chrome-extension://${EXT}/${p}`;
  assert.equal(classifyTarget({ type: "service_worker", url: u("background.js") }, EXT), "service_worker");
  assert.equal(classifyTarget({ type: "page", url: u("offscreen.html") }, EXT), "offscreen");
  assert.equal(classifyTarget({ type: "background_page", url: u("offscreen.html?x=1") }, EXT), "offscreen");
  assert.equal(classifyTarget({ type: "worker", url: u("pyWorker.js") }, EXT), "analyzer_worker");
  assert.equal(classifyTarget({ type: "page", url: u("options.html") }, EXT), "extension_page");
  assert.equal(classifyTarget({ type: "page", url: "https://github.com/x/y" }, EXT), "page");
  assert.equal(classifyTarget({ type: "service_worker", url: "https://example.test/sw.js" }, EXT), "other");
  assert.equal(
    classifyTarget({ type: "page", url: "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/a.html" }, EXT),
    "page",
  );
  // unknown extension id: nothing is an extension context
  assert.equal(classifyTarget({ type: "page", url: u("offscreen.html") }, null), "page");
});

test("normalizeRequest keeps header names (lowercased, unique), never values, and marks only own local URLs local", () => {
  const raw = {
    t: 1,
    url: "https://API.github.com/a?token=SECRET#h",
    method: "GET",
    type: "Fetch",
    headerNames: ["Authorization", "authorization", "Accept"],
  };
  const n = normalizeRequest(raw, { type: "service_worker", url: `chrome-extension://${EXT}/background.js` }, EXT);
  assert.equal(n.host, "api.github.com");
  assert.equal(n.url, "https://api.github.com/a");
  assert.ok(!JSON.stringify(n).includes("SECRET"));
  assert.deepEqual(n.headerNames, ["accept", "authorization"]);
  assert.equal(n.local, false);
  assert.equal(normalizeRequest({ url: "data:text/plain,hi" }, undefined, EXT).local, true);
  assert.equal(normalizeRequest({ url: `chrome-extension://${EXT}/lazy.js` }, undefined, EXT).local, true);
  assert.equal(
    normalizeRequest({ url: "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/x.js" }, undefined, EXT).local,
    false,
  );
  assert.equal(normalizeRequest({ url: "not a url" }, undefined, EXT).local, false);
  assert.equal(normalizeRequest({ url: "https://github.com/" }, undefined, EXT).context, "unknown");
});

test("NetRecorder joins ExtraInfo headers before or after requestWillBeSent and attributes by session", () => {
  const rec = new NetRecorder({ now: () => 7 });
  rec.setExtensionId(EXT);
  rec.registerSession("S1", { type: "service_worker", url: `chrome-extension://${EXT}/background.js` });
  rec.onEvent({
    method: "Network.requestWillBeSentExtraInfo",
    sessionId: "S1",
    params: { requestId: "r0", headers: { Cookie: "c" } },
  });
  rec.onEvent({
    method: "Network.requestWillBeSent",
    sessionId: "S1",
    params: {
      requestId: "r0",
      type: "Fetch",
      request: { url: "https://api.github.com/x", method: "GET", headers: { Accept: "a" } },
    },
  });
  rec.onEvent({
    method: "Network.requestWillBeSent",
    sessionId: "S1",
    params: {
      requestId: "r1",
      type: "Fetch",
      request: { url: "https://api.github.com/y", method: "GET", headers: {} },
    },
  });
  rec.onEvent({
    method: "Network.requestWillBeSentExtraInfo",
    sessionId: "S1",
    params: { requestId: "r1", headers: { Authorization: "Bearer z" } },
  });
  rec.onEvent({
    method: "Network.requestWillBeSent",
    sessionId: "UNREGISTERED",
    params: { requestId: "r2", type: "Fetch", request: { url: "https://github.com/", method: "GET", headers: {} } },
  });
  rec.onEvent({
    method: "Network.webSocketCreated",
    sessionId: "S1",
    params: { requestId: "w", url: "wss://evil.test/s" },
  });
  const [a, b, c, w] = rec.requests();
  assert.deepEqual(a.headerNames, ["accept", "cookie"]);
  assert.deepEqual(b.headerNames, ["authorization"]);
  assert.equal(a.context, "service_worker");
  assert.equal(c.context, "unknown");
  assert.equal(w.type, "WebSocket");
  assert.equal(a.t, 7);
  assert.ok(!JSON.stringify(rec.requests()).includes("Bearer"));
});

test("declaredHosts reads ALLOWED_HOSTS from the fetcher and cross-checks the built manifest", () => {
  assert.deepEqual(declaredHosts({ fetcherSource: FETCHER, manifest: MANIFEST }), { allowed: ALLOWED, problems: [] });
  const noArr = declaredHosts({ fetcherSource: "export const X = 1;", manifest: MANIFEST });
  assert.deepEqual(noArr.allowed, []);
  assert.ok(noArr.problems.some((p) => /not found or empty/.test(p)));
  const extraCsp = declaredHosts({
    fetcherSource: FETCHER,
    manifest: {
      ...MANIFEST,
      content_security_policy: {
        extension_pages: "connect-src https://codeload.github.com https://api.github.com https://evil.test",
      },
    },
  });
  assert.ok(extraCsp.problems.some((p) => /connect-src/.test(p)));
  const extraPerm = declaredHosts({
    fetcherSource: FETCHER,
    manifest: { ...MANIFEST, host_permissions: ["https://codeload.github.com/*", "https://evil.test/*"] },
  });
  assert.ok(extraPerm.problems.some((p) => /host_permissions/.test(p)));
  const noCsp = declaredHosts({ fetcherSource: FETCHER, manifest: { host_permissions: [] } });
  assert.ok(noCsp.problems.some((p) => /connect-src/.test(p)));
});

// ---- seeded violations: each judge must catch its own ---------------------------------------------------------------------------------

test("lookup judge: a request to a non-allowlisted host is a violation, and the host match is exact (no suffix or prefix match)", () => {
  for (const host of [
    "evil.test",
    "github.com",
    "api.github.com.evil.test",
    "evilcodeload.github.com",
    "raw.githubusercontent.com",
  ]) {
    const vs = judgeLookup(
      lookup({ requests: [req({ host, url: `https://${host}/x` })], serverRequests: [] }),
      ALLOWED,
    );
    assert.deepEqual(kinds(vs), ["host-not-allowlisted"], host);
  }
  assert.deepEqual(judgeLookup(lookup(), ALLOWED), []);
});

test("lookup judge: an Authorization, Cookie or Proxy-Authorization header is a violation; other headers are not", () => {
  for (const h of ["authorization", "cookie", "proxy-authorization"]) {
    const vs = judgeLookup(lookup({ requests: [req({ headerNames: ["accept", h] })] }), ALLOWED);
    assert.deepEqual(kinds(vs), ["credential-header"], h);
    assert.equal(vs[0].header, h);
  }
  assert.deepEqual(
    judgeLookup(
      lookup({ requests: [req({ headerNames: ["accept", "x-github-api-version", "user-agent"] })] }),
      ALLOWED,
    ),
    [],
  );
});

test("lookup judge: any request from the offscreen or analyzer worker context is a violation, even to an allowed host", () => {
  for (const context of ["offscreen", "analyzer_worker"]) {
    const vs = judgeLookup(lookup({ requests: [req(), req({ context })] }), ALLOWED);
    assert.deepEqual(kinds(vs), ["analyzer-request"], context);
  }
});

test("lookup judge: an unattributed request, a non-https scheme and a server-side request to another host are violations", () => {
  assert.deepEqual(kinds(judgeLookup(lookup({ requests: [req({ context: "unknown" })] }), ALLOWED)), [
    "unattributed-request",
  ]);
  assert.deepEqual(kinds(judgeLookup(lookup({ requests: [req({ scheme: "http:" })] }), ALLOWED)), ["insecure-scheme"]);
  assert.deepEqual(kinds(judgeLookup(lookup({ serverRequests: [server({ host: "evil.test" })] }), ALLOWED)), [
    "capture-server-disagreement",
    "server-host-not-allowlisted",
  ]);
  // a local (data:) request is not a network request
  assert.deepEqual(
    judgeLookup(lookup({ requests: [req({ local: true, host: "", scheme: "data:" })], serverRequests: [] }), ALLOWED),
    [],
  );
});

test("idle judge: any request in the idle window is a violation, whichever context and host, and an offscreen request is also named", () => {
  assert.deepEqual(judgeIdle(idle()), []);
  const sw = judgeIdle(idle({ requests: [req({ t: 5000 })] }));
  assert.deepEqual(kinds(sw), ["idle-request"]);
  const off = judgeIdle(idle({ requests: [req({ t: 5000, context: "offscreen" })] }));
  assert.deepEqual(kinds(off), ["analyzer-request", "idle-request"]);
  const page = judgeIdle(idle({ requests: [req({ t: 5000, context: "page", host: "github.com" })] }));
  assert.deepEqual(kinds(page), ["idle-request"]);
  assert.deepEqual(kinds(judgeIdle(idle({ serverRequests: [server({ t: 5000 })] }))), ["idle-server-request"]);
  assert.deepEqual(judgeIdle(idle({ requests: [req({ local: true })] })), []);
});

test("a request during the 60 s idle window makes the report carry the violation and fail the done-check, yet the run stays complete", () => {
  const r = report({ phases: [idle({ requests: [req({ t: 30_000 })] }), lookup(), analysis()] });
  assert.equal(r.outcome, "complete");
  assert.deepEqual(kinds(r.violations), ["idle-request"]);
  assert.equal(reportPasses(r), false);
});

// ---- outcome: complete only when every planned phase ran and was exercised -------------------------------------------------------------

test("a missing phase makes the report incomplete", () => {
  for (const phases of [[idle()], [lookup()], [], [idle(), lookup()], [idle(), analysis()], [lookup(), analysis()]]) {
    const r = report({ phases });
    assert.equal(r.outcome, "incomplete");
    assert.ok(r.incompleteReasons.some((x) => /missing/.test(x)));
    assert.equal(reportPasses(r), false);
  }
});

test("a duplicate or unknown phase makes the report incomplete", () => {
  assert.equal(report({ phases: [idle(), lookup(), analysis(), idle()] }).outcome, "incomplete");
  assert.equal(report({ phases: [idle(), lookup(), analysis(), { ...idle(), name: "extra" }] }).outcome, "incomplete");
});

test("an idle phase shorter than 60 s, or planned shorter than 60 s, is not in phase", () => {
  assert.equal(report({ phases: [idle({ endedAt: MIN_IDLE_MS - 1 }), lookup(), analysis()] }).outcome, "incomplete");
  assert.equal(
    report({ phases: [idle({ plannedMs: 1000, endedAt: 1000 }), lookup(), analysis()] }).outcome,
    "incomplete",
  );
  assert.equal(report({ phases: [idle({ startedAt: 10, endedAt: 5 }), lookup(), analysis()] }).outcome, "incomplete");
});

test("a lookup without a reply, or without any allowlisted service-worker request (a vacuous capture), is not in phase", () => {
  assert.equal(
    report({ phases: [idle(), lookup({ lookup: { replyReceived: false } }), analysis()] }).outcome,
    "incomplete",
  );
  assert.equal(report({ phases: [idle(), lookup({ requests: [] }), analysis()] }).outcome, "incomplete");
  assert.equal(
    report({ phases: [idle(), lookup({ requests: [req({ t: 71_000, context: "page" })] }), analysis()] }).outcome,
    "incomplete",
  );
  assert.equal(
    report({ phases: [idle(), lookup({ requests: [req({ t: 71_000, host: "evil.test" })] }), analysis()] }).outcome,
    "incomplete",
  );
});

test("capture blind spots make the report incomplete: no service-worker Network, no canary, a capture error, no declared hosts, host problems", () => {
  assert.equal(report({ setup: { ...SETUP, enabledContexts: ["page"] } }).outcome, "incomplete");
  assert.equal(report({ setup: { ...SETUP, pageNavigationSeen: false } }).outcome, "incomplete");
  assert.equal(report({ captureErrors: ["page: boom"] }).outcome, "incomplete");
  assert.equal(report({ allowedHosts: [] }).outcome, "incomplete");
  assert.equal(report({ hostProblems: ["CSP differs"] }).outcome, "incomplete");
});

test("a request stamped outside its phase window makes the phase not in phase", () => {
  assert.equal(
    report({
      phases: [idle({ requests: [] }), lookup({ requests: [req({ t: 71_000 }), req({ t: 99_000 })] }), analysis()],
    }).outcome,
    "incomplete",
  );
});

// ---- hand-edited reports -----------------------------------------------------------------------------------------------------------

test("a hand-edited report is caught: outcome flipped to complete, violations emptied, a phase deleted, a request deleted", () => {
  const bad = report({ phases: [idle({ requests: [req({ t: 30_000 })] }), lookup(), analysis()] });
  const emptied = { ...bad, violations: [] };
  assert.ok(reportProblems(emptied).some((x) => /stored violations/.test(x)));
  assert.equal(reportPasses(emptied), false);

  const missing = report({ phases: [idle(), lookup()] });
  assert.equal(missing.outcome, "incomplete");
  const flipped = { ...missing, outcome: "complete" };
  assert.ok(reportProblems(flipped).some((x) => /stored outcome complete/.test(x)));
  assert.equal(reportPasses(flipped), false);

  const dropPhase = structuredClone(report());
  dropPhase.evidence.phases = dropPhase.evidence.phases.slice(0, 1);
  assert.ok(reportProblems(dropPhase).some((x) => /digest/.test(x)));

  const dropRequest = structuredClone(bad);
  dropRequest.evidence.phases[0].requests = [];
  dropRequest.violations = [];
  assert.ok(reportProblems(dropRequest).some((x) => /digest/.test(x)));
  assert.equal(reportPasses(dropRequest), false);

  assert.ok(reportProblems(null).length > 0);
  assert.ok(reportProblems({ schema: 1, kind: "netCapture", outcome: "complete" }).some((x) => /evidence/.test(x)));
  assert.ok(reportProblems({ ...report(), kind: "cancelLoad" }).some((x) => /kind/.test(x)));
  assert.ok(reportProblems({ ...report(), outcome: "done" }).some((x) => /outcome must be/.test(x)));
});

test("evaluate is derived from evidence alone", () => {
  const e = report().evidence;
  assert.equal(evaluate(e).outcome, "complete");
  assert.equal(evaluate({ ...e, captureErrors: ["x"] }).outcome, "incomplete");
});

// ---- the CDP attach flow, with a fake cdp ------------------------------------------------------------------------------------------

function fakeCdp({ existing = [] } = {}) {
  const sent = [];
  const cdp = {
    onEvent: () => {},
    sent,
    async send(method, params = {}, sessionId) {
      sent.push({ method, sessionId, params });
      if (method === "Target.getTargets") return { targetInfos: existing };
      if (method === "Target.attachToTarget") return { sessionId: `S-${params.targetId}` };
      if (method === "Network.enable" && cdp.failNetwork?.(sessionId)) throw new Error("Network.enable: denied");
      return {};
    },
  };
  return cdp;
}
const sw = { targetId: "T-sw", type: "service_worker", url: `chrome-extension://${EXT}/background.js` };
const tab = { targetId: "T-tab", type: "page", url: "about:blank" };

test("CaptureSession: enables Network on an auto-attached target BEFORE resuming it, once per target, and routes events to the recorder", async () => {
  const cdp = fakeCdp({ existing: [sw, tab] });
  const recorder = new NetRecorder({ now: () => 1 });
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  const starting = s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-sw", targetInfo: sw, waitingForDebugger: true },
  });
  await starting;
  await s.settle();
  const order = cdp.sent.filter((c) => c.sessionId === "S-sw").map((c) => c.method);
  assert.ok(
    order.indexOf("Network.enable") >= 0 &&
      order.indexOf("Network.enable") < order.indexOf("Runtime.runIfWaitingForDebugger"),
    order.join(),
  );
  assert.equal(
    cdp.sent.filter((c) => c.method === "Target.attachToTarget" && c.params.targetId === "T-sw").length,
    0,
    "no second attach of an auto-attached target",
  );
  assert.equal(cdp.sent.filter((c) => c.method === "Target.attachToTarget" && c.params.targetId === "T-tab").length, 1);
  assert.deepEqual(s.enabledContexts(), ["page", "service_worker"]);
  cdp.onEvent({
    method: "Network.requestWillBeSent",
    sessionId: "S-sw",
    params: { requestId: "1", type: "Fetch", request: { url: "https://api.github.com/x", method: "GET", headers: {} } },
  });
  assert.equal(recorder.requests()[0].context, "service_worker");
  assert.equal(s.sessionFor.get("T-sw"), "S-sw");
  assert.deepEqual(s.errors, []);
});

test("CaptureSession: a Network.enable failure is a capture error and that context is not reported as enabled; a closed target is not an error", async () => {
  const cdp = fakeCdp({ existing: [sw] });
  cdp.failNetwork = () => true;
  const s = new CaptureSession({ cdp, recorder: new NetRecorder() });
  await s.start();
  assert.equal(s.errors.length, 1);
  assert.deepEqual(s.enabledContexts(), []);

  const gone = fakeCdp({ existing: [tab] });
  const orig = gone.send;
  gone.send = async (m, p, sid) => {
    if (m === "Network.enable") throw new Error("Target closed");
    return orig(m, p, sid);
  };
  const g = new CaptureSession({ cdp: gone, recorder: new NetRecorder() });
  await g.start();
  assert.deepEqual(g.errors, []);
});

test("CaptureSession: a child worker attached from a page session is captured as its own context", async () => {
  const cdp = fakeCdp();
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    sessionId: "S-off",
    params: {
      sessionId: "S-w",
      targetInfo: { targetId: "T-w", type: "worker", url: `chrome-extension://${EXT}/pyWorker.js` },
      waitingForDebugger: true,
    },
  });
  await s.settle();
  assert.deepEqual(s.enabledContexts(), ["analyzer_worker"]);
  assert.ok(cdp.sent.some((c) => c.method === "Runtime.runIfWaitingForDebugger" && c.sessionId === "S-w"));
});

test("CaptureSession: an attach event for a target the sweep already attached does not enable it twice", async () => {
  const cdp = fakeCdp({ existing: [tab] });
  const s = new CaptureSession({ cdp, recorder: new NetRecorder() });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-dup", targetInfo: tab, waitingForDebugger: false },
  });
  await s.settle();
  assert.equal(cdp.sent.filter((c) => c.method === "Network.enable").length, 1);
});

// ---- the analysis phase (offscreen / analyzer context observed and silent) -----------------------------------------------------------

test("analysis judge: a clean analysis with no request at all is not a violation", () => {
  assert.deepEqual(judgeAnalysis(analysis(), ALLOWED), []);
  assert.equal(report().outcome, "complete");
});

test("analysis judge: any non-local request from the offscreen or analyzer worker context is a violation, even to an allowed host", () => {
  for (const context of ["offscreen", "analyzer_worker"]) {
    const vs = judgeAnalysis(analysis({ requests: [req({ t: 81_000, context })] }), ALLOWED);
    assert.deepEqual(kinds(vs), ["analyzer-request"], context);
    const targetId = context === "offscreen" ? "T-off" : "T-w";
    const r = report({
      phases: [idle(), lookup(), analysis({ requests: [req({ t: 81_000, context, targetId })] })],
      setup: {
        ...SETUP,
        enabledContexts: [...SETUP.enabledContexts, context],
        observedContexts: [...SETUP.observedContexts, context],
        attach: [attachRec(), attachRecDl(), attachRec({ targetId: "T-w", context: "analyzer_worker" })],
      },
    });
    assert.equal(r.outcome, "complete", r.incompleteReasons.join("|"));
    assert.equal(reportPasses(r), false);
  }
  // the offscreen document loading its own page is local, not a request
  assert.deepEqual(
    judgeAnalysis(
      analysis({ requests: [req({ t: 81_000, context: "offscreen", local: true, scheme: "chrome-extension:" })] }),
      ALLOWED,
    ),
    [],
  );
});

test("analysis judge: a non-allowlisted host, a non-https scheme and a server-side request to another host are violations in any context", () => {
  for (const context of ["service_worker", "page", "extension_page"]) {
    const vs = judgeAnalysis(
      analysis({ requests: [req({ t: 81_000, context, host: "evil.test", url: "https://evil.test/x" })] }),
      ALLOWED,
    );
    assert.deepEqual(kinds(vs), ["host-not-allowlisted"], context);
  }
  assert.deepEqual(kinds(judgeAnalysis(analysis({ requests: [req({ t: 81_000, scheme: "http:" })] }), ALLOWED)), [
    "insecure-scheme",
  ]);
  assert.deepEqual(
    kinds(
      judgeAnalysis(
        analysis({ requests: [req({ t: 81_000 })], serverRequests: [server({ t: 81_000, host: "evil.test" })] }),
        ALLOWED,
      ),
    ),
    ["capture-server-disagreement", "server-host-not-allowlisted"],
  );
});

test("analysis judge: Authorization, Cookie and Proxy-Authorization headers are violations", () => {
  for (const h of ["authorization", "cookie", "proxy-authorization"]) {
    const vs = judgeAnalysis(analysis({ requests: [req({ t: 81_000, headerNames: ["accept", h] })] }), ALLOWED);
    assert.deepEqual(kinds(vs), ["credential-header"], h);
  }
});

test("analysis judge: the loopback server saw a request the capture never saw (the two views disagree) is a violation", () => {
  assert.deepEqual(kinds(judgeAnalysis(analysis({ serverRequests: [server({ t: 81_000 })] }), ALLOWED)), [
    "capture-server-disagreement",
  ]);
  assert.deepEqual(
    judgeAnalysis(analysis({ requests: [req({ t: 81_000 })], serverRequests: [server({ t: 81_000 })] }), ALLOWED),
    [],
  );
});

test("a missing offscreen attach makes the analysis phase incomplete, never a pass", () => {
  for (const enabledContexts of [["page", "service_worker"], ["service_worker"], []]) {
    // never observed at all, and (second view) observed but never enabled
    for (const observedContexts of [enabledContexts, [...enabledContexts, "offscreen"]]) {
      const o = report({ setup: { ...SETUP, enabledContexts, observedContexts } });
      assert.equal(o.outcome, "incomplete", enabledContexts.join());
      assert.equal(reportPasses(o), false);
    }
    const r = report({ setup: { ...SETUP, enabledContexts, observedContexts: enabledContexts } });
    assert.equal(r.outcome, "incomplete", enabledContexts.join());
    assert.equal(reportPasses(r), false);
  }
  const r = report({
    setup: { ...SETUP, enabledContexts: ["page", "service_worker"], observedContexts: ["page", "service_worker"] },
  });
  assert.ok(r.incompleteReasons.some((x) => /analysis: .*offscreen/.test(x)));
});

test("an analyzer worker that was observed but never Network-enabled makes the analysis phase incomplete; an enabled one passes", () => {
  const unenabled = report({ setup: { ...SETUP, observedContexts: [...SETUP.observedContexts, "analyzer_worker"] } });
  assert.equal(unenabled.outcome, "incomplete");
  const enabled = report({
    setup: {
      ...SETUP,
      enabledContexts: [...SETUP.enabledContexts, "analyzer_worker"],
      observedContexts: [...SETUP.observedContexts, "analyzer_worker"],
      attach: [attachRec(), attachRecDl(), attachRec({ targetId: "T-w", context: "analyzer_worker" })],
    },
  });
  assert.equal(enabled.outcome, "complete");
  assert.equal(
    report({ setup: { ...SETUP, observedContexts: [...SETUP.observedContexts, "offscreen"] } }).outcome,
    "complete",
  );
});

test("an analysis that did not complete, was not cached, left another store entry, or did not create the offscreen document is not in phase", () => {
  const base = { status: "complete", cached: true, storeEntries: 1, offscreenBefore: 0, offscreenDuring: 1 };
  for (const bad of [
    { status: "failed" },
    { status: undefined },
    { cached: false },
    { storeEntries: 0 },
    { storeEntries: 2 },
    { offscreenBefore: 1 },
    { offscreenDuring: 0 },
  ]) {
    const r = report({ phases: [idle(), lookup(), analysis({ analysis: { ...base, ...bad } })] });
    assert.equal(r.outcome, "incomplete", JSON.stringify(bad));
  }
  assert.equal(report({ phases: [idle(), lookup(), analysis({ analysis: null })] }).outcome, "incomplete");
});

test("an empty capture (nothing enabled, nothing seen, no analysis reply) is incomplete and never passes", () => {
  const r = report({
    phases: [idle(), lookup({ requests: [] }), analysis({ analysis: null })],
    setup: { enabledContexts: [], observedContexts: [], pageNavigationSeen: false },
  });
  assert.equal(r.outcome, "incomplete");
  assert.equal(reportPasses(r), false);
  assert.equal(reportPasses(report({ phases: [] })), false);
});

test("an analysis request stamped outside its window makes the phase not in phase", () => {
  assert.equal(
    report({ phases: [idle(), lookup(), analysis({ requests: [req({ t: 95_000 })] })] }).outcome,
    "incomplete",
  );
});

test("a forged report is caught: analysis violation deleted, offscreen attach forged into the setup, analysis phase dropped, digest swapped", () => {
  const bad = report({
    phases: [idle(), lookup(), analysis({ requests: [req({ t: 81_000, context: "offscreen" })] })],
  });
  assert.equal(bad.violations.length, 1);
  const emptied = structuredClone(bad);
  emptied.violations = [];
  assert.ok(reportProblems(emptied).some((x) => /stored violations/.test(x)));
  assert.equal(reportPasses(emptied), false);

  const dropRequest = structuredClone(bad);
  dropRequest.evidence.phases[2].requests = [];
  dropRequest.violations = [];
  assert.ok(reportProblems(dropRequest).some((x) => /digest/.test(x)));

  const unattached = report({ setup: { ...SETUP, enabledContexts: ["page", "service_worker"] } });
  const forgedSetup = structuredClone(unattached);
  forgedSetup.evidence.setup.enabledContexts.push("offscreen");
  forgedSetup.outcome = "complete";
  forgedSetup.incompleteReasons = [];
  assert.equal(reportPasses(forgedSetup), false);

  const dropPhase = structuredClone(report());
  dropPhase.evidence.phases = dropPhase.evidence.phases.slice(0, 2);
  dropPhase.digest = "0".repeat(64);
  assert.equal(reportPasses(dropPhase), false);
  assert.ok(reportProblems(dropPhase).some((x) => /digest/.test(x)));

  const forgedDigest = structuredClone(bad);
  forgedDigest.evidence.phases[2].requests = [];
  forgedDigest.violations = [];
  forgedDigest.outcome = "complete";
  assert.equal(reportPasses(forgedDigest), false);
});

// ---- phase order and the per-request server view (review of #558) -----------------------------------------------------------------

test("phases must run in the planned order: every other permutation is incomplete and never passes", () => {
  const I = idle();
  const L = lookup();
  const A = analysis();
  const D = download();
  const permutations = (xs) =>
    xs.length <= 1
      ? [xs]
      : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
  const all = permutations([I, L, A, D]);
  assert.equal(all.length, 24);
  for (const phases of all) {
    const planned = phases.every((p, i) => p === [I, L, A, D][i]);
    const r = report({ phases });
    if (planned) {
      assert.equal(reportPasses(r), true, r.incompleteReasons.join("|"));
      continue;
    }
    assert.equal(r.outcome, "incomplete", phases.map((p) => p.name).join());
    assert.ok(r.incompleteReasons.some((x) => /planned order/.test(x)));
    assert.equal(reportPasses(r), false);
  }
});

test("overlapping or non-increasing phase windows are incomplete", () => {
  const overlapLookup = lookup({ startedAt: 59_000, requests: [req({ t: 71_000 })] });
  assert.equal(report({ phases: [idle(), overlapLookup, analysis()] }).outcome, "incomplete");
  const touching = lookup({ startedAt: MIN_IDLE_MS });
  assert.equal(report({ phases: [idle(), touching, analysis()] }).outcome, "incomplete");
  const overlapAnalysis = analysis({ startedAt: 73_000 });
  assert.equal(report({ phases: [idle(), lookup(), overlapAnalysis] }).outcome, "incomplete");
  const r = report({ phases: [idle(), overlapLookup, analysis()] });
  assert.ok(r.incompleteReasons.some((x) => /overlap/.test(x)));
});

test("a forged report with phases reordered after the run is caught", () => {
  const forged = structuredClone(report());
  forged.evidence.phases = [forged.evidence.phases[1], forged.evidence.phases[0], forged.evidence.phases[2]];
  assert.equal(reportPasses(forged), false);
  assert.ok(reportProblems(forged).length > 0);
});

test("server view: one captured request and two server-logged requests is a violation (one is unmatched)", () => {
  const ph = analysis({
    requests: [req({ t: 81_000 })],
    serverRequests: [server({ t: 81_000 }), server({ t: 82_000, path: "/repos/x/z" })],
  });
  const vs = judgeServerView(ph);
  assert.deepEqual(kinds(vs), ["capture-server-disagreement"]);
  assert.equal(vs[0].path, "/repos/x/z");
  assert.deepEqual(kinds(judgeAnalysis(ph, ALLOWED)), ["capture-server-disagreement"]);
  // the same path twice on the server but captured once is also unmatched (one-to-one)
  const twice = analysis({
    requests: [req({ t: 81_000 })],
    serverRequests: [server({ t: 81_000 }), server({ t: 82_000 })],
  });
  assert.equal(judgeServerView(twice).length, 1);
});

test("server view: method, host, path and the phase window must agree; a CORS preflight matches a captured request of the same host and path", () => {
  const mk = (srv) => judgeServerView(analysis({ requests: [req({ t: 81_000 })], serverRequests: [srv] }));
  assert.deepEqual(mk(server({ t: 81_000 })), []);
  assert.equal(mk(server({ t: 81_000, method: "POST" })).length, 1);
  assert.equal(mk(server({ t: 81_000, host: "codeload.github.com" })).length, 1);
  assert.equal(mk(server({ t: 81_000, path: "/other" })).length, 1);
  assert.equal(mk(server({ t: 95_000 })).length, 1);
  assert.deepEqual(mk(server({ t: 81_000, method: "OPTIONS" })), []);
  assert.equal(mk(server({ t: 81_000, method: "OPTIONS", path: "/other" })).length, 1);
});

test("server view: a captured request with no server entry is not flagged as capture-blind, it is judged by the existing rules", () => {
  const ok = analysis({ requests: [req({ t: 81_000 })], serverRequests: [] });
  assert.deepEqual(judgeAnalysis(ok, ALLOWED), []);
  const bad = analysis({ requests: [req({ t: 81_000, host: "evil.test", url: "https://evil.test/x" })] });
  assert.deepEqual(kinds(judgeAnalysis(bad, ALLOWED)), ["host-not-allowlisted"]);
});

test("server view applies to the lookup phase too", () => {
  const ph = lookup({ serverRequests: [server({ t: 71_000 }), server({ t: 72_000, path: "/z" })] });
  assert.deepEqual(kinds(judgeLookup(ph, ALLOWED)), ["capture-server-disagreement"]);
});

test("server view: one captured request excuses at most ONE CORS preflight; a second OPTIONS to the same path is a disagreement", () => {
  const one = analysis({ requests: [req({ t: 81_000 })], serverRequests: [server({ t: 81_000, method: "OPTIONS" })] });
  assert.deepEqual(judgeServerView(one), []);
  const two = analysis({
    requests: [req({ t: 81_000 })],
    serverRequests: [server({ t: 81_000, method: "OPTIONS" }), server({ t: 81_001, method: "OPTIONS" })],
  });
  const vs = judgeServerView(two);
  assert.equal(vs.length, 1);
  assert.equal(vs[0].method, "OPTIONS");
  // two captured requests excuse two preflights
  const pair = analysis({
    requests: [req({ t: 81_000 }), req({ t: 81_002 })],
    serverRequests: [server({ t: 81_000, method: "OPTIONS" }), server({ t: 81_001, method: "OPTIONS" })],
  });
  assert.deepEqual(judgeServerView(pair), []);
});

test("server view: the window lower bound is enforced (a server request a millisecond before the phase started is a disagreement)", () => {
  const mk = (t) => judgeServerView(analysis({ requests: [req({ t: 81_000 })], serverRequests: [server({ t })] }));
  assert.equal(mk(79_999).length, 1);
  assert.equal(mk(80_000).length, 0, "the window start itself is inside the window");
});

test("timestamps must be numbers: a string boundary, request time or planned window is never in phase and never complete", () => {
  for (const bad of [
    { lookup: lookup({ startedAt: "70000" }) },
    { lookup: lookup({ endedAt: "74000" }) },
    { lookup: lookup({ requests: [req({ t: "71000" })] }) },
    { analysis: analysis({ startedAt: Number.NaN }) },
    { idle: idle({ plannedMs: String(MIN_IDLE_MS) }) },
  ]) {
    const r = report({ phases: [bad.idle ?? idle(), bad.lookup ?? lookup(), bad.analysis ?? analysis()] });
    assert.equal(r.outcome, "incomplete", JSON.stringify(Object.keys(bad)));
    assert.equal(reportPasses(r), false);
  }
  // each guard fires on its own: the boundary string is named by the window check AND by the overlap check
  const strBoundary = report({ phases: [idle(), lookup({ startedAt: "70000" }), analysis()] });
  assert.ok(strBoundary.incompleteReasons.some((x) => /valid start and end/.test(x)));
  assert.ok(strBoundary.incompleteReasons.some((x) => /overlap/.test(x)));
  const strServer = judgeServerView(
    analysis({ requests: [req({ t: 81_000 })], serverRequests: [server({ t: "81000" })] }),
  );
  assert.deepEqual(kinds(strServer), ["capture-server-disagreement"]);
  // lexicographic trap: "9" < "10" is false for strings, and "10" > "9" must not pass as a numeric increase either
  const trap = report({ phases: [idle({ endedAt: "9" }), lookup({ startedAt: "10" }), analysis()] });
  assert.equal(trap.outcome, "incomplete");
  assert.ok(trap.incompleteReasons.some((x) => /overlap|valid start/.test(x)));
});

test("phase clock: equal-millisecond Date.now() readings still give strictly increasing, gapped phase windows that pass the strict judge", async () => {
  const slept = [];
  const frozen = makePhaseClock({
    now: () => 1_700_000_000_000,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  const a = frozen.stamp();
  const b = frozen.stamp();
  assert.ok(b > a);
  const idleStart = frozen.stamp();
  const first = await frozen.boundary(); // idle -> lookup, clock frozen on one millisecond
  const second = await frozen.boundary(); // lookup -> analysis, same
  const third = await frozen.boundary(); // analysis -> download, same
  const downloadEnd = frozen.stamp();
  assert.deepEqual(slept, [5, 5, 5]);
  const stamps = [
    idleStart,
    first.endedAt,
    first.startedAt,
    second.endedAt,
    second.startedAt,
    third.endedAt,
    third.startedAt,
    downloadEnd,
  ];
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i] > stamps[i - 1], stamps.join());
  // the windows the driver would write are accepted; the old Date.now()/Date.now() pair (equal) is rejected by the unchanged judge
  const ph = (name, startedAt, endedAt, extra) => ({ ...extra, name, startedAt, endedAt });
  const ok = report({
    phases: [
      idle({ startedAt: idleStart - MIN_IDLE_MS, endedAt: first.endedAt, plannedMs: MIN_IDLE_MS }),
      ph("lookup", first.startedAt, second.endedAt, {
        plannedMs: 1,
        lookup: { replyReceived: true },
        requests: [req({ t: first.startedAt })],
        serverRequests: [server({ t: first.startedAt })],
      }),
      ph("analysis", second.startedAt, third.endedAt, {
        plannedMs: 1,
        analysis: analysis().analysis,
        requests: [],
        serverRequests: [],
      }),
      ph("download", third.startedAt, downloadEnd, {
        plannedMs: 1,
        download: download().download,
        requests: download().requests.map((r) => ({ ...r, t: third.startedAt })),
        serverRequests: download().serverRequests.map((x) => ({ ...x, t: third.startedAt })),
      }),
    ],
    setup: {
      ...SETUP,
      attach: [
        attachRec({ attachedAt: second.startedAt, networkEnabledAt: second.startedAt, resumedAt: second.startedAt }),
        attachRecDl({ attachedAt: third.startedAt, networkEnabledAt: third.startedAt, resumedAt: third.startedAt }),
      ],
    },
  });
  assert.equal(ok.outcome, "complete", JSON.stringify(ok.incompleteReasons));
  const legacy = report({ phases: [idle(), lookup({ endedAt: 80_000 }), analysis({ startedAt: 80_000 })] });
  assert.equal(legacy.outcome, "incomplete");
  assert.ok(legacy.incompleteReasons.some((x) => /overlap/.test(x)));
});

/** A fake wall clock `t` and independent monotonic clock `m`; `sleep` advances real time, the wall clock by `wallPerMs` of it. */
function fakeClocks({ wallPerMs = 1, wall0 = 1_700_000_000_000, onSleep } = {}) {
  const k = { t: wall0, m: 0, sleeps: [] };
  const sleep = async (ms) => {
    k.sleeps.push(ms);
    if (k.sleeps.length > 100_000) throw new Error("holdFor never ended: no deadline"); // a hang fails cleanly
    k.m += ms;
    k.t += ms * wallPerMs;
    onSleep?.(k);
  };
  return { k, opts: { now: () => k.t, mono: () => k.m, sleep } };
}

test("phase clock: a timer that fires early still yields a stamped idle window >= planned, and the unchanged judge rejects the 59902 ms report", async () => {
  // the old driver: ONE 60000 ms timer that fires 98 ms early relative to the stamping clock stamps 59902 ms (second real-browser run)
  const old = fakeClocks();
  const oldClock = makePhaseClock(old.opts);
  const oldStart = oldClock.stamp();
  old.k.t += MIN_IDLE_MS - 98;
  assert.equal(oldClock.stamp() - oldStart, MIN_IDLE_MS - 98);
  // the driver now: polled hold; every timer fires 2% early, so it needs more polls but the stamped window is still >= planned
  const f = fakeClocks({ wallPerMs: 0.98 });
  const clock = makePhaseClock(f.opts);
  const idleStart = clock.stamp();
  const hold = await clock.holdFor(idleStart, MIN_IDLE_MS);
  assert.equal(hold.ok, true);
  const { endedAt, startedAt: lookupStart } = await clock.boundary();
  assert.ok(endedAt - idleStart >= MIN_IDLE_MS, `${endedAt - idleStart}`);
  assert.ok(lookupStart > endedAt);
  const ok = report({
    phases: [idle({ startedAt: idleStart, endedAt, plannedMs: MIN_IDLE_MS, idleHold: hold }), lookup(), analysis()],
  });
  assert.ok(
    !ok.incompleteReasons.some((x) => /idle window|monotonic|deadline/.test(x)),
    JSON.stringify(ok.incompleteReasons),
  );
  // the judge is not weakened: the 59902 ms report is still rejected
  const short = report({ phases: [idle({ startedAt: 0, endedAt: 59_902 }), lookup(), analysis()] });
  assert.equal(short.outcome, "incomplete");
  assert.ok(short.incompleteReasons.some((x) => /idle window ran 59902 ms, planned 60000/.test(x)));
});

test("phase clock: holdFor polls in bounded steps (>= 10 ms, <= 100 ms), never a single long timer and never a busy spin", async () => {
  const f = fakeClocks();
  const c = makePhaseClock(f.opts);
  await c.holdFor(c.stamp(), MIN_IDLE_MS);
  assert.ok(f.k.sleeps.length >= MIN_IDLE_MS / HOLD_POLL_MS);
  for (const ms of f.k.sleeps) assert.ok(ms >= MIN_HOLD_POLL_MS && ms <= HOLD_POLL_MS, String(ms));
  const g = fakeClocks();
  const c2 = makePhaseClock(g.opts);
  await c2.holdFor(c2.stamp(), 40); // the first step is exactly what remains when that is under one poll
  assert.deepEqual(g.k.sleeps, [40]);
  const h = fakeClocks();
  const c3 = makePhaseClock(h.opts);
  await c3.holdFor(c3.stamp(), 3); // never sleep(0)
  assert.deepEqual(h.k.sleeps, [MIN_HOLD_POLL_MS]);
});

test("phase clock: holdFor returns at once when the planned time has exactly elapsed, and sleeps while one ms remains", async () => {
  const f = fakeClocks();
  const c = makePhaseClock(f.opts);
  const exact = await c.holdFor(f.k.t - 1000, 1000);
  assert.equal(exact.ok, true);
  assert.deepEqual(f.k.sleeps, []);
  const g = fakeClocks();
  const c2 = makePhaseClock(g.opts);
  await c2.holdFor(g.k.t - 999, 1000);
  assert.equal(g.k.sleeps.length, 1);
});

test("phase clock: a frozen or backwards-stepped stamping clock ends holdFor at a monotonic deadline with a typed failure, never a hang or a pass", async () => {
  for (const [label, step] of [
    ["frozen", 0],
    ["stepped back by hours", -3 * 3600 * 1000],
  ]) {
    const f = fakeClocks({ wallPerMs: 0, onSleep: (k) => (k.t += step === 0 ? 0 : step / 1000) });
    const c = makePhaseClock(f.opts);
    const start = c.stamp();
    const hold = await c.holdFor(start, MIN_IDLE_MS);
    assert.equal(hold.ok, false, label);
    assert.match(hold.reason, /idle hold exceeded deadline: clock stalled or stepped back/, label);
    assert.ok(
      hold.monotonicElapsedMs > MIN_IDLE_MS + HOLD_SLACK_MS &&
        hold.monotonicElapsedMs < MIN_IDLE_MS + HOLD_SLACK_MS + 200,
      label,
    );
    const r = report({
      phases: [idle({ startedAt: start, endedAt: start + MIN_IDLE_MS, idleHold: hold }), lookup(), analysis()],
    });
    assert.equal(r.outcome, "incomplete", label);
    assert.ok(
      r.incompleteReasons.some((x) => /idle hold exceeded deadline/.test(x)),
      label,
    );
  }
});

test("phase clock: a wall clock stepping forward ends the wait early in real time; both clocks are reported and the judge rejects the short monotonic elapsed", async () => {
  const f = fakeClocks({ onSleep: (k) => (k.t += 10 * 3600 * 1000) });
  const c = makePhaseClock(f.opts);
  const start = c.stamp();
  const hold = await c.holdFor(start, MIN_IDLE_MS);
  assert.equal(hold.ok, true);
  assert.ok(hold.wallElapsedMs >= MIN_IDLE_MS);
  assert.ok(hold.monotonicElapsedMs < 1000);
  const { endedAt } = await c.boundary();
  assert.ok(endedAt - start >= MIN_IDLE_MS); // the stamped window alone would satisfy the judge's window check
  const r = report({ phases: [idle({ startedAt: start, endedAt, idleHold: hold }), lookup(), analysis()] });
  assert.equal(r.outcome, "incomplete");
  assert.ok(
    r.incompleteReasons.some((x) => /only \d+ ms elapsed on the monotonic clock/.test(x)),
    JSON.stringify(r.incompleteReasons),
  );
  // within tolerance, or with no monotonic field (older reports), the window check alone decides
  const within = { ok: true, monotonicElapsedMs: MIN_IDLE_MS - MONOTONIC_TOLERANCE_MS, wallElapsedMs: MIN_IDLE_MS };
  assert.ok(
    !report({ phases: [idle({ idleHold: within }), lookup(), analysis()] }).incompleteReasons.some((x) =>
      /monotonic/.test(x),
    ),
  );
  const over = { ...within, monotonicElapsedMs: MIN_IDLE_MS - MONOTONIC_TOLERANCE_MS - 1 };
  assert.ok(
    report({ phases: [idle({ idleHold: over }), lookup(), analysis()] }).incompleteReasons.some((x) =>
      /monotonic/.test(x),
    ),
  );
  assert.equal(report({ phases: [idle(), lookup(), analysis()] }).outcome, "complete");
});

test("driver wiring: the idle phase is held with clock.holdFor(idleStart, IDLE_MS) and records its result; no bare sleep(IDLE_MS)", () => {
  const src = fs.readFileSync(new URL("./netCaptureRun.mjs", import.meta.url), "utf8");
  assert.match(src, /const idleHold = await clock\.holdFor\(idleStart, IDLE_MS\);/);
  assert.doesNotMatch(src, /sleep\(IDLE_MS\)/);
  assert.match(src, /name: "idle",[\s\S]*?plannedMs: IDLE_MS,[\s\S]*?idleHold,/);
});

test("phase clock: a clock that steps backwards still stamps strictly increasing values", () => {
  const readings = [100, 100, 90, 95];
  const c = makePhaseClock({ now: () => readings.shift(), sleep: async () => {} });
  const out = [c.stamp(), c.stamp(), c.stamp(), c.stamp()];
  assert.deepEqual(out, [100, 101, 102, 103]);
});

// ---- the offscreen document attaches with an EMPTY url and navigates afterwards (first real-browser run, CIB-32) ------------------------

const offscreenPlaceholder = { targetId: "T-off", type: "other", url: "" };
const offscreenUrl = `chrome-extension://${EXT}/offscreen.html`;

test("CaptureSession: an offscreen document that attached with an empty url is Network-enabled and attributed as offscreen once its url is known", async () => {
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder({ now: () => 1 });
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  const order = cdp.sent.filter((c) => c.sessionId === "S-off").map((c) => c.method);
  assert.ok(order.indexOf("Network.enable") < order.indexOf("Runtime.runIfWaitingForDebugger"), order.join());
  cdp.onEvent({
    method: "Network.requestWillBeSent",
    sessionId: "S-off",
    params: { requestId: "d", type: "Document", request: { url: offscreenUrl, method: "GET", headers: {} } },
  });
  // before the url is known the context is `other` and the offscreen is NOT claimed enabled (fail-safe)
  assert.deepEqual(s.enabledContexts(), ["other", "service_worker"]);
  assert.equal(recorder.requests()[0].context, "other");
  cdp.onEvent({
    method: "Target.targetInfoChanged",
    params: { targetInfo: { ...offscreenPlaceholder, url: offscreenUrl } },
  });
  assert.deepEqual(s.enabledContexts(), ["offscreen", "service_worker"]);
  assert.equal(recorder.requests()[0].context, "offscreen");
  assert.deepEqual(recorder.observedContexts(), ["offscreen", "service_worker"]);
});

test("CaptureSession: a sweep refreshes the url of an already attached target, so the driver can settle the offscreen attribution without an event", async () => {
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  assert.ok(!s.enabledContexts().includes("offscreen"));
  const realSend = cdp.send;
  cdp.send = async (m, p, sid) =>
    m === "Target.getTargets"
      ? { targetInfos: [sw, { ...offscreenPlaceholder, url: offscreenUrl }] }
      : realSend(m, p, sid);
  await s.sweep();
  assert.deepEqual(s.enabledContexts(), ["offscreen", "service_worker"]);
  assert.equal(cdp.sent.filter((c) => c.method === "Target.attachToTarget" && c.params.targetId === "T-off").length, 0);
});

test("CaptureSession: an offscreen target whose url is never learned stays unenabled, so the analysis phase is incomplete, never a pass", async () => {
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  const r = report({
    setup: { ...SETUP, enabledContexts: s.enabledContexts(), observedContexts: recorder.observedContexts() },
  });
  assert.equal(r.outcome, "incomplete");
  assert.ok(r.incompleteReasons.some((x) => /analysis: .*offscreen/.test(x)));
});

test("CaptureSession: the sweep attaches an extension `other` target (an offscreen document the auto-attach missed) but never another `other` target", async () => {
  const stray = { targetId: "T-stray", type: "other", url: "chrome://omnibox-popup.top-chrome/" };
  const off = { targetId: "T-off", type: "other", url: offscreenUrl };
  const cdp = fakeCdp({ existing: [sw, off, stray] });
  const s = new CaptureSession({ cdp, recorder: new NetRecorder() });
  await s.start();
  const attached = cdp.sent.filter((c) => c.method === "Target.attachToTarget").map((c) => c.params.targetId);
  assert.ok(attached.includes("T-off") && !attached.includes("T-stray"), attached.join());
});

// ---- attach timing is recorded per target and cross-checked against the requests (review of #561: fail closed) ---------------------------

const offReq = (over = {}) => req({ t: 81_000, context: "offscreen", targetId: "T-off", ...over });
const withAttach = (attach, phases = [idle(), lookup(), analysis()], over = {}) =>
  report({ phases, setup: { ...SETUP, attach: Array.isArray(attach) ? [...attach, attachRecDl()] : attach, ...over } });
const reasons = (r) => r.incompleteReasons.join("|");

async function sweepAttached() {
  const off = { targetId: "T-off", type: "other", url: offscreenUrl };
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  const realSend = cdp.send;
  cdp.send = async (m, p, sid) => (m === "Target.getTargets" ? { targetInfos: [sw, off] } : realSend(m, p, sid));
  await s.sweep(); // no attach event, no waitForDebugger: the document already ran
  return { s, recorder };
}

test("scenario D: an offscreen document attached by a sweep is enabled but recorded sweep-after-the-fact, and the report is incomplete (late attach)", async () => {
  const { s, recorder } = await sweepAttached();
  assert.deepEqual(s.enabledContexts(), ["offscreen", "service_worker"]);
  const rec = s.attachRecords().find((a) => a.targetId === "T-off");
  assert.equal(rec.attachMode, "sweep-after-the-fact");
  assert.equal(rec.resumedAt, null);
  const r = report({
    setup: {
      ...SETUP,
      enabledContexts: s.enabledContexts(),
      observedContexts: recorder.observedContexts(),
      // the real session stamps wall-clock epoch ms; the synthetic windows are small numbers, so the stamps move into the analysis window
      attach: [
        ...s.attachRecords().map((x) => ({ ...x, attachedAt: 79_000, networkEnabledAt: 79_000 })),
        attachRecDl(),
      ],
    },
  });
  assert.equal(r.outcome, "incomplete");
  assert.deepEqual(r.violations, []);
  assert.equal(reportPasses(r), false);
  assert.ok(/offscreen.*late attach/.test(reasons(r)), reasons(r));
});

test("a forged report cannot hide a late attach: the record stays in the digested evidence, and rewriting it needs the digest AND outcome to be forged", async () => {
  const { s, recorder } = await sweepAttached();
  const r = report({
    setup: {
      ...SETUP,
      enabledContexts: s.enabledContexts(),
      observedContexts: recorder.observedContexts(),
      attach: s.attachRecords(),
    },
  });
  const forged = structuredClone(r);
  forged.evidence.setup.attach = [attachRec()]; // pretend it was on time
  assert.equal(reportPasses(forged), false, "digest mismatch");
  forged.outcome = "complete";
  forged.incompleteReasons = [];
  assert.equal(reportPasses(forged), false, "stored verdict differs");
  // the legacy field is not the source of truth: emptied / extra lateContexts changes nothing
  const legacy = structuredClone(r);
  legacy.evidence.setup.lateContexts = [];
  assert.equal(reportPasses(legacy), false);
});

test("on-time attach: a paused offscreen document (Network.enable acknowledged, then resumed) records paused-before-resume in order and the run is complete", async () => {
  let clock = 1000;
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder({ now: () => clock });
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder, now: () => clock++ });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  cdp.onEvent({
    method: "Target.targetInfoChanged",
    params: { targetInfo: { ...offscreenPlaceholder, url: offscreenUrl } },
  });
  const rec = s.attachRecords().find((a) => a.targetId === "T-off");
  assert.equal(rec.attachMode, "paused-before-resume");
  assert.equal(rec.context, "offscreen");
  assert.ok(rec.attachedAt <= rec.networkEnabledAt && rec.networkEnabledAt <= rec.resumedAt, JSON.stringify(rec));
  const r = report({
    setup: {
      ...SETUP,
      enabledContexts: s.enabledContexts(),
      observedContexts: recorder.observedContexts(),
      attach: [...s.attachRecords(), attachRecDl()],
    },
  });
  assert.equal(r.outcome, "complete", reasons(r));
});

test("a sweep never downgrades a paused attach, and a paused attach replaces an earlier sweep record", async () => {
  const off = { targetId: "T-off", type: "other", url: offscreenUrl };
  const cdpA = fakeCdp({ existing: [sw] });
  const sa = new CaptureSession({ cdp: cdpA, recorder: new NetRecorder() });
  await sa.start();
  cdpA.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: off, waitingForDebugger: true },
  });
  await sa.settle();
  const real = cdpA.send;
  cdpA.send = async (m, p, sid) => (m === "Target.getTargets" ? { targetInfos: [sw, off] } : real(m, p, sid));
  await sa.sweep();
  assert.equal(sa.attachRecords().find((x) => x.targetId === "T-off").attachMode, "paused-before-resume");
  // sweep first, then the paused event of the same target
  const cdpB = fakeCdp({ existing: [sw, off] });
  const sb = new CaptureSession({ cdp: cdpB, recorder: new NetRecorder() });
  await sb.start();
  assert.equal(sb.attachRecords().find((x) => x.targetId === "T-off").attachMode, "sweep-after-the-fact");
  cdpB.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off2", targetInfo: off, waitingForDebugger: true },
  });
  await sb.settle();
  assert.equal(sb.attachRecords().find((x) => x.targetId === "T-off").attachMode, "paused-before-resume");
});

test("a missing, null or non-array attach record list is incomplete (no default); so is a missing record for the offscreen or an observed analyzer worker", () => {
  for (const attach of [undefined, null, {}, "x"]) {
    const r = withAttach(attach);
    assert.equal(r.outcome, "incomplete", String(attach));
    assert.ok(/attach records are missing/.test(reasons(r)));
    assert.equal(reportPasses(r), false);
  }
  const noRecord = withAttach([]);
  assert.equal(noRecord.outcome, "incomplete");
  assert.ok(/no attach record for the offscreen/.test(reasons(noRecord)));
  const worker = withAttach(
    [attachRec(), attachRec({ targetId: "T-w", context: "analyzer_worker" })].slice(0, 1),
    undefined,
    {
      enabledContexts: [...SETUP.enabledContexts, "analyzer_worker"],
      observedContexts: [...SETUP.observedContexts, "analyzer_worker"],
    },
  );
  assert.ok(/no attach record for the analyzer_worker/.test(reasons(worker)));
  const okWorker = withAttach([attachRec(), attachRec({ targetId: "T-w", context: "analyzer_worker" })], undefined, {
    enabledContexts: [...SETUP.enabledContexts, "analyzer_worker"],
    observedContexts: [...SETUP.observedContexts, "analyzer_worker"],
  });
  assert.equal(okWorker.outcome, "complete", reasons(okWorker));
});

test("a malformed attach record (non-numeric or missing timestamps, unknown mode, no target id, paused without resumedAt) is incomplete", () => {
  for (const bad of [
    { networkEnabledAt: "79001" },
    { attachedAt: Number.NaN },
    { resumedAt: "79002" },
    { resumedAt: null },
    { networkEnabledAt: undefined },
    { attachMode: "whenever" },
    { attachMode: "whenever", resumedAt: null },
    { targetId: "" },
    { attachMode: "sweep-after-the-fact", resumedAt: 5 },
  ]) {
    const r = withAttach([attachRec(bad)]);
    assert.equal(r.outcome, "incomplete", JSON.stringify(bad));
    assert.ok(/malformed/.test(reasons(r)), JSON.stringify(bad));
  }
});

test("Network enabled after the target was resumed, or a request earlier than the resume, is incomplete", () => {
  const lateEnable = withAttach([attachRec({ networkEnabledAt: 79_003, resumedAt: 79_002 })]);
  assert.ok(/timestamps out of order/.test(reasons(lateEnable)), reasons(lateEnable));
  assert.ok(/no attach record for the offscreen/.test(reasons(lateEnable)), "the out-of-order record is not accepted");
  const early = withAttach([attachRec({ resumedAt: 81_001 })], [idle(), lookup(), analysis({ requests: [offReq()] })]);
  assert.ok(/stamped before its target was attached/.test(reasons(early)), reasons(early));
  const equal = withAttach(
    [attachRec({ resumedAt: 81_000 })],
    [
      idle(),
      lookup(),
      analysis({
        requests: [offReq({ t: 81_000, local: true, scheme: "chrome-extension:", host: EXT, url: offscreenUrl })],
      }),
    ],
  );
  assert.ok(!/stamped before/.test(reasons(equal)), "a request in the resume millisecond is not earlier");
});

test("the offscreen attach record is required even when the offscreen context was neither enabled nor observed", () => {
  const r = withAttach([], undefined, {
    enabledContexts: ["page", "service_worker"],
    observedContexts: ["page", "service_worker"],
  });
  assert.ok(/no attach record for the offscreen/.test(reasons(r)), reasons(r));
});

test("a request attributed to a target with no attach record is incomplete (offscreen, analyzer worker or other)", () => {
  for (const context of ["offscreen", "analyzer_worker", "other"]) {
    const r = withAttach(
      [attachRec()],
      [idle(), lookup(), analysis({ requests: [offReq({ context, targetId: "T-ghost" })] })],
    );
    assert.equal(r.outcome, "incomplete", context);
    assert.ok(/has no attach record for its target/.test(reasons(r)), `${context}: ${reasons(r)}`);
  }
  const nullId = withAttach([attachRec()], [idle(), lookup(), analysis({ requests: [offReq({ targetId: null })] })]);
  assert.ok(/no attach record/.test(reasons(nullId)));
});

test("a request of a sweep-attached offscreen target is incomplete even when its time is late", () => {
  const sweepRec = attachRec({
    attachMode: "sweep-after-the-fact",
    resumedAt: null,
    attachedAt: 0,
    networkEnabledAt: 0,
  });
  const r = withAttach([sweepRec], [idle(), lookup(), analysis({ requests: [offReq({ t: 85_000 })] })]);
  assert.ok(/stamped before its target was attached/.test(reasons(r)));
});

test("ANY request attributed to `other` while the offscreen is enabled is incomplete, whatever its url", () => {
  for (const targetUrl of ["", "about:blank", "chrome://x/"]) {
    const o = analysis({
      requests: [
        req({
          t: 81_000,
          context: "other",
          targetId: "T-off",
          targetUrl,
          local: true,
          scheme: "about:",
          host: "",
          url: "about:blank",
        }),
      ],
    });
    const r = report({ phases: [idle(), lookup(), o] });
    assert.equal(r.outcome, "incomplete", targetUrl);
    assert.ok(/unclassified \(other\) context/.test(reasons(r)), targetUrl);
  }
});

test("CaptureSession: an info change that arrives before Network.enable returns is not lost", async () => {
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  const realSend = cdp.send;
  cdp.send = async (m, p, sid) => {
    if (m === "Network.enable" && sid === "S-off")
      cdp.onEvent({
        method: "Target.targetInfoChanged",
        params: { targetInfo: { ...offscreenPlaceholder, url: offscreenUrl } },
      });
    return realSend(m, p, sid);
  };
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  assert.deepEqual(s.enabledContexts(), ["offscreen", "service_worker"]);
});

test("CaptureSession: an info change that arrives BEFORE the attach event describes the session from the start", async () => {
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  cdp.onEvent({
    method: "Target.targetInfoChanged",
    params: { targetInfo: { ...offscreenPlaceholder, url: offscreenUrl } },
  });
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  assert.deepEqual(recorder.observedContexts(), ["offscreen", "service_worker"]);
});

test("normalizeRequest carries the target id of the session that made the request", () => {
  const n = normalizeRequest(
    { t: 1, url: "https://api.github.com/x", method: "GET", type: "Fetch" },
    { targetId: "T-1", type: "page", url: "u" },
    EXT,
  );
  assert.equal(n.targetId, "T-1");
  assert.equal(normalizeRequest({ t: 1, url: "https://a.b/" }, undefined, EXT).targetId, null);
});

test("forged attach records are incomplete: attachedAt after the first request, negative, NaN or infinite stamps, forged mode, missing resumedAt, record time after the first request", () => {
  const first = analysis({ requests: [offReq({ t: 81_000 })] });
  const cases = {
    "late attachedAt on a record forged paused": [
      attachRec({ attachedAt: 82_000, networkEnabledAt: 79_001, resumedAt: 79_002 }),
      /out of order/,
    ],
    "negative stamps": [attachRec({ attachedAt: -3, networkEnabledAt: -5, resumedAt: -1 }), /malformed/],
    "negative resumedAt only": [attachRec({ resumedAt: -1 }), /malformed/],
    NaN: [attachRec({ attachedAt: Number.NaN }), /malformed/],
    Infinity: [attachRec({ resumedAt: Number.POSITIVE_INFINITY }), /malformed/],
    "sweep mode forged to paused without resumedAt": [attachRec({ resumedAt: null }), /malformed/],
    "paused mode forged to sweep with a resumedAt": [attachRec({ attachMode: "sweep-after-the-fact" }), /malformed/],
    "networkEnabledAt before attachedAt": [attachRec({ attachedAt: 79_005 }), /out of order/],
    "resume after the first request": [attachRec({ resumedAt: 81_500 }), /stamped before its target was attached/],
    "every stamp after the first request": [
      attachRec({ attachedAt: 90_000, networkEnabledAt: 90_001, resumedAt: 90_002 }),
      /stamped before its target was attached/,
    ],
  };
  for (const [name, [rec, re]] of Object.entries(cases)) {
    const r = withAttach([rec], [idle(), lookup(), first]);
    assert.equal(r.outcome, "incomplete", name);
    assert.equal(reportPasses(r), false, name);
    assert.ok(re.test(reasons(r)), `${name}: ${reasons(r)}`);
  }
  // equal stamps along the chain are fine
  const equal = withAttach([attachRec({ attachedAt: 79_000, networkEnabledAt: 79_000, resumedAt: 79_000 })]);
  assert.equal(equal.outcome, "complete", reasons(equal));
});

test("an offscreen request in the idle or lookup phase is also judged against its record (a forged-order record is not accepted there)", () => {
  const bad = attachRec({ networkEnabledAt: 79_003, resumedAt: 79_002 });
  for (const phases of [
    [idle({ requests: [offReq({ t: 30_000 })] }), lookup(), analysis()],
    [idle(), lookup({ requests: [offReq({ t: 71_000 })] }), analysis()],
  ]) {
    const r = withAttach([bad], phases);
    assert.ok(/no attach record for its target/.test(reasons(r)), reasons(r));
    const ok = withAttach([attachRec({ resumedAt: 20_000, networkEnabledAt: 19_999, attachedAt: 19_000 })], phases);
    assert.ok(!/attach record for its target/.test(reasons(ok)), reasons(ok));
  }
});

// ---- the session stamps in the documented order, around the real CDP calls ----------------------------------------------------------

function tickingCdp(existing = []) {
  let tick = 0;
  const calls = [];
  const cdp = {
    onEvent: () => {},
    calls,
    stamp: () => ++tick,
    async send(method, params = {}, sessionId) {
      calls.push({ method, sessionId, at: ++tick });
      if (method === "Target.getTargets") return { targetInfos: existing };
      if (method === "Target.attachToTarget") return { sessionId: `S-${params.targetId}` };
      return {};
    },
  };
  return cdp;
}

test("CaptureSession stamps attachedAt before Network.enable, networkEnabledAt after its acknowledgement and before setAutoAttach, resumedAt after that and before the resume call", async () => {
  const cdp = tickingCdp([sw]);
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder, now: cdp.stamp });
  await s.start();
  const before = cdp.calls.at(-1).at;
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  const at = (m) => cdp.calls.find((c) => c.sessionId === "S-off" && c.method === m).at;
  const rec = s.attachRecords().find((a) => a.targetId === "T-off");
  assert.ok(rec.attachedAt > before, "attachedAt is read when the attach is handled, not earlier");
  assert.ok(rec.attachedAt < at("Network.enable"), "attachedAt is read before Network.enable is sent");
  assert.ok(rec.networkEnabledAt > at("Network.enable"), "networkEnabledAt is read after the acknowledgement");
  assert.ok(rec.networkEnabledAt < at("Target.setAutoAttach"), "networkEnabledAt precedes the next call");
  assert.ok(rec.resumedAt > at("Target.setAutoAttach"), "resumedAt is read after the remaining setup");
  assert.ok(rec.resumedAt < at("Runtime.runIfWaitingForDebugger"), "resumedAt is read before the resume call");
  assert.ok(rec.attachedAt < rec.networkEnabledAt && rec.networkEnabledAt < rec.resumedAt, "three distinct reads");
});

test("CaptureSession: a clock that steps backwards never makes the stamps of a record decrease", async () => {
  const readings = [500, 100, 90, 400, 50];
  const cdp = tickingCdp([sw]);
  const s = new CaptureSession({ cdp, recorder: new NetRecorder(), now: () => readings.shift() ?? 0 });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  const rec = s.attachRecords().find((a) => a.targetId === "T-off");
  assert.ok(rec.attachedAt <= rec.networkEnabledAt && rec.networkEnabledAt <= rec.resumedAt, JSON.stringify(rec));
  assert.ok(reasons(report({ setup: { ...SETUP, attach: [rec] } })).indexOf("out of order") < 0);
});

test("CaptureSession: a failed Network.enable leaves no attach record", async () => {
  const cdp = fakeCdp({ existing: [] });
  cdp.failNetwork = () => true;
  const s = new CaptureSession({ cdp, recorder: new NetRecorder() });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: offscreenPlaceholder, waitingForDebugger: true },
  });
  await s.settle();
  assert.deepEqual(s.attachRecords(), []);
});

// ---- the download phase: a cold index job (tarball fetch, extraction, analysis) ---------------------------------------------------------

const dlReasons = (r) => r.incompleteReasons.filter((x) => x.startsWith("download:")).join("|");
const dlReport = (over = {}, setup = SETUP) =>
  report({ phases: [idle(), lookup(), analysis(), download(over)], setup });
const dlAttach = (...recs) => ({ ...SETUP, attach: [attachRec(), ...recs] });

test("download: the clean phase is complete, has no violations, and the planned order names it last", () => {
  const r = dlReport();
  assert.equal(r.outcome, "complete", r.incompleteReasons.join("|"));
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.planned, ["idle", "lookup", "analysis", "download"]);
  assert.equal(reportPasses(r), true);
  assert.deepEqual(judgeDownload(download(), ALLOWED), []);
});

test("download: a report without the download phase is incomplete and never passes", () => {
  const r = buildReport({
    build: {},
    params: {},
    env: {},
    phases: [idle(), lookup(), analysis()],
    setup: SETUP,
    allowedHosts: ALLOWED,
    startedAt: "a",
    finishedAt: "b",
  });
  assert.equal(r.outcome, "incomplete");
  assert.ok(r.incompleteReasons.includes("phase download missing"));
  assert.equal(reportPasses(r), false);
});

test("download: windows must be strictly increasing after the analysis window", () => {
  for (const startedAt of [89_000, 88_000]) {
    const r = report({ phases: [idle(), lookup(), analysis(), download({ startedAt })] });
    assert.equal(r.outcome, "incomplete", String(startedAt));
    assert.ok(r.incompleteReasons.some((x) => /overlap/.test(x)));
  }
});

test("download judge: every lookup rule applies (host, scheme, credential header, offscreen / analyzer, unattributed, server host, server view)", () => {
  const sw = (over) => download({ requests: [download().requests[0], req({ t: 102_000, ...over })] });
  const cases = [
    ["host-not-allowlisted", sw({ host: "evil.test", url: "https://evil.test/x" }), "capture-server-disagreement"],
    ["insecure-scheme", sw({ scheme: "http:" })],
    ["credential-header", sw({ headerNames: ["accept", "authorization"] })],
    ["credential-header", sw({ headerNames: ["cookie"] })],
    ["credential-header", sw({ headerNames: ["proxy-authorization"] })],
    ["analyzer-request", sw({ context: "offscreen" })],
    ["analyzer-request", sw({ context: "analyzer_worker" })],
    ["unattributed-request", sw({ context: "unknown" })],
  ];
  for (const [kind, ph] of cases) {
    const got = judgeDownload(ph, ALLOWED).map((x) => x.kind);
    assert.ok(got.includes(kind), `${kind}: ${got.join()}`);
  }
  const ph = download({ serverRequests: [...download().serverRequests, server({ t: 102_000, host: "evil.test" })] });
  assert.ok(judgeDownload(ph, ALLOWED).some((x) => x.kind === "server-host-not-allowlisted"));
  const unmatched = download({
    serverRequests: [...download().serverRequests, server({ t: 102_000, host: "api.github.com", path: "/repos/a/b" })],
  });
  assert.deepEqual(kinds(judgeDownload(unmatched, ALLOWED)), ["capture-server-disagreement"]);
  const blind = download({ requests: [] });
  assert.deepEqual(kinds(judgeDownload(blind, ALLOWED)), ["capture-server-disagreement"]);
});

test("download judge: a request from any context other than the service worker is an unexpected-context violation", () => {
  for (const context of ["page", "extension_page", "other"]) {
    const ph = download({ requests: [...download().requests, req({ t: 102_000, context })] });
    const got = judgeDownload(ph, ALLOWED).filter((x) => x.kind === "unexpected-context");
    assert.equal(got.length, 1, context);
    assert.equal(got[0].context, context);
  }
  // the offscreen / analyzer contexts are named `analyzer-request`, not double counted
  const off = download({ requests: [...download().requests, req({ t: 102_000, context: "offscreen" })] });
  assert.equal(judgeDownload(off, ALLOWED).filter((x) => x.kind === "unexpected-context").length, 0);
  // a request that never leaves the browser is not a network request
  const local = download({
    requests: [
      ...download().requests,
      req({ t: 102_000, context: "offscreen", local: true, scheme: "chrome-extension:" }),
    ],
  });
  assert.deepEqual(judgeDownload(local, ALLOWED), []);
  // a violation never changes the outcome, it blocks the done-check
  const r = dlReport({ requests: [...download().requests, req({ t: 102_000, context: "page" })] });
  assert.equal(
    r.violations.some((x) => x.kind === "unexpected-context" && x.phase === "download"),
    true,
  );
  assert.equal(reportPasses(r), false);
});

test("download: an offscreen / analyzer request in the window is a violation even to an allowed host, and needs its attach record", () => {
  const offDl = req({ t: 101_500, context: "offscreen", targetId: "T-off-dl" });
  const r = dlReport({ requests: [...download().requests, offDl] });
  assert.equal(r.outcome, "complete", r.incompleteReasons.join("|"));
  assert.ok(r.violations.some((x) => x.kind === "analyzer-request" && x.phase === "download"));
  assert.equal(reportPasses(r), false);
  const early = dlReport({ requests: [...download().requests, { ...offDl, t: 100_501 }] });
  assert.ok(/stamped before its target was attached/.test(early.incompleteReasons.join("|")));
  const ghost = dlReport({ requests: [...download().requests, { ...offDl, targetId: "T-ghost" }] });
  assert.ok(/has no attach record for its target/.test(ghost.incompleteReasons.join("|")));
});

test("download: the job must have started and completed (a partial, failed, cancelled or missing job is not in phase)", () => {
  for (const d of [
    { started: false, terminal: null, offscreenBefore: 0 },
    { started: true, terminal: null, offscreenBefore: 0 },
    { started: true, terminal: "failed", offscreenBefore: 0 },
    { started: true, terminal: "cancelled", offscreenBefore: 0 },
    { started: true, terminal: "partial", offscreenBefore: 0 },
  ]) {
    const r = dlReport({ download: d });
    assert.equal(r.outcome, "incomplete", JSON.stringify(d));
    assert.ok(/index job/.test(dlReasons(r)), dlReasons(r));
    assert.equal(reportPasses(r), false);
  }
  assert.equal(dlReport({ download: null }).outcome, "incomplete");
});

test("download: the offscreen document must be absent before the phase (a warm start is not a cold download)", () => {
  for (const offscreenBefore of [1, 2, null, undefined, "0"]) {
    const r = dlReport({ download: { started: true, terminal: "complete", offscreenBefore } });
    assert.equal(r.outcome, "incomplete", String(offscreenBefore));
    assert.ok(/not absent before/.test(dlReasons(r)), dlReasons(r));
  }
});

test("download: without a captured tarball GET from the service worker to codeload the capture is vacuous", () => {
  const tar = download().requests[0];
  const apiOnly = { ...tar, host: "api.github.com", url: "https://api.github.com/repos/x/y" };
  for (const requests of [
    [],
    [apiOnly],
    [{ ...tar, context: "page" }],
    [{ ...tar, method: "POST" }],
    [{ ...tar, url: "https://codeload.github.com/o/r/legacy.tar.gz/main" }],
    [{ ...tar, local: true }],
  ]) {
    const r = dlReport({ requests, serverRequests: [] });
    assert.equal(r.outcome, "incomplete", JSON.stringify(requests));
    assert.ok(/no tarball GET from the service worker/.test(dlReasons(r)), dlReasons(r));
  }
});

test("download: without a tarball request in the loopback server log the phase is not in phase", () => {
  const tarSrv = download().serverRequests[0];
  for (const serverRequests of [
    [],
    [{ ...tarSrv, host: "api.github.com" }],
    [{ ...tarSrv, method: "OPTIONS" }],
    [{ ...tarSrv, path: "/o/r/legacy.tar.gz/main" }],
  ]) {
    const r = dlReport({ serverRequests });
    assert.equal(r.outcome, "incomplete", JSON.stringify(serverRequests));
    assert.ok(/server log holds no tarball request/.test(dlReasons(r)), dlReasons(r));
  }
});

test("download: Network must have been enabled on the offscreen document and on any observed analyzer worker", () => {
  const noOff = dlReport({}, { ...SETUP, enabledContexts: ["page", "service_worker"] });
  assert.ok(/never enabled on the offscreen/.test(dlReasons(noOff)), dlReasons(noOff));
  const noWorker = dlReport({}, { ...SETUP, observedContexts: [...SETUP.observedContexts, "analyzer_worker"] });
  assert.ok(/analyzer_worker context was observed but Network was never enabled/.test(dlReasons(noWorker)));
});

test("download: a paused-before-resume offscreen attach record INSIDE the window is required (none, early, late or after the window is incomplete)", () => {
  assert.equal(report({ setup: dlAttach(attachRecDl()) }).outcome, "complete");
  const missing = report({ setup: dlAttach() });
  assert.ok(/no attach record for the offscreen context created in this phase/.test(dlReasons(missing)));
  for (const at of [99_000, 109_001]) {
    const r = report({
      setup: dlAttach(attachRecDl({ attachedAt: at, networkEnabledAt: at, resumedAt: at })),
    });
    assert.ok(/created in this phase/.test(dlReasons(r)), String(at));
    assert.equal(reportPasses(r), false);
  }
  const lateAttach = report({
    setup: dlAttach(attachRecDl({ attachMode: "sweep-after-the-fact", resumedAt: null })),
  });
  assert.equal(lateAttach.outcome, "incomplete");
  assert.ok(/offscreen context only after it could already have made requests/.test(dlReasons(lateAttach)));
  const malformed = report({ setup: dlAttach(attachRecDl({ attachMode: "whenever" })) });
  assert.ok(/malformed/.test(malformed.incompleteReasons.join("|")));
  const unordered = report({ setup: dlAttach(attachRecDl({ networkEnabledAt: 100_503, resumedAt: 100_502 })) });
  assert.ok(/out of order/.test(unordered.incompleteReasons.join("|")));
});

test("download: an analyzer worker attached late inside the window is incomplete; a paused one passes; one outside the window is not judged here", () => {
  const worker = (over) => attachRec({ targetId: "T-w", context: "analyzer_worker", type: "worker", ...over });
  const setup = (rec) => ({
    ...SETUP,
    enabledContexts: [...SETUP.enabledContexts, "analyzer_worker"],
    observedContexts: [...SETUP.observedContexts, "analyzer_worker"],
    attach: [
      attachRec(),
      attachRecDl(),
      worker({ attachedAt: 79_000, networkEnabledAt: 79_000, resumedAt: 79_000 }),
      rec,
    ],
  });
  const ok = report({
    setup: setup(worker({ targetId: "T-w2", attachedAt: 100_600, networkEnabledAt: 100_601, resumedAt: 100_602 })),
  });
  assert.equal(ok.outcome, "complete", ok.incompleteReasons.join("|"));
  const late = report({
    setup: setup(
      worker({
        targetId: "T-w2",
        attachMode: "sweep-after-the-fact",
        resumedAt: null,
        attachedAt: 100_600,
        networkEnabledAt: 100_601,
      }),
    ),
  });
  assert.ok(
    /analyzer_worker context only after it could already have made requests/.test(dlReasons(late)),
    dlReasons(late),
  );
});

test("download: the analysis phase's offscreen record is not satisfied by the download phase's record", () => {
  const r = report({ setup: { ...SETUP, attach: [attachRecDl()] } });
  assert.equal(r.outcome, "incomplete");
  assert.ok(
    /^analysis: no attach record for the offscreen context/m.test(
      r.incompleteReasons.filter((x) => x.startsWith("analysis")).join("\n"),
    ),
  );
});

test("download: with no attach record list the phase is incomplete (no default)", () => {
  for (const attach of [null, undefined, "x", {}]) {
    const r = report({ setup: { ...SETUP, attach } });
    assert.equal(r.outcome, "incomplete", String(attach));
    assert.ok(/download: attach records are missing or malformed/.test(r.incompleteReasons.join("|")));
  }
});

test("download: a request stamped outside the window, and one in a gap, is not in phase", () => {
  for (const t of [99_999, 109_001]) {
    const requests = [...download().requests, req({ t })];
    const r = dlReport({ requests });
    assert.ok(/stamped outside its phase window/.test(dlReasons(r)), String(t));
  }
});

test("download: a forged download phase is caught by the digest; deleting or emptying it does not pass", () => {
  const r = dlReport();
  const noReq = structuredClone(r);
  noReq.evidence.phases[3].requests = [];
  assert.equal(reportPasses(noReq), false);
  assert.ok(reportProblems(noReq).some((x) => /digest/.test(x)));
  const dropped = structuredClone(r);
  dropped.evidence.phases = dropped.evidence.phases.slice(0, 3);
  assert.equal(reportPasses(dropped), false);
  const bad = dlReport({
    requests: [...download().requests, req({ t: 102_000, host: "evil.test", url: "https://evil.test/x" })],
  });
  const hidden = structuredClone(bad);
  hidden.evidence.phases[3].requests = hidden.evidence.phases[3].requests.slice(0, 1);
  hidden.violations = [];
  assert.equal(reportPasses(hidden), false);
  hidden.digest = bad.digest;
  assert.ok(reportProblems(hidden).some((x) => /stored violations|digest/.test(x)));
});

test("download: the driver stamps the phase from one clock boundary, serves the tarball from the loopback server and sends only the production index messages", () => {
  const src = fs.readFileSync(new URL("./netCaptureRun.mjs", import.meta.url), "utf8");
  assert.match(src, /const \{ endedAt: analysisEnd, startedAt: downloadStart \} = await clock\.boundary\(\)/);
  assert.match(src, /name: "download",[\s\S]*?download: \{[\s\S]*?offscreenBefore: offscreenBeforeDownload/);
  assert.match(src, /host === "codeload\.github\.com" && req\.method === "GET"/);
  assert.match(src, /kind: "index", href: page\.url, observed: KY\.sha/);
  assert.match(src, /kind: "indexStatus", jobId/);
  assert.match(src, /serverLog\.slice\(sDownload\)/);
  assert.match(src, /serverLog\.slice\(sAnalysis, sDownload\)/);
  // the allowlist is still read from the sources, never listed in the driver
  assert.doesNotMatch(src, /ALLOWED_HOSTS\s*=/);
});
