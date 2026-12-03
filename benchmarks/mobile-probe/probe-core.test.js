const assert = require("node:assert/strict");
const { test } = require("node:test");
const C = require("./probe-core.js");

const okReport = () => ({
  schema: C.REPORT_SCHEMA,
  variant: "default",
  durationMs: 1200,
  environment: { userAgent: "ua", platform: "p", engine: "chromium", secureContext: true, crossOriginIsolated: false },
  results: C.EXPECTED_IDS.map((id) => C.makeResult(id, "SUPPORTED", "x")),
});
const okFile = () => ({
  schema: C.FILE_SCHEMA,
  environment: "desktop-proxy",
  engine: "chromium",
  date: "2026-12-03",
  note: "n",
  runs: [okReport()],
});

test("detectEngine maps user agents to engine families", () => {
  assert.equal(C.detectEngine("Mozilla/5.0 (X11) AppleWebKit/537.36 Chrome/143.0 Safari/537.36"), "chromium");
  assert.equal(C.detectEngine("Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0"), "gecko");
  assert.equal(C.detectEngine("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15"), "webkit");
  assert.equal(C.detectEngine("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 CriOS/140 Mobile/15E148 Safari/604.1"), "webkit");
  assert.equal(C.detectEngine("Mozilla/5.0 (iPhone) FxiOS/130 Safari/605"), "webkit");
  assert.equal(C.detectEngine(""), "unknown");
  assert.equal(C.detectEngine(undefined), "unknown");
});

test("runCheck converts throws, rejections and bad return values to ERROR", async () => {
  const thrown = await C.runCheck("a", () => {
    throw new TypeError("boom");
  });
  assert.deepEqual([thrown.id, thrown.status], ["a", "ERROR"]);
  assert.match(thrown.detail, /TypeError: boom/);
  assert.equal((await C.runCheck("b", async () => Promise.reject(new Error("no")))).status, "ERROR");
  assert.equal((await C.runCheck("c", () => 5)).status, "ERROR");
  assert.equal((await C.runCheck("d", () => ({ status: "MAYBE" }))).status, "ERROR");
  assert.equal((await C.runCheck("e", () => C.makeResult("e", "NOT_APPLICABLE", "n"))).status, "NOT_APPLICABLE");
});

test("runCheck is bounded by its timeout", async () => {
  const t0 = Date.now();
  const r = await C.runCheck("slow", () => new Promise(() => {}), 50);
  assert.equal(r.status, "ERROR");
  assert.match(r.detail, /timeout/);
  assert.ok(Date.now() - t0 < 1000);
});

test("runChecks keeps input order and runs a failing check alongside good ones", async () => {
  const rs = await C.runChecks([
    { id: "x", fn: () => C.makeResult("x", "SUPPORTED", "") },
    { id: "y", fn: () => Promise.reject(new Error("e")) },
    { id: "z", fn: async () => C.makeResult("z", "UNSUPPORTED", "") },
  ]);
  assert.deepEqual(rs.map((r) => [r.id, r.status]), [["x", "SUPPORTED"], ["y", "ERROR"], ["z", "UNSUPPORTED"]]);
  assert.deepEqual(C.summarize(rs), { SUPPORTED: 1, UNSUPPORTED: 1, ERROR: 1, NOT_APPLICABLE: 0 });
});

test("validateReport accepts a complete report", () => {
  assert.deepEqual(C.validateReport(okReport()), { ok: true, errors: [] });
});

test("validateReport rejects structural problems", () => {
  const cases = [
    [(r) => { r.results[0].status = "PASS"; }, /invalid status/],
    [(r) => { r.results.push(r.results[0]); }, /duplicate id/],
    [(r) => { r.results.pop(); }, /missing expected id/],
    [(r) => { r.environment.engine = "ie"; }, /engine/],
    [(r) => { r.environment.secureContext = "yes"; }, /secureContext/],
    [(r) => { r.durationMs = 10001; }, /budget/],
    [(r) => { r.results[1].detail = 3; }, /detail/],
    [(r) => { r.schema = "other"; }, /schema/],
  ];
  for (const [mutate, pattern] of cases) {
    const r = okReport();
    mutate(r);
    const v = C.validateReport(r);
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => pattern.test(e)), `${pattern} in ${v.errors}`);
  }
  assert.equal(C.validateReport(null).ok, false);
  assert.equal(C.validateReport("x").ok, false);
});

test("validateResultFile requires a known environment label and valid runs", () => {
  assert.equal(C.validateResultFile(okFile()).ok, true);
  const bad = okFile();
  bad.environment = "mobile";
  assert.match(C.validateResultFile(bad).errors.join("|"), /environment invalid/);
  const bad2 = okFile();
  bad2.runs[0].results.pop();
  assert.match(C.validateResultFile(bad2).errors.join("|"), /runs\[0\]: missing expected id/);
  const bad3 = okFile();
  bad3.date = "12/03/2026";
  assert.equal(C.validateResultFile(bad3).ok, false);
  assert.equal(C.validateResultFile(undefined).ok, false);
});
