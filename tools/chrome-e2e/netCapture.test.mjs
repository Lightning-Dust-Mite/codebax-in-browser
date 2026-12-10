import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReport,
  classifyTarget,
  declaredHosts,
  evaluate,
  judgeIdle,
  judgeLookup,
  MIN_IDLE_MS,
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
const SETUP = { enabledContexts: ["page", "service_worker"], pageNavigationSeen: true };
const report = (over = {}) =>
  buildReport({
    build: {},
    params: {},
    env: {},
    phases: [idle(), lookup()],
    setup: SETUP,
    allowedHosts: ALLOWED,
    hostProblems: [],
    captureErrors: [],
    startedAt: "a",
    finishedAt: "b",
    ...over,
  });
const kinds = (vs) => vs.map((x) => x.kind).sort();

test("a clean idle + lookup run is complete with zero violations and passes the done-check", () => {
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
    "server-host-not-allowlisted",
  ]);
  // a local (data:) request is not a network request
  assert.deepEqual(judgeLookup(lookup({ requests: [req({ local: true, host: "", scheme: "data:" })] }), ALLOWED), []);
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
  const r = report({ phases: [idle({ requests: [req({ t: 30_000 })] }), lookup()] });
  assert.equal(r.outcome, "complete");
  assert.deepEqual(kinds(r.violations), ["idle-request"]);
  assert.equal(reportPasses(r), false);
});

// ---- outcome: complete only when every planned phase ran and was exercised -------------------------------------------------------------

test("a missing phase makes the report incomplete", () => {
  for (const phases of [[idle()], [lookup()], []]) {
    const r = report({ phases });
    assert.equal(r.outcome, "incomplete");
    assert.ok(r.incompleteReasons.some((x) => /missing/.test(x)));
    assert.equal(reportPasses(r), false);
  }
});

test("a duplicate or unknown phase makes the report incomplete", () => {
  assert.equal(report({ phases: [idle(), lookup(), idle()] }).outcome, "incomplete");
  assert.equal(report({ phases: [idle(), lookup(), { ...idle(), name: "extra" }] }).outcome, "incomplete");
});

test("an idle phase shorter than 60 s, or planned shorter than 60 s, is not in phase", () => {
  assert.equal(report({ phases: [idle({ endedAt: MIN_IDLE_MS - 1 }), lookup()] }).outcome, "incomplete");
  assert.equal(report({ phases: [idle({ plannedMs: 1000, endedAt: 1000 }), lookup()] }).outcome, "incomplete");
  assert.equal(report({ phases: [idle({ startedAt: 10, endedAt: 5 }), lookup()] }).outcome, "incomplete");
});

test("a lookup without a reply, or without any allowlisted service-worker request (a vacuous capture), is not in phase", () => {
  assert.equal(report({ phases: [idle(), lookup({ lookup: { replyReceived: false } })] }).outcome, "incomplete");
  assert.equal(report({ phases: [idle(), lookup({ requests: [] })] }).outcome, "incomplete");
  assert.equal(
    report({ phases: [idle(), lookup({ requests: [req({ t: 71_000, context: "page" })] })] }).outcome,
    "incomplete",
  );
  assert.equal(
    report({ phases: [idle(), lookup({ requests: [req({ t: 71_000, host: "evil.test" })] })] }).outcome,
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
    report({ phases: [idle({ requests: [] }), lookup({ requests: [req({ t: 71_000 }), req({ t: 99_000 })] })] })
      .outcome,
    "incomplete",
  );
});

// ---- hand-edited reports -----------------------------------------------------------------------------------------------------------

test("a hand-edited report is caught: outcome flipped to complete, violations emptied, a phase deleted, a request deleted", () => {
  const bad = report({ phases: [idle({ requests: [req({ t: 30_000 })] }), lookup()] });
  const emptied = { ...bad, violations: [] };
  assert.ok(reportProblems(emptied).some((x) => /stored violations/.test(x)));
  assert.equal(reportPasses(emptied), false);

  const missing = report({ phases: [idle()] });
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
