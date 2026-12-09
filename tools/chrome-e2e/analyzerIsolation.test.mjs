import assert from "node:assert/strict";
import { test } from "node:test";
import { ANALYZER_PHASES, analyzerIsolation } from "./lib.mjs";

const row = (over) => ({
  phase: "analysis",
  targetType: "worker",
  url: "chrome-extension://x/w.js",
  category: "extension",
  ...over,
});

test("analyzer phases are the TS and Python analysis phases, not the egress probes, controls or aftermath", () => {
  const yes = [
    "offscreen-create",
    "analysis",
    "python-analysis-0",
    "python-analysis-12",
    "python-analysis-after-cancel",
    "python-cancel",
    "python-cancel-busy",
  ];
  for (const p of yes) assert.equal(ANALYZER_PHASES(p), true, p);
  const no = [
    "controls",
    "egress-fetch",
    "egress-worker-spawn",
    "net-control-a",
    "post-net-control",
    "python-worker-negative-control",
    "python-after-negative-control",
    "python-lifecycle",
    "post-python",
    "analysis2",
    "xanalysis",
    "python-analysis-",
    "python-analysis-x",
    "python-analysis-1-extra",
    "xpython-analysis-1",
    "python-analysis-after-cancelx",
    "python-analysis-after-cancel-2",
    "python-cancel-busy2",
    "python-cancelled",
    "",
  ];
  for (const p of no) assert.equal(ANALYZER_PHASES(p), false, p);
});

test("PASS when the analyzer targets only touch the extension", () => {
  const r = analyzerIsolation([
    row({}),
    row({ category: "extension-blob" }),
    row({ phase: "python-analysis-1", category: "non-network", url: "data:," }),
  ]);
  assert.deepEqual({ v: r.verdict, o: r.observed, t: r.telemetry }, { v: "PASS", o: 3, t: 0 });
});

test("the headed browser's own UI resources are not analyzer traffic (seen in CI: chrome://theme on the omnibox popup)", () => {
  const ui = row({ targetType: "browser_ui", url: "chrome://theme/colors.css", category: "browser-internal-ui" });
  const r = analyzerIsolation([row({}), ui]);
  assert.deepEqual({ v: r.verdict, o: r.observed, u: r.browserUiIgnored }, { v: "PASS", o: 1, u: 1 });
  assert.equal(analyzerIsolation([row({}), { ...ui, category: "prohibited-host" }]).verdict, "FAIL");
});

test("browser UI rows alone are NOT_VERIFIED, never PASS", () => {
  const ui = row({ targetType: "browser_ui", url: "chrome://theme/colors.css", category: "browser-internal-ui" });
  for (const rows of [[ui], [ui, ui, ui]]) {
    const r = analyzerIsolation(rows);
    assert.deepEqual(
      { v: r.verdict, o: r.observed, u: r.browserUiIgnored },
      { v: "NOT_VERIFIED", o: 0, u: rows.length },
    );
  }
});

test("FAIL on any external request, even to the local fixture server, in an analyzer phase", () => {
  for (const category of ["prohibited-host", "fixture-server", "other-extension", "foreign-blob", "unparseable"]) {
    const r = analyzerIsolation([row({}), row({ category, url: "http://127.0.0.1:9/x" })]);
    assert.equal(r.verdict, "FAIL", category);
    assert.equal(r.violations.length, 1);
  }
});

test("telemetry-like external requests are counted", () => {
  const r = analyzerIsolation([row({ category: "prohibited-host", url: "https://sentry.example/collect" })]);
  assert.deepEqual({ v: r.verdict, t: r.telemetry }, { v: "FAIL", t: 1 });
});

test("the service worker is out of scope; probes in other phases are out of scope", () => {
  const r = analyzerIsolation([
    row({}),
    row({ targetType: "service_worker", category: "fixture-server", url: "http://127.0.0.1:9/snapshot" }),
    row({ phase: "egress-fetch", category: "fixture-server", url: "http://127.0.0.1:9/egress/fetch" }),
    row({ phase: "controls", category: "prohibited-host", url: "https://example.com/" }),
  ]);
  assert.deepEqual({ v: r.verdict, o: r.observed }, { v: "PASS", o: 1 });
});

test("NOT_VERIFIED when nothing was observed in the analyzer phases (never PASS)", () => {
  assert.equal(analyzerIsolation([]).verdict, "NOT_VERIFIED");
  assert.equal(
    analyzerIsolation([row({ phase: "controls" }), row({ targetType: "service_worker" })]).verdict,
    "NOT_VERIFIED",
  );
});
