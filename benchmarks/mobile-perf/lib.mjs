// Pure helpers for the CIB-65 mobile perf/battery/thermal harness skeleton.
// No I/O, no browser. Status words are limited to PASS, FAIL, NOT_RUN, NOT_VERIFIED.
// Nothing here measures a device: real-device fields are NOT_RUN until an owner step runs.

export const SCHEMA = "cib65-perf/1";
export const STATUS_WORDS = Object.freeze(["PASS", "FAIL", "NOT_RUN", "NOT_VERIFIED"]);
export const NOT_RUN_WORDS = Object.freeze(["NOT_RUN", "NOT_VERIFIED"]);

export const BUDGET_IDS = Object.freeze(["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10"]);

export const DEVICE_FIELDS = Object.freeze([
  "memory",
  "idle_cpu",
  "network",
  "storage",
  "battery_energy",
  "thermal_state",
  "long_tasks",
  "worker_lifecycle",
]);

const OWNER = "founder-authorized device owner step (CIB-63 / CIB-72)";
const TRIGGER = "a real device or simulator run is performed per measurement-plan.md section 12 (C2 onward)";

/** Profile registry. Device profile names mirror the device classes of the plan section 11; none implies a device exists. */
export const PROFILES = Object.freeze({
  DESKTOP_PROXY: Object.freeze({ kind: "proxy", label: "DESKTOP_PROXY", intended: "DESKTOP_PROXY" }),
  IPHONE_SAFARI: Object.freeze({ kind: "device", label: null, intended: "REAL_DEVICE" }),
  IPAD_SAFARI: Object.freeze({ kind: "device", label: null, intended: "REAL_DEVICE" }),
  ANDROID_PHONE_FIREFOX: Object.freeze({ kind: "device", label: null, intended: "REAL_DEVICE" }),
  ANDROID_TABLET_FIREFOX: Object.freeze({ kind: "device", label: null, intended: "REAL_DEVICE" }),
  LOW_RAM_DEVICE: Object.freeze({ kind: "device", label: null, intended: "REAL_DEVICE" }),
  MIDHIGH_DEVICE: Object.freeze({ kind: "device", label: null, intended: "REAL_DEVICE" }),
});

export function profileNames() {
  return Object.keys(PROFILES);
}

export function notRunEntry(reason) {
  return { status: "NOT_RUN", reason, owner: OWNER, trigger: TRIGGER };
}

/** Nearest-rank percentile ceil(p/100*n), the repo convention (benchmarks/mvp1/v1h/stats.mjs). */
export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) throw new Error("percentile needs a non-empty array");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/**
 * Synthetic in-process timing of the harness itself. `now` returns milliseconds (default: performance.now).
 * Reports harness clock behaviour only; it says nothing about any device.
 */
export function runSelfTest({ now = () => performance.now(), samples = 200 } = {}) {
  if (!Number.isInteger(samples) || samples < 2) throw new Error("samples must be an integer >= 2");
  let minDelta = Number.POSITIVE_INFINITY;
  let nonMonotonic = 0;
  let prev = now();
  for (let i = 0; i < samples; i++) {
    let cur = now();
    let spins = 0;
    while (cur === prev && spins < 1_000_000) {
      cur = now();
      spins++;
    }
    const d = cur - prev;
    if (d < 0) nonMonotonic++;
    else if (d > 0 && d < minDelta) minDelta = d;
    prev = cur;
  }
  const iterations = [];
  for (let i = 0; i < samples; i++) {
    const t0 = now();
    let acc = 0;
    for (let k = 0; k < 1000; k++) acc += k;
    const t1 = now();
    iterations.push(t1 - t0 + (acc < 0 ? 1 : 0));
  }
  const p50 = percentile(iterations, 50);
  const p95 = percentile(iterations, 95);
  const max = Math.max(...iterations);
  return {
    scope: "harness-only synthetic in-process timing; not a device, battery or thermal measurement",
    samples,
    clock_resolution_ms: Number.isFinite(minDelta) ? minDelta : null,
    non_monotonic_count: nonMonotonic,
    loop_p50_ms: p50,
    loop_p95_ms: p95,
    loop_max_ms: max,
    loop_jitter_ms: p95 - p50,
  };
}

export function buildResult({ profile, selfTest = null, roundTripStatus = null }) {
  const def = PROFILES[profile];
  if (!def) throw new Error(`unknown profile: ${profile}`);
  const reason =
    def.kind === "proxy"
      ? "DESKTOP_PROXY run never measures a device; budget not evaluated"
      : "no real-device or simulator run has been performed";
  const budgets = {};
  for (const id of BUDGET_IDS) budgets[id] = notRunEntry(reason);
  const deviceFields = {};
  for (const f of DEVICE_FIELDS) deviceFields[f] = notRunEntry(reason);
  const result = {
    schema: SCHEMA,
    profile,
    environment_label: def.label,
    intended_label: def.intended,
    harness_selftest: null,
    budgets,
    device_fields: deviceFields,
    claims: { device_performance: false, battery: false, thermal: false },
  };
  if (def.kind === "proxy" && selfTest) {
    const ok = selfTest.non_monotonic_count === 0 && selfTest.clock_resolution_ms !== null;
    result.harness_selftest = {
      ...selfTest,
      status: ok ? "PASS" : "FAIL",
      schema_round_trip: roundTripStatus ?? "NOT_RUN",
    };
  }
  return result;
}

/** Returns an array of error strings; empty means valid. */
export function validateResult(r) {
  const errs = [];
  if (r === null || typeof r !== "object") return ["result must be an object"];
  if (r.schema !== SCHEMA) errs.push(`schema must be ${SCHEMA}`);
  const def = PROFILES[r.profile];
  if (!def) errs.push(`unknown profile: ${r.profile}`);
  else {
    if (r.environment_label !== def.label) errs.push(`environment_label must be ${def.label} for ${r.profile}`);
    if (r.intended_label !== def.intended) errs.push(`intended_label must be ${def.intended} for ${r.profile}`);
  }
  const checkEntry = (where, e, allowRealVerdict) => {
    if (e === null || typeof e !== "object") return errs.push(`${where} must be an object`);
    if (!STATUS_WORDS.includes(e.status)) return errs.push(`${where}.status must be one of ${STATUS_WORDS.join("/")}`);
    if (NOT_RUN_WORDS.includes(e.status)) {
      if (!e.owner || !e.trigger) errs.push(`${where} ${e.status} requires owner and trigger`);
    } else if (!allowRealVerdict) {
      errs.push(`${where} ${e.status} is not allowed without a REAL_DEVICE environment_label`);
    }
    for (const [k, v] of Object.entries(e)) {
      if (typeof v === "number" && !allowRealVerdict) errs.push(`${where}.${k} numeric value not allowed here`);
    }
  };
  const real = r.environment_label === "REAL_DEVICE";
  for (const id of BUDGET_IDS) {
    if (!r.budgets || !(id in r.budgets)) errs.push(`budgets.${id} missing`);
    else checkEntry(`budgets.${id}`, r.budgets[id], real);
  }
  for (const f of DEVICE_FIELDS) {
    if (!r.device_fields || !(f in r.device_fields)) errs.push(`device_fields.${f} missing`);
    else checkEntry(`device_fields.${f}`, r.device_fields[f], real);
  }
  if (!r.claims || r.claims.device_performance !== false || r.claims.battery !== false || r.claims.thermal !== false) {
    if (!real) errs.push("claims.device_performance/battery/thermal must all be false without REAL_DEVICE");
  }
  if (r.harness_selftest) {
    if (r.profile !== "DESKTOP_PROXY") errs.push("harness_selftest is only valid for DESKTOP_PROXY");
    else if (!STATUS_WORDS.includes(r.harness_selftest.status)) errs.push("harness_selftest.status invalid");
  }
  return errs;
}

/** Counts statuses across budgets and device fields. */
export function summarize(r) {
  const counts = Object.fromEntries(STATUS_WORDS.map((w) => [w, 0]));
  for (const group of [r.budgets, r.device_fields]) {
    for (const e of Object.values(group ?? {})) if (e.status in counts) counts[e.status]++;
  }
  return counts;
}

export function formatSummary(r) {
  const c = summarize(r);
  const lines = [
    `profile=${r.profile} environment_label=${r.environment_label ?? "NONE"}`,
    STATUS_WORDS.map((w) => `${w}=${c[w]}`).join(" "),
  ];
  if (r.harness_selftest) lines.push(`harness_selftest=${r.harness_selftest.status} (harness only; not a device number)`);
  lines.push("device performance, battery and thermal: NOT_RUN (no device measured)");
  return lines.join("\n");
}
