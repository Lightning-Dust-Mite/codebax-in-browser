import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReport,
  dayOf,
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
  PAGE_TITLE,
  PLANNED,
  parseLatestLine,
} from "./optionsJourney.mjs";

const SHA_A = "1234567890abcdef1234567890abcdef12345678";
const SHA_B = "fedcba9876543210fedcba9876543210fedcba98";
const T1 = Date.UTC(2026, 11, 28, 10);
const T2 = Date.UTC(2026, 11, 29, 1);
const records = [
  { repoId: 7001, sha: SHA_A, createdAt: T1, lastUsed: T1 },
  { repoId: 7002, sha: SHA_B, createdAt: T1, lastUsed: T2 },
];
const expA = expectedLatest(records, 7001, SHA_A);
const expB = expectedLatest(records, 7002, SHA_B);
const section = (id, sha7, lang = "TypeScript", d1 = "2026-12-28", d2 = "2026-12-28") => ({
  heading: `Repository ${id}`,
  latest: `Latest indexed: ${sha7} · ${lang} · indexed ${d1} · last used ${d2}`,
  clearLabel: `Clear Repository ${id}`,
});
const both = () => ({
  title: PAGE_TITLE,
  h1: PAGE_TITLE,
  sections: [section(7001, "1234567"), section(7002, "fedcba9", "TypeScript", "2026-12-28", "2026-12-29")],
  buttons: [],
  alerts: [],
});
const onlyB = () => ({ ...both(), sections: [both().sections[1]] });
const byId = (rows, id) => rows.find((r) => r.id === id);

test("parseLatestLine reads the page's line and rejects anything else", () => {
  assert.deepEqual(parseLatestLine(section(7001, "1234567").latest), {
    sha7: "1234567",
    language: "TypeScript",
    indexed: "2026-12-28",
    lastUsed: "2026-12-28",
  });
  assert.equal(parseLatestLine("Latest indexed: 12345 · TypeScript"), null);
  assert.equal(parseLatestLine(null), null);
});

test("expectedLatest takes its days from the stored record, not the clock", () => {
  assert.equal(dayOf(T2), "2026-12-29");
  assert.deepEqual(expB, {
    repoId: 7002,
    sha7: "fedcba9",
    language: "TypeScript",
    indexed: "2026-12-28",
    lastUsed: "2026-12-29",
  });
  assert.equal(expectedLatest(records, 7003, SHA_A), null);
});

test("judgeInventory passes the seeded page, in any order", () => {
  const snap = both();
  snap.sections.reverse();
  assert.ok(judgeInventory(snap, [expA, expB]).every((r) => r.result === "PASS"));
});

test("judgeInventory ignores the Index job section but still fails a missing or extra repository", () => {
  const job = { heading: "Index job", latest: null, clearLabel: null };
  const withJob = (sections) => ({ ...both(), sections });
  const ok = judgeInventory(withJob([job, ...both().sections]), [expA, expB]);
  assert.equal(byId(ok, "lists-both-repositories").result, "PASS");
  assert.equal(
    byId(judgeInventory(withJob([job, both().sections[1]]), [expA, expB]), "lists-both-repositories").result,
    "FAIL",
  );
  const extra = withJob([job, ...both().sections, section(7003, "abcdef0")]);
  assert.equal(byId(judgeInventory(extra, [expA, expB]), "lists-both-repositories").result, "FAIL");
});

test("judgeInventory fails a missing repository, a wrong sha7, an unknown language, a wrong day and an unnamed clear button", () => {
  assert.equal(byId(judgeInventory(onlyB(), [expA, expB]), "lists-both-repositories").result, "FAIL");
  const wrongSha = both();
  wrongSha.sections[0] = section(7001, "abcdef0");
  assert.equal(byId(judgeInventory(wrongSha, [expA, expB]), "latest-line-per-repository").result, "FAIL");
  const unknown = both();
  unknown.sections[0] = section(7001, "1234567", "unknown");
  assert.equal(byId(judgeInventory(unknown, [expA, expB]), "latest-line-per-repository").result, "FAIL");
  const wrongDay = both();
  wrongDay.sections[1] = section(7002, "fedcba9", "TypeScript", "2026-12-28", "2026-12-28");
  assert.equal(byId(judgeInventory(wrongDay, [expA, expB]), "latest-line-per-repository").result, "FAIL");
  const unnamed = both();
  unnamed.sections[0].clearLabel = "Clear this repository";
  assert.equal(byId(judgeInventory(unnamed, [expA, expB]), "clear-buttons-named-per-repository").result, "FAIL");
});

test("judgeOpened fails a wrong title and an empty launch list", () => {
  assert.equal(judgeOpened([both(), both()]).result, "PASS");
  assert.equal(judgeOpened([both(), { ...both(), title: "x" }]).result, "FAIL");
  assert.equal(judgeOpened([]).result, "FAIL");
});

test("judgeBuildRevision records the build line of each launch and passes only a consistent, well-formed answer", () => {
  const at = (build) => ({ ...both(), build });
  const shown = judgeBuildRevision([at("Build 4ca19efb4dcc"), at("Build 4ca19efb4dcc")]);
  assert.equal(shown.result, "PASS");
  assert.deepEqual(shown.detail.revisions, ["4ca19efb4dcc", "4ca19efb4dcc"]);
  const none = judgeBuildRevision([at(null), both()]);
  assert.equal(none.result, "PASS");
  assert.deepEqual(none.detail.revisions, [null, null]);
  assert.equal(judgeBuildRevision([at("Build 4ca19efb4dcc"), at(null)]).result, "FAIL");
  assert.equal(judgeBuildRevision([at("Build 4ca19efb4dcc"), at("Build aaaaaaaaaaaa")]).result, "FAIL");
  assert.equal(judgeBuildRevision([at("Build 4ca19efb4d")]).result, "FAIL");
  assert.equal(judgeBuildRevision([at("build 4ca19efb4dcc")]).result, "FAIL");
  assert.equal(judgeBuildRevision([]).result, "FAIL");
});

const optionsReq = (launch, extra = {}) => ({
  launch,
  local: true,
  context: "extension_page",
  type: "Document",
  method: "GET",
  url: "chrome-extension://abc/options.html",
  ...extra,
});
const fp = { count: 2, sha256: "aa" };
const open = (launch, extra = {}) => ({
  launch,
  createsBefore: 0,
  createsAfter: 0,
  contexts: 0,
  fpBefore: fp,
  fpAfter: fp,
  ...extra,
});
const quiet = (requests, opens) => judgeQuiet({ requests, launches: 2, opens });

test("judgeQuiet passes local requests only, with the page's own request seen in every launch", () => {
  const rows = quiet([optionsReq(1), optionsReq(2)], [open(1), open(2)]);
  assert.ok(rows.every((r) => r.result === "PASS"));
});

test("judgeQuiet fails a 127.0.0.1 request made by the extension page", () => {
  const bad = optionsReq(1, { local: false, type: "Fetch", url: "http://127.0.0.1:1/x" });
  const rows = quiet([optionsReq(1), optionsReq(2), bad], [open(1), open(2)]);
  assert.equal(byId(rows, "open-makes-no-network-request").result, "FAIL");
});

test("judgeQuiet ignores the browser's own chrome:// WebUI loads but not a chrome:// request from the extension page or a tab", () => {
  const ui = { local: false, context: "other", type: "Script", url: "chrome://resources/js/load_time_data.js" };
  const ok = quiet([optionsReq(1), optionsReq(2), ui], [open(1), open(2)]);
  assert.equal(byId(ok, "open-makes-no-network-request").result, "PASS");
  for (const context of ["extension_page", "page", "service_worker"]) {
    const bad = quiet([optionsReq(1), optionsReq(2), { ...ui, context }], [open(1), open(2)]);
    assert.equal(byId(bad, "open-makes-no-network-request").result, "FAIL", context);
  }
});

test("judgeQuiet is vacuous, hence FAIL, when options.html was never seen in a launch", () => {
  assert.equal(byId(quiet([optionsReq(1)], [open(1), open(2)]), "open-makes-no-network-request").result, "FAIL");
  assert.equal(
    byId(quiet([optionsReq(1, { context: "page" }), optionsReq(2)], [open(1)]), "open-makes-no-network-request").result,
    "FAIL",
  );
});

test("judgeQuiet fails an offscreen creation, a live offscreen context, a changed store and an unmeasured launch 1", () => {
  const reqs = [optionsReq(1), optionsReq(2)];
  assert.equal(byId(quiet(reqs, [open(1, { createsAfter: 1 })]), "open-starts-no-indexing").result, "FAIL");
  assert.equal(byId(quiet(reqs, [open(1, { contexts: 1 })]), "open-starts-no-indexing").result, "FAIL");
  assert.equal(
    byId(quiet(reqs, [open(1, { fpAfter: { count: 2, sha256: "bb" } })]), "open-starts-no-indexing").result,
    "FAIL",
  );
  assert.equal(
    byId(quiet(reqs, [open(1, { createsBefore: null }), open(2)]), "open-starts-no-indexing").result,
    "FAIL",
  );
  assert.equal(
    byId(quiet(reqs, [open(1), open(2, { createsBefore: null })]), "open-starts-no-indexing").result,
    "PASS",
  );
});

const confirm = () => ({
  buttons: [{ text: "Refresh" }, { text: "Confirm clear all" }, { text: "Cancel" }],
  alerts: ["Clear all 2 stored snapshots? This cannot be undone."],
});
const cancelled = () => ({ ...both(), buttons: [{ text: "Refresh" }, { text: "Clear all" }] });

test("judgeConfirmAll passes the in-page question and a cancel that changes nothing", () => {
  assert.equal(
    judgeConfirmAll({ confirm: confirm(), afterCancel: cancelled(), dialogs: [], entryCount: 2 }).result,
    "PASS",
  );
});

test("judgeConfirmAll fails a browser dialog, a missing button, a missing alert and a changed list", () => {
  const run = (o) =>
    judgeConfirmAll({ confirm: confirm(), afterCancel: cancelled(), dialogs: [], entryCount: 2, ...o }).result;
  assert.equal(run({ dialogs: [{ type: "confirm" }] }), "FAIL");
  assert.equal(run({ confirm: { ...confirm(), buttons: [{ text: "Cancel" }] } }), "FAIL");
  assert.equal(run({ confirm: { ...confirm(), alerts: [] } }), "FAIL");
  assert.equal(run({ afterCancel: onlyB() }), "FAIL");
});

test("judgeClearOne passes when only B remains and fails when A stays or B is missing", () => {
  assert.equal(judgeClearOne({ after: onlyB(), expectedB: expB }).result, "PASS");
  assert.equal(judgeClearOne({ after: both(), expectedB: expB }).result, "FAIL");
  assert.equal(judgeClearOne({ after: { ...both(), sections: [] }, expectedB: expB }).result, "FAIL");
});

test("judgeRestart passes when B is listed and A is not, and fails otherwise", () => {
  assert.equal(judgeRestart({ after: onlyB(), expectedB: expB }).result, "PASS");
  assert.equal(judgeRestart({ after: both(), expectedB: expB }).result, "FAIL");
  assert.equal(judgeRestart({ after: { ...both(), sections: [] }, expectedB: expB }).result, "FAIL");
});

test("buildReport: a missing planned id fails the report, and so does a driver error", () => {
  const rows = PLANNED.map((id) => ({ id, result: "PASS", detail: {} }));
  assert.equal(buildReport({ rows }).verdict, "PASS");
  const short = buildReport({ rows: rows.slice(1) });
  assert.equal(short.verdict, "FAIL");
  assert.deepEqual(short.failed, [PLANNED[0]]);
  assert.equal(buildReport({ rows, errors: ["driver: x"] }).verdict, "FAIL");
  assert.equal(buildReport({ rows: [{ ...rows[0], result: "FAIL" }, ...rows.slice(1)] }).verdict, "FAIL");
});

test("judgeJobPanel passes a read job state and fails a failed read, a missing panel and a missing state", () => {
  const snap = (job) => ({ ...both(), job });
  assert.equal(judgeJobPanel(snap(["State: unknown"])).result, "PASS");
  assert.equal(judgeJobPanel(snap(["State: ready", "Unit: files"])).result, "PASS");
  assert.equal(
    judgeJobPanel(snap(["State: unknown", "The job could not be read from the background worker.", "To retry"])).result,
    "FAIL",
  );
  assert.equal(judgeJobPanel(snap(["Index job: reading…"])).result, "FAIL");
  assert.equal(judgeJobPanel(snap(null)).result, "FAIL");
  assert.equal(judgeJobPanel(both()).result, "FAIL");
});

test("judgeStatsPanel passes the counter lines and fails a failed read, a missing panel and a partial panel", () => {
  const snap = (stats) => ({ ...both(), stats });
  const lines = (rate) => [
    "Cache hits: 0",
    "Cache misses: 0",
    rate,
    "Evictions: 0",
    "Last build: none since the worker started",
  ];
  assert.equal(judgeStatsPanel(snap(lines("Hit rate: no samples"))).result, "PASS");
  assert.equal(judgeStatsPanel(snap(lines("Hit rate: 62.5%"))).result, "PASS");
  assert.equal(judgeStatsPanel(snap(lines("Hit rate: NaN%"))).result, "FAIL");
  assert.equal(
    judgeStatsPanel(snap(["The counters could not be read from the background worker.", "Storage used: 0 B of 1 GiB"]))
      .result,
    "FAIL",
  );
  assert.equal(judgeStatsPanel(snap(["Cache diagnostics: reading…"])).result, "FAIL");
  assert.equal(judgeStatsPanel(snap(["Cache hits: 0", "Cache misses: 0"])).result, "FAIL");
  assert.equal(judgeStatsPanel(snap(null)).result, "FAIL");
  assert.equal(judgeStatsPanel(both()).result, "FAIL");
});

const PUB = "B".repeat(87);
const goodPre = () => ({ stored: true, privateExtractable: false, pub: PUB, sig: "s".repeat(86) });
const goodCtx = () => ({
  found: true,
  privateExtractable: false,
  pub: PUB,
  newSigVerifies: true,
  oldSigVerifies: true,
});
const proof = (over = {}) => ({ pre: goodPre(), page: goodCtx(), sw: { ...goodCtx(), deleted: true }, ...over });

test("judgeProofKeyPersists passes when every check holds in both contexts", () => {
  assert.equal(judgeProofKeyPersists(proof()).result, "PASS");
  assert.ok(PLANNED.includes("proof-key-persists-across-restart"));
});

test("judgeProofKeyPersists fails each broken check, a different key, a missing context and missing data", () => {
  const sw = (o) => ({ ...goodCtx(), deleted: true, ...o });
  const cases = {
    "extractable page key": proof({ page: { ...goodCtx(), privateExtractable: true } }),
    "extractable sw key": proof({ sw: sw({ privateExtractable: true }) }),
    "page key not found": proof({ page: { ...goodCtx(), found: false } }),
    "sw key not found": proof({ sw: sw({ found: false }) }),
    "page other public key": proof({ page: { ...goodCtx(), pub: "C".repeat(87) } }),
    "sw other public key": proof({ sw: sw({ pub: "C".repeat(87) }) }),
    "page new signature": proof({ page: { ...goodCtx(), newSigVerifies: false } }),
    "sw old signature": proof({ sw: sw({ oldSigVerifies: false }) }),
    "database not deleted": proof({ sw: { ...goodCtx(), deleted: false } }),
    "service worker not running": proof({ sw: null }),
    "page not evaluated": proof({ page: null }),
    "nothing stored before": proof({ pre: { ...goodPre(), stored: false } }),
    "no pre data": proof({ pre: null }),
    "pre key extractable": proof({ pre: { ...goodPre(), privateExtractable: true } }),
    "empty pre object": proof({ pre: {} }),
    "all missing": { pre: null, page: null, sw: null },
    "unreported fields": proof({ page: { found: true }, sw: { found: true, deleted: true } }),
  };
  for (const [name, input] of Object.entries(cases)) assert.equal(judgeProofKeyPersists(input).result, "FAIL", name);
});
