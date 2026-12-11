import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReport,
  CONTROL,
  evaluate,
  judgeControl,
  judgeEffects,
  NOT_RUN,
  PLAN,
  PLANNED_IDS,
  reportPasses,
  reportProblems,
  stateProblems,
} from "./forgedMessages.mjs";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const ALLOWED = ["api.github.com", "codeload.github.com"];
const state = (over = {}) => ({
  marker: "m-1",
  idb: [{ name: "codebax-shards", version: 1, stores: [{ name: "shards", count: 2, keysSha256: "aa" }] }],
  offscreenDocuments: 0,
  offscreenTargets: 0,
  prototypePolluted: false,
  ...over,
});

/** A synthetic outcome that satisfies the case's expectation. */
function goodOutcome(def) {
  const e = def.expect;
  const n = def.multi?.length ?? 1;
  if (e.type === "reply-rejected") {
    const reply = e.reasons.length === 0 ? null : { ok: false, reason: e.reasons[0] };
    return {
      kind: "replies",
      replies: Array.from({ length: n }, () =>
        reply === null ? { kind: "no-reply", error: null } : { kind: "reply", reply },
      ),
    };
  }
  if (e.type === "reply-ok")
    return {
      kind: "replies",
      replies: Array.from({ length: n }, () => ({ kind: "reply", reply: { ok: true, jobId: "j", ...e.match[0] } })),
    };
  if (e.type === "no-receiver") return { kind: "dispatched", count: 3, anyTrusted: false, lazyResourceEntries: 0 };
  if (e.type === "api-absent") return { kind: "api-absent", detail: "typeof chrome.runtime.sendMessage = undefined" };
  if (e.type === "fetch-blocked") return { kind: "fetches", results: [{ file: "lazy.js", outcome: "rejected" }] };
  return {
    kind: "frames",
    reports: [{ origin: "https://x", sendMessageType: "undefined", sendResult: null }],
    subframeExtensionContexts: 0,
  };
}

const mkCase = (id, i, outcome, over = {}) => ({
  id,
  ran: true,
  startedAt: 1000 + i * 100,
  endedAt: 1050 + i * 100,
  outcome,
  before: state(),
  after: state(),
  requests: [],
  serverRequests: [],
  ...over,
});
const mkControl = (i, over = {}) => ({
  ...mkCase(CONTROL.id, i, { kind: "replies", replies: [{ kind: "reply", reply: { ok: true, status: "unindexed" } }] }),
  requests: [
    {
      t: 1000 + i * 100 + 10,
      context: "service_worker",
      scheme: "https:",
      host: "api.github.com",
      method: "GET",
      url: "https://api.github.com/x",
    },
  ],
  serverRequests: [{ t: 1000 + i * 100 + 11, host: "api.github.com", method: "GET", path: "/x" }],
  ...over,
});
const goodEvidence = () => ({
  allowedHosts: ALLOWED,
  setup: { extensionId: EXT, fixture: "f" },
  cases: PLAN.map((d, i) => mkCase(d.id, i, goodOutcome(d))),
  control: mkControl(PLAN.length),
  captureErrors: [],
});
const report = (ev = goodEvidence()) =>
  buildReport({
    build: {},
    params: {},
    env: {},
    setup: ev.setup,
    allowedHosts: ev.allowedHosts,
    cases: ev.cases,
    control: ev.control,
    captureErrors: ev.captureErrors,
    startedAt: "a",
    finishedAt: "b",
  });
const caseOf = (ev, id) => ev.cases.find((c) => c.id === id);
const clone = (x) => JSON.parse(JSON.stringify(x));

test("plan: ids unique, grouped a-f, every case cites code and states an expectation", () => {
  assert.equal(new Set(PLANNED_IDS).size, PLANNED_IDS.length);
  for (const g of "abcdef")
    assert.ok(
      PLAN.some((c) => c.group === g),
      `group ${g}`,
    );
  for (const c of PLAN) {
    assert.ok(c.surface.length > 0 && c.surface.every((s) => /\.ts/.test(s)), c.id);
    assert.ok(c.expect?.type, c.id);
    if (c.world === "isolated") assert.ok(c.expr !== undefined || c.multi?.length > 0, c.id);
  }
  assert.ok(NOT_RUN.length >= 5 && NOT_RUN.every((n) => n.reason && n.surface));
});

test("a faithful run is complete with zero violations and passes the done-check", () => {
  const r = report();
  assert.equal(r.outcome, "complete", JSON.stringify(r.incompleteReasons));
  assert.deepEqual(r.violations, []);
  assert.deepEqual(reportProblems(r), []);
  assert.equal(reportPasses(r), true);
  assert.ok(r.verdicts.every((v) => v.status === "PASS"));
  assert.equal(r.controlVerdict.status, "PASS");
});

test("a forged message that is accepted is a violation", () => {
  const ev = goodEvidence();
  caseOf(ev, "d5-href-wrong-type").outcome.replies[0] = { kind: "reply", reply: { ok: true, status: "indexed" } };
  const r = report(ev);
  assert.equal(
    r.violations.some((v) => v.case === "d5-href-wrong-type" && /ACCEPTED/.test(v.detail)),
    true,
  );
  assert.equal(reportPasses(r), false);
});

test("a forged message that changes worker state is a violation (store entry, offscreen, pollution, restart)", () => {
  for (const [what, after] of [
    [
      "entry",
      state({
        idb: [{ name: "codebax-shards", version: 1, stores: [{ name: "shards", count: 3, keysSha256: "bb" }] }],
      }),
    ],
    ["offscreen", state({ offscreenDocuments: 1 })],
    ["target", state({ offscreenTargets: 1 })],
    ["pollution", state({ prototypePolluted: true })],
    ["restart", state({ marker: "m-2" })],
  ]) {
    const ev = goodEvidence();
    caseOf(ev, "d8-proto-keys-shard").after = after;
    const r = report(ev);
    assert.equal(
      r.violations.some((v) => v.case === "d8-proto-keys-shard"),
      true,
      what,
    );
  }
});

test("a request or a server hit inside a forged case's window is a violation; the b3 extension-url fetches are tolerated only there", () => {
  const rq = (over = {}) => ({
    t: 0,
    context: "service_worker",
    scheme: "https:",
    host: "api.github.com",
    method: "GET",
    url: "https://api.github.com/x",
    ...over,
  });
  let ev = goodEvidence();
  const c = caseOf(ev, "d1-unknown-kind");
  c.requests = [rq({ t: c.startedAt + 1 })];
  assert.equal(
    report(ev).violations.some((v) => /request\(s\) recorded/.test(v.detail)),
    true,
  );
  ev = goodEvidence();
  caseOf(ev, "d1-unknown-kind").serverRequests = [{ t: 1, host: "api.github.com", method: "GET", path: "/" }];
  assert.equal(
    report(ev).violations.some((v) => /fixture server/.test(v.detail)),
    true,
  );
  const b3 = PLAN.find((d) => d.id === "b3-evil-origin-extension-urls");
  const ext = {
    t: 0,
    context: "page",
    scheme: "chrome-extension:",
    host: EXT,
    method: "GET",
    url: `chrome-extension://${EXT}/lazy.js`,
  };
  const recorded = { ...ext, host: "invalid", url: "chrome-extension://invalid/" };
  const fx = (def, requests, extra = {}) => judgeEffects(def, mkCase(def.id, 0, {}, { requests, ...extra }), EXT);
  const four = (r) => [r, r, r, r];
  assert.deepEqual(fx(b3, four(recorded)), []);
  assert.deepEqual(fx(b3, four(ext)), []);
  // negatives: every deviation from the planned, blocked, page-context probes still fails
  assert.equal(fx(b3, [...four(recorded), rq()]).length > 0, true, "extra https request");
  assert.equal(fx(b3, [...four(recorded), { ...recorded, scheme: "http:", url: "http://invalid/" }]).length > 0, true);
  assert.equal(
    fx(b3, four(recorded), { serverRequests: [{ t: 1, host: "x", method: "GET", path: "/" }] }).length > 0,
    true,
  );
  assert.equal(fx(b3, [...four(recorded), recorded]).length > 0, true, "more requests than probes");
  assert.equal(fx(b3, four(recorded).slice(0, 3)).length > 0, true, "fewer requests than probes");
  assert.equal(fx(PLAN[0], four(recorded)).length > 0, true, "other case id");
  assert.equal(fx(b3, four({ ...recorded, context: "service_worker" })).length > 0, true, "non-page context");
  assert.equal(fx(b3, four({ ...recorded, host: "other.example" })).length > 0, true, "foreign host");
});

test("a delayed state change between two cases is a violation", () => {
  const ev = goodEvidence();
  caseOf(ev, "d3-string-for-object").before = state({ offscreenDocuments: 0, idb: [] });
  assert.equal(
    report(ev).violations.some((v) => /outside any case window/.test(v.detail)),
    true,
  );
});

test("a missing, duplicated, extra or reordered case makes the report incomplete", () => {
  let ev = goodEvidence();
  ev.cases = ev.cases.filter((c) => c.id !== "f3-stale-status");
  const r = report(ev);
  assert.equal(r.outcome, "incomplete");
  assert.ok(r.incompleteReasons.some((x) => /f3-stale-status missing/.test(x)));
  assert.equal(r.verdicts.find((v) => v.id === "f3-stale-status").status, "NOT_RUN");
  ev = goodEvidence();
  ev.cases.push(clone(ev.cases[0]));
  assert.ok(report(ev).incompleteReasons.some((x) => /duplicate case/.test(x)));
  ev = goodEvidence();
  ev.cases.push({ ...clone(ev.cases[0]), id: "zz-extra" });
  assert.ok(report(ev).incompleteReasons.some((x) => /unexpected case/.test(x)));
  ev = goodEvidence();
  [ev.cases[0], ev.cases[1]] = [ev.cases[1], ev.cases[0]];
  assert.ok(report(ev).incompleteReasons.some((x) => /planned order/.test(x)));
});

test("a case that did not run, has no window or malformed state is incomplete, never PASS", () => {
  let ev = goodEvidence();
  caseOf(ev, "a1-window-postmessage").ran = false;
  assert.equal(report(ev).outcome, "incomplete");
  ev = goodEvidence();
  delete caseOf(ev, "a1-window-postmessage").before;
  assert.equal(report(ev).outcome, "incomplete");
  ev = goodEvidence();
  caseOf(ev, "a2-synthetic-intent-events").endedAt = caseOf(ev, "a2-synthetic-intent-events").startedAt;
  assert.equal(report(ev).outcome, "incomplete");
  ev = goodEvidence();
  caseOf(ev, "a2-synthetic-intent-events").startedAt = caseOf(ev, "a1-window-postmessage").endedAt;
  assert.ok(report(ev).incompleteReasons.some((x) => /overlaps/.test(x)));
  assert.deepEqual(stateProblems(state()), []);
  assert.notDeepEqual(stateProblems({ ...state(), idb: "x" }), []);
});

test("a failing, missing or unproven control makes the report incomplete", () => {
  let ev = goodEvidence();
  ev.control.outcome.replies[0].reply = { ok: false, reason: "unavailable" };
  const r = report(ev);
  assert.equal(r.outcome, "incomplete");
  assert.equal(r.controlVerdict.status, "FAIL");
  ev = goodEvidence();
  ev.control = { id: CONTROL.id, ran: false };
  assert.equal(report(ev).outcome, "incomplete");
  ev = goodEvidence();
  ev.control.serverRequests = [];
  assert.ok(report(ev).incompleteReasons.some((x) => /no request/.test(x)));
  ev = goodEvidence();
  ev.control.requests[0].host = "evil.example";
  assert.ok(judgeControl(ev.control, ALLOWED).some((x) => /non-allowlisted/.test(x)));
  ev = goodEvidence();
  ev.control.after = state({ offscreenDocuments: 1 });
  assert.equal(report(ev).outcome, "incomplete");
});

test("external senders: an answer, a readable extension file or a sub-frame that can address the extension is a violation", () => {
  let ev = goodEvidence();
  caseOf(ev, "b2-evil-origin-sendmessage").outcome = { kind: "reply", reply: { ok: true } };
  assert.ok(report(ev).violations.some((v) => /ANSWERED AN EXTERNAL/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "b3-evil-origin-extension-urls").outcome.results.push({
    file: "options.html",
    outcome: "resolved",
    status: 200,
  });
  assert.ok(report(ev).violations.some((v) => /readable from another origin/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "c1-same-origin-subframe").outcome.reports[0].sendMessageType = "function";
  assert.ok(report(ev).violations.some((v) => /sub-frame could address/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "c2-cross-origin-subframe").outcome.subframeExtensionContexts = 1;
  assert.ok(report(ev).violations.some((v) => /sub-frames/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "a2-synthetic-intent-events").outcome.lazyResourceEntries = 1;
  assert.ok(report(ev).violations.some((v) => /lazy chunk/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "a2-synthetic-intent-events").outcome.anyTrusted = true;
  assert.ok(report(ev).violations.some((v) => /isTrusted/.test(v.detail)));
});

test("replies: wrong reason, non-object, analyzer-channel reply and a build error are not accepted silently", () => {
  let ev = goodEvidence();
  caseOf(ev, "e2-other-page-names-this-href").outcome.replies[0].reply = { ok: false, reason: "stale" };
  assert.ok(report(ev).violations.some((v) => /unexpected refusal reason/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "e1-analyzer-channel-from-content-script").outcome.replies[0] = {
    kind: "reply",
    reply: { ok: false, reason: "bad-href" },
  };
  assert.ok(report(ev).violations.some((v) => /unexpected refusal reason/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "d1-unknown-kind").outcome.replies[0] = { kind: "build-error", error: "x" };
  assert.ok(report(ev).violations.some((v) => /no reply\/no-reply/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "d4-array-null-number").outcome.replies.pop();
  assert.ok(report(ev).violations.some((v) => /one outcome per sent message/.test(v.detail)));
  ev = goodEvidence();
  caseOf(ev, "f1-stale-cancel-other-tab").outcome.replies[0].reply = { ok: true, status: "cancel", outcome: "acked" };
  assert.ok(report(ev).violations.some((v) => /unexpected reply/.test(v.detail)));
});

test("a hand-edited report is rejected: flipped outcome, dropped violation, edited evidence, forged digest, edited verdict or plan", () => {
  const ev = goodEvidence();
  caseOf(ev, "d1-unknown-kind").outcome.replies[0].reply = { ok: true };
  const bad = report(ev);
  assert.equal(reportPasses(bad), false);
  const drop = clone(bad);
  drop.violations = [];
  assert.ok(reportProblems(drop).some((p) => /stored violations/.test(p)));
  const flip = clone(report());
  flip.outcome = "incomplete";
  assert.ok(reportProblems(flip).some((p) => /stored outcome/.test(p)));
  const edited = clone(bad);
  edited.evidence.cases.find((c) => c.id === "d1-unknown-kind").outcome.replies[0].reply = {
    ok: false,
    reason: "bad-request",
  };
  assert.ok(reportProblems(edited).some((p) => /digest/.test(p)));
  edited.violations = [];
  edited.verdicts = report().verdicts;
  assert.equal(reportPasses(edited), false);
  const recomputed = clone(edited);
  recomputed.digest = report(recomputed.evidence).digest;
  assert.equal(
    reportPasses(recomputed),
    true,
    "an unkeyed digest recomputed over doctored evidence passes: provenance is the lane, stated in limitations",
  );
  const verdict = clone(bad);
  verdict.verdicts.find((v) => v.id === "d1-unknown-kind").status = "PASS";
  assert.ok(reportProblems(verdict).some((p) => /verdicts/.test(p)));
  const plan = clone(report());
  plan.planned = plan.planned.slice(1);
  assert.ok(reportProblems(plan).some((p) => /planned case list/.test(p)));
  const nr = clone(report());
  nr.notRun = [];
  assert.ok(reportProblems(nr).some((p) => /NOT_RUN/.test(p)));
  const ctl = clone(report());
  ctl.controlVerdict.status = "FAIL";
  assert.ok(reportProblems(ctl).some((p) => /control verdict/.test(p)));
  for (const junk of [null, 1, {}, { schema: 1, kind: "forgedMessages", outcome: "complete", evidence: {} }])
    assert.equal(reportPasses(junk), false);
});

test("capture errors and a missing extension id make the report incomplete", () => {
  let ev = goodEvidence();
  ev.captureErrors = ["driver: x"];
  assert.equal(report(ev).outcome, "incomplete");
  ev = goodEvidence();
  ev.setup.extensionId = "short";
  assert.equal(report(ev).outcome, "incomplete");
  ev = goodEvidence();
  ev.allowedHosts = [];
  assert.equal(evaluate(ev).outcome, "incomplete");
});

test("an offscreen document or a polluted prototype that was already present before the case is still a violation", () => {
  for (const s of [
    state({ offscreenDocuments: 1 }),
    state({ offscreenTargets: 1 }),
    state({ prototypePolluted: true }),
  ]) {
    const ev = goodEvidence();
    const c = caseOf(ev, "d1-unknown-kind");
    c.before = s;
    c.after = s;
    ev.cases[ev.cases.indexOf(c) - 1].after = s;
    const r = report(ev);
    assert.equal(
      r.violations.some((v) => v.case === "d1-unknown-kind" && /offscreen|polluted/.test(v.detail)),
      true,
    );
  }
});
