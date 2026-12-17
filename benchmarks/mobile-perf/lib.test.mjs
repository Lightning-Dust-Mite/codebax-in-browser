import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BUDGET_IDS,
  buildResult,
  DEVICE_FIELDS,
  formatSummary,
  notRunEntry,
  percentile,
  profileNames,
  runSelfTest,
  STATUS_WORDS,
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
  const now = () => {
    const v = i < seq.length ? seq[i] : 20 + i;
    i++;
    return v;
  };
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
  assert.equal(r.harness_selftest.harness_ok, true);
  assert.equal(r.harness_selftest.schema_round_trip_ok, true);
  assert.ok(!JSON.stringify(r.harness_selftest).match(/PASS|FAIL/));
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
  assert.ok(validateResult(r).some((e) => e.includes("device_fields.thermal_state.value")));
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
  assert.deepEqual(parseArgs(["--profile", "DESKTOP_PROXY", "--out", "x.json"]), {
    profile: "DESKTOP_PROXY",
    out: "x.json",
  });
  assert.throws(() => parseArgs(["--out", "x.json"]));
  assert.throws(() => parseArgs(["--profile", "NOPE", "--out", "x"]));
  assert.throws(() => parseArgs(["--profile", "DESKTOP_PROXY"]));
  assert.throws(() => parseArgs(["--bogus"]));
});

test("CLI writes a valid JSON file and exits 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "cib65-"));
  const out = join(dir, "r.json");
  const run = spawnSync(process.execPath, [
    new URL("./run.mjs", import.meta.url).pathname,
    "--profile",
    "DESKTOP_PROXY",
    "--out",
    out,
  ]);
  assert.equal(run.status, 0);
  assert.deepEqual(validateResult(JSON.parse(readFileSync(out, "utf8"))), []);
  const bad = spawnSync(process.execPath, [
    new URL("./run.mjs", import.meta.url).pathname,
    "--profile",
    "X",
    "--out",
    out,
  ]);
  assert.equal(bad.status, 2);
});

const rejects = (name, mutate, fragment) =>
  test(`validator rejects: ${name}`, () => {
    const r = buildResult({
      profile: "DESKTOP_PROXY",
      selfTest: runSelfTest({ now: fakeClock(0.5), samples: 4 }),
      roundTripOk: true,
    });
    mutate(r);
    const errs = validateResult(r);
    assert.ok(errs.length > 0, "expected errors");
    if (fragment)
      assert.ok(
        errs.some((e) => e.includes(fragment)),
        errs.join("; "),
      );
  });

rejects(
  "nested object value on an entry",
  (r) => {
    r.budgets.B1.value = { p95: 12 };
  },
  "budgets.B1.value",
);
rejects(
  "array of samples on an entry",
  (r) => {
    r.budgets.B1.samples = [1, 2];
  },
  "budgets.B1.samples",
);
rejects(
  "string value on an entry",
  (r) => {
    r.budgets.B1.value = "12 MiB";
  },
  "budgets.B1.value",
);
rejects(
  "verdict extra field on a NOT_RUN entry",
  (r) => {
    r.budgets.B1.verdict = "PASS";
  },
  "budgets.B1.verdict",
);
rejects(
  "extra top-level metrics",
  (r) => {
    r.metrics = { memory_mib: 12 };
  },
  "metrics",
);
rejects(
  "unknown budget id B11",
  (r) => {
    r.budgets.B11 = { status: "PASS" };
  },
  "budgets.B11",
);
rejects(
  "unknown device field",
  (r) => {
    r.device_fields.gpu = notRunEntry("x");
  },
  "device_fields.gpu",
);
rejects(
  "non-string owner",
  (r) => {
    r.budgets.B3.owner = 7;
  },
  "budgets.B3.owner",
);
rejects(
  "extra key inside harness_selftest",
  (r) => {
    r.harness_selftest.battery_pct = 80;
  },
  "battery_pct",
);

test("REAL_DEVICE entries may carry a finite numeric value only in `value`", () => {
  const r = buildResult({ profile: "LOW_RAM_DEVICE" });
  r.environment_label = "REAL_DEVICE";
  r.budgets.B1 = { status: "PASS", value: 12 };
  assert.deepEqual(validateResult(r), []);
  r.budgets.B1 = { status: "PASS", value: { p95: 12 } };
  assert.ok(validateResult(r).length > 0);
  r.budgets.B1 = { status: "PASS", samples: [1] };
  assert.ok(validateResult(r).length > 0);
  r.budgets.B1 = { status: "NOT_RUN", owner: "o", trigger: "t", value: 1 };
  assert.ok(validateResult(r).length > 0);
});
