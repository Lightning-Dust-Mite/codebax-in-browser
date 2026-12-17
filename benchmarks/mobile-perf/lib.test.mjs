import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  BUDGET_IDS,
  DEVICE_FIELDS,
  STATUS_WORDS,
  buildResult,
  formatSummary,
  percentile,
  profileNames,
  runSelfTest,
  summarize,
  validateResult,
} from "./lib.mjs";
import { execute, parseArgs } from "./run.mjs";

function fakeClock(step) {
  let t = 0;
  return () => {
    t += step;
    return t;
  };
}

test("percentile uses nearest rank", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4], 95), 4);
  assert.throws(() => percentile([], 50));
});

test("self-test with a fake clock is deterministic and monotonic", () => {
  const r = runSelfTest({ now: fakeClock(0.5), samples: 10 });
  assert.equal(r.clock_resolution_ms, 0.5);
  assert.equal(r.non_monotonic_count, 0);
  assert.equal(r.loop_jitter_ms, 0);
  assert.throws(() => runSelfTest({ samples: 1 }));
});

test("self-test counts a backwards clock", () => {
  const seq = [10, 11, 9];
  let i = 0;
  let last = 20;
  const now = () => (i < seq.length ? seq[i++] : (last += 1));
  const r = runSelfTest({ now, samples: 2 });
  assert.equal(r.non_monotonic_count, 1);
});

test("DESKTOP_PROXY result: all budgets and device fields NOT_RUN with owner and trigger", () => {
  const r = execute("DESKTOP_PROXY");
  assert.deepEqual(validateResult(r), []);
  for (const id of BUDGET_IDS) {
    assert.equal(r.budgets[id].status, "NOT_RUN");
    assert.ok(r.budgets[id].owner && r.budgets[id].trigger);
  }
  for (const f of DEVICE_FIELDS) assert.equal(r.device_fields[f].status, "NOT_RUN");
  assert.equal(r.harness_selftest.schema_round_trip, "PASS");
  assert.deepEqual(r.claims, { device_performance: false, battery: false, thermal: false });
  assert.equal(summarize(r).NOT_RUN, BUDGET_IDS.length + DEVICE_FIELDS.length);
});

test("every device profile yields a valid all-NOT_RUN record without a self-test", () => {
  for (const p of profileNames().filter((n) => n !== "DESKTOP_PROXY")) {
    const r = buildResult({ profile: p });
    assert.deepEqual(validateResult(r), []);
    assert.equal(r.environment_label, null);
    assert.equal(r.harness_selftest, null);
    assert.equal(summarize(r).PASS, 0);
  }
});

test("validator rejects unknown status words, verdicts without a device, and missing owner", () => {
  const base = () => buildResult({ profile: "DESKTOP_PROXY" });
  let r = base();
  r.budgets.B1.status = "DONE";
  assert.ok(validateResult(r).some((e) => e.includes("budgets.B1.status")));
  r = base();
  r.budgets.B2.status = "PASS";
  assert.ok(validateResult(r).some((e) => e.includes("budgets.B2")));
  r = base();
  delete r.device_fields.memory.owner;
  assert.ok(validateResult(r).some((e) => e.includes("owner and trigger")));
  r = base();
  r.device_fields.thermal_state.value = 41;
  assert.ok(validateResult(r).some((e) => e.includes("numeric")));
  r = base();
  r.claims.battery = true;
  assert.ok(validateResult(r).length > 0);
  r = base();
  delete r.budgets.B10;
  assert.ok(validateResult(r).some((e) => e.includes("B10")));
});

test("status vocabulary is exactly four words", () => {
  assert.deepEqual([...STATUS_WORDS], ["PASS", "FAIL", "NOT_RUN", "NOT_VERIFIED"]);
});

test("formatSummary states nothing was measured on a device", () => {
  assert.match(formatSummary(execute("DESKTOP_PROXY")), /NOT_RUN \(no device measured\)/);
});

test("parseArgs validates profile and out", () => {
  assert.deepEqual(parseArgs(["--profile", "DESKTOP_PROXY", "--out", "x.json"]), { profile: "DESKTOP_PROXY", out: "x.json" });
  assert.throws(() => parseArgs(["--out", "x.json"]));
  assert.throws(() => parseArgs(["--profile", "NOPE", "--out", "x"]));
  assert.throws(() => parseArgs(["--profile", "DESKTOP_PROXY"]));
  assert.throws(() => parseArgs(["--bogus"]));
});

test("CLI writes a valid JSON file and exits 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "cib65-"));
  const out = join(dir, "r.json");
  const run = spawnSync(process.execPath, [new URL("./run.mjs", import.meta.url).pathname, "--profile", "DESKTOP_PROXY", "--out", out]);
  assert.equal(run.status, 0);
  assert.deepEqual(validateResult(JSON.parse(readFileSync(out, "utf8"))), []);
  const bad = spawnSync(process.execPath, [new URL("./run.mjs", import.meta.url).pathname, "--profile", "X", "--out", out]);
  assert.equal(bad.status, 2);
});
