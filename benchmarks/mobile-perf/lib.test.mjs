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
  assert.ok(validateResult(r).some((e) => e.includes("device_fields.memory.owner is required")));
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

const realEntry = (status, extra = {}) => ({ status, reason: "r", owner: "o", trigger: "t", ...extra });
const realResult = () => {
  const r = buildResult({ profile: "LOW_RAM_DEVICE" });
  r.environment_label = "REAL_DEVICE";
  return r;
};
const errsOf = (r) => validateResult(r).join("; ");

test("REAL_DEVICE: PASS/FAIL need a finite non-negative numeric value, in `value` only", () => {
  const r = realResult();
  r.budgets.B1 = realEntry("PASS", { value: 12 });
  assert.deepEqual(validateResult(r), []);
  for (const bad of [
    { value: { p95: 12 } },
    { samples: [1] },
    {},
    { value: Number.NaN },
    { value: Number.POSITIVE_INFINITY },
    { value: -1 },
    { value: "12" },
  ]) {
    r.budgets.B1 = realEntry("FAIL", bad);
    assert.ok(validateResult(r).length > 0, JSON.stringify(bad));
  }
  r.budgets.B1 = realEntry("NOT_RUN", { value: 1 });
  assert.match(errsOf(r), /must not carry a value/);
});

test("REAL_DEVICE: claims keys and types are still validated", () => {
  const r = realResult();
  r.claims.extra = true;
  assert.match(errsOf(r), /claims.extra is not an allowed key/);
  r.claims = { device_performance: "yes", battery: true, thermal: false };
  assert.match(errsOf(r), /claims.device_performance must be a boolean/);
  r.claims = { device_performance: true, battery: true, thermal: true };
  assert.deepEqual(validateResult(r), []);
});

test("REAL_DEVICE: verdict words are allowed in free text", () => {
  const r = realResult();
  r.budgets.B1 = realEntry("PASS", { value: 3, reason: "PASS at n=200" });
  assert.deepEqual(validateResult(r), []);
});

for (const bad of [
  "constructor",
  "toString",
  "__proto__",
  "hasOwnProperty",
  7,
  null,
  {},
  ["DESKTOP_PROXY"],
  Symbol("x"),
]) {
  test(`validator rejects profile ${String(bad)}`, () => {
    const r = buildResult({ profile: "DESKTOP_PROXY" });
    r.profile = bad;
    assert.match(errsOf(r), /unknown or non-string profile/);
  });
  test(`buildResult rejects profile ${String(bad)}`, () => {
    assert.throws(() => buildResult({ profile: bad }), /unknown profile/);
  });
}

test("JSON.parse'd __proto__ profile without labels is rejected", () => {
  const r = JSON.parse('{"schema":"cib65-perf/1","profile":"__proto__","budgets":{},"device_fields":{},"claims":{}}');
  assert.match(errsOf(r), /unknown or non-string profile/);
});

test("missing or wrong environment_label / intended_label are rejected", () => {
  const base = () => buildResult({ profile: "DESKTOP_PROXY" });
  let r = base();
  delete r.environment_label;
  assert.match(errsOf(r), /environment_label must be/);
  r = base();
  r.environment_label = "REAL_DEVICE";
  assert.match(errsOf(r), /environment_label must be/);
  r = base();
  delete r.intended_label;
  assert.match(errsOf(r), /intended_label must be/);
  r = base();
  r.intended_label = "REAL_DEVICE";
  assert.match(errsOf(r), /intended_label must be/);
  r = buildResult({ profile: "IPHONE_SAFARI" });
  delete r.environment_label;
  assert.match(errsOf(r), /environment_label must be/);
});

test("schema must be cib65-perf/1", () => {
  const r = buildResult({ profile: "DESKTOP_PROXY" });
  r.schema = "cib65-perf/2";
  assert.match(errsOf(r), /schema must be/);
});

test("non-object results and array groups are rejected", () => {
  assert.deepEqual(validateResult(null), ["result must be an object"]);
  assert.deepEqual(validateResult([]), ["result must be an object"]);
  for (const k of ["budgets", "device_fields", "claims"]) {
    const r = buildResult({ profile: "DESKTOP_PROXY" });
    r[k] = [];
    assert.match(errsOf(r), new RegExp(`${k} must be an object`));
  }
  const r = buildResult({ profile: "DESKTOP_PROXY" });
  r.budgets.B1 = [];
  assert.match(errsOf(r), /budgets.B1 must be an object/);
  const t = buildResult({
    profile: "DESKTOP_PROXY",
    selfTest: runSelfTest({ now: fakeClock(1), samples: 3 }),
    roundTripOk: true,
  });
  t.harness_selftest = [];
  assert.match(errsOf(t), /harness_selftest must be an object/);
});

const withSelfTest = () =>
  buildResult({
    profile: "DESKTOP_PROXY",
    selfTest: runSelfTest({ now: fakeClock(0.5), samples: 4 }),
    roundTripOk: true,
  });

test("claims: extra key and non-false values rejected on non-real", () => {
  const r = buildResult({ profile: "DESKTOP_PROXY" });
  r.claims.extra = false;
  assert.match(errsOf(r), /claims.extra is not an allowed key/);
  r.claims = { device_performance: true, battery: false, thermal: false };
  assert.match(errsOf(r), /claims.device_performance must be false/);
  r.claims = { battery: false, thermal: false };
  assert.match(errsOf(r), /claims.device_performance must be a boolean/);
});

test("harness_selftest is only valid for DESKTOP_PROXY", () => {
  const r = buildResult({ profile: "IPHONE_SAFARI" });
  r.harness_selftest = withSelfTest().harness_selftest;
  assert.match(errsOf(r), /only valid for DESKTOP_PROXY/);
});

test("harness_selftest: exact keys, boolean _ok, finite non-negative numbers", () => {
  let r = withSelfTest();
  r.harness_selftest = {};
  assert.match(errsOf(r), /harness_selftest.scope is required/);
  r = withSelfTest();
  r.harness_selftest.harness_ok = "true";
  assert.match(errsOf(r), /harness_ok must be a boolean/);
  r = withSelfTest();
  r.harness_selftest.schema_round_trip_ok = 1;
  assert.match(errsOf(r), /schema_round_trip_ok must be a boolean/);
  for (const v of [Number.NaN, Number.POSITIVE_INFINITY, -1, "1", null]) {
    r = withSelfTest();
    r.harness_selftest.loop_p95_ms = v;
    assert.match(errsOf(r), /loop_p95_ms must be a finite non-negative number/);
  }
  r = withSelfTest();
  r.harness_selftest.clock_resolution_ms = null;
  assert.deepEqual(validateResult(r), []);
  r = withSelfTest();
  delete r.harness_selftest.samples;
  assert.match(errsOf(r), /samples is required/);
  r = withSelfTest();
  r.harness_selftest.scope = "x".repeat(501);
  assert.match(errsOf(r), /exceeds 500/);
  r = withSelfTest();
  r.harness_selftest.scope = "this is a PASS";
  assert.match(errsOf(r), /verdict word/);
});

test("entries require non-empty bounded strings and reject verdict words in free text", () => {
  for (const k of ["reason", "owner", "trigger", "status"]) {
    const r = buildResult({ profile: "DESKTOP_PROXY" });
    delete r.budgets.B4[k];
    assert.match(errsOf(r), new RegExp(`budgets.B4.${k}`));
  }
  for (const k of ["reason", "owner", "trigger"]) {
    let r = buildResult({ profile: "DESKTOP_PROXY" });
    r.budgets.B4[k] = "";
    assert.match(errsOf(r), /non-empty string/);
    r = buildResult({ profile: "DESKTOP_PROXY" });
    r.budgets.B4[k] = "y".repeat(501);
    assert.match(errsOf(r), /exceeds 500/);
    r = buildResult({ profile: "DESKTOP_PROXY" });
    r.budgets.B4[k] = "it will Pass later";
    assert.match(errsOf(r), /verdict word/);
    r = buildResult({ profile: "DESKTOP_PROXY" });
    r.budgets.B4[k] = "FAIL";
    assert.match(errsOf(r), /verdict word/);
  }
});
