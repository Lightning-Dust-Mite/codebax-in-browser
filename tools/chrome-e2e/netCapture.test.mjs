import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReport,
  classifyTarget,
  declaredHosts,
  evaluate,
  judgeAnalysis,
  judgeIdle,
  judgeLookup,
  judgeServerView,
  MIN_IDLE_MS,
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
const SETUP = {
  enabledContexts: ["offscreen", "page", "service_worker"],
  observedContexts: ["offscreen", "page", "service_worker"],
  pageNavigationSeen: true,
};
const report = (over = {}) =>
  buildReport({
    build: {},
    params: {},
    env: {},
    phases: [idle(), lookup(), analysis()],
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
    const r = report({ phases: [idle(), lookup(), analysis({ requests: [req({ t: 81_000, context })] })] });
    assert.equal(r.outcome, "complete");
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
  for (const phases of [
    [L, I, A],
    [A, I, L],
    [I, A, L],
    [L, A, I],
    [A, L, I],
  ]) {
    const r = report({ phases });
    assert.equal(r.outcome, "incomplete", phases.map((p) => p.name).join());
    assert.ok(r.incompleteReasons.some((x) => /planned order/.test(x)));
    assert.equal(reportPasses(r), false);
  }
  assert.equal(reportPasses(report({ phases: [I, L, A] })), true);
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
  const analysisEnd = frozen.stamp();
  assert.deepEqual(slept, [5, 5]);
  const stamps = [idleStart, first.endedAt, first.startedAt, second.endedAt, second.startedAt, analysisEnd];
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
      ph("analysis", second.startedAt, analysisEnd, {
        plannedMs: 1,
        analysis: analysis().analysis,
        requests: [],
        serverRequests: [],
      }),
    ],
  });
  assert.equal(ok.outcome, "complete", JSON.stringify(ok.incompleteReasons));
  const legacy = report({ phases: [idle(), lookup({ endedAt: 80_000 }), analysis({ startedAt: 80_000 })] });
  assert.equal(legacy.outcome, "incomplete");
  assert.ok(legacy.incompleteReasons.some((x) => /overlap/.test(x)));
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

// ---- late attach (review of #561): an attach after the target could already have made requests is never a pass --------------------------

test("late attach, scenario D: an offscreen document attached by a sweep (not paused) is enabled but LATE, and the report is incomplete with a precise reason", async () => {
  const off = { targetId: "T-off", type: "other", url: offscreenUrl };
  const cdp = fakeCdp({ existing: [sw] });
  const recorder = new NetRecorder();
  recorder.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder });
  await s.start();
  const realSend = cdp.send;
  cdp.send = async (m, p, sid) => (m === "Target.getTargets" ? { targetInfos: [sw, off] } : realSend(m, p, sid));
  await s.sweep(); // no attach event, no waitForDebugger: the document already ran
  assert.deepEqual(s.enabledContexts(), ["offscreen", "service_worker"]);
  assert.deepEqual(s.lateContexts(), ["offscreen", "service_worker"]);
  const r = report({
    setup: {
      ...SETUP,
      enabledContexts: s.enabledContexts(),
      observedContexts: recorder.observedContexts(),
      lateContexts: s.lateContexts(),
    },
  });
  assert.equal(r.outcome, "incomplete");
  assert.deepEqual(r.violations, []);
  assert.equal(reportPasses(r), false);
  assert.ok(
    r.incompleteReasons.some((x) => /analysis: .*offscreen.*late attach/.test(x)),
    r.incompleteReasons.join("|"),
  );
});

test("on-time attach: an offscreen document paused with waitForDebuggerOnStart (Network.enable before resume) is not late and the run stays complete", async () => {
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
  cdp.onEvent({
    method: "Target.targetInfoChanged",
    params: { targetInfo: { ...offscreenPlaceholder, url: offscreenUrl } },
  });
  assert.ok(!s.lateContexts().includes("offscreen"));
  const r = report({
    setup: {
      ...SETUP,
      enabledContexts: s.enabledContexts(),
      observedContexts: recorder.observedContexts(),
      lateContexts: s.lateContexts(),
    },
  });
  assert.equal(r.outcome, "complete", r.incompleteReasons.join("|"));
});

test("attach after the first request: a sweep that attaches a target a paused attach already covered is still on time; one that never saw the pause is late", async () => {
  const off = { targetId: "T-off", type: "other", url: offscreenUrl };
  const cdp = fakeCdp({ existing: [sw] });
  const rec = new NetRecorder();
  rec.setExtensionId(EXT);
  const s = new CaptureSession({ cdp, recorder: rec });
  await s.start();
  cdp.onEvent({
    method: "Target.attachedToTarget",
    params: { sessionId: "S-off", targetInfo: off, waitingForDebugger: true },
  });
  await s.settle();
  const realSend = cdp.send;
  cdp.send = async (m, p, sid) => (m === "Target.getTargets" ? { targetInfos: [sw, off] } : realSend(m, p, sid));
  await s.sweep();
  assert.ok(!s.lateContexts().includes("offscreen"), "the paused attach stays authoritative");
  const lateRec = new NetRecorder();
  lateRec.setExtensionId(EXT);
  const late = new CaptureSession({ cdp: fakeCdp({ existing: [sw, off] }), recorder: lateRec });
  await late.start();
  assert.ok(late.lateContexts().includes("offscreen"));
});

test("a late analyzer worker is incomplete too; a late service worker or page alone is not judged by this rule", () => {
  const w = report({
    setup: {
      ...SETUP,
      observedContexts: [...SETUP.observedContexts, "analyzer_worker"],
      enabledContexts: [...SETUP.enabledContexts, "analyzer_worker"],
      lateContexts: ["analyzer_worker"],
    },
  });
  assert.equal(w.outcome, "incomplete");
  const ok = report({ setup: { ...SETUP, lateContexts: ["service_worker", "page"] } });
  assert.equal(ok.outcome, "complete");
});

test("a request from a target whose url was never learned (context other, empty url) makes the phase incomplete instead of hiding", () => {
  const stale = analysis({
    requests: [
      req({
        t: 81_000,
        context: "other",
        targetUrl: "",
        local: true,
        scheme: "chrome-extension:",
        host: EXT,
        url: offscreenUrl,
      }),
    ],
  });
  const r = report({ phases: [idle(), lookup(), stale] });
  assert.equal(r.outcome, "incomplete");
  assert.ok(r.incompleteReasons.some((x) => /url was never learned/.test(x)));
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

test("a request from an `other` target with a KNOWN url is not the stale-url rule", () => {
  const known = analysis({
    requests: [
      req({
        t: 81_000,
        context: "other",
        targetUrl: "about:blank",
        local: true,
        scheme: "about:",
        host: "",
        url: "about:blank",
      }),
    ],
  });
  const r = report({ phases: [idle(), lookup(), known] });
  assert.ok(!r.incompleteReasons.some((x) => /url was never learned/.test(x)));
});
