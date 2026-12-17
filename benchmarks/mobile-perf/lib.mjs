// Pure helpers for the CIB-65 mobile perf/battery/thermal harness skeleton.
// No I/O, no browser. Status words are limited to PASS, FAIL, NOT_RUN, NOT_VERIFIED.
// Nothing here measures a device: real-device fields are NOT_RUN until an owner step runs.

export const SCHEMA = "cib65-perf/1";
export const STATUS_WORDS = Object.freeze(["PASS", "FAIL", "NOT_RUN", "NOT_VERIFIED"]);
export const NOT_RUN_WORDS = Object.freeze(["NOT_RUN", "NOT_VERIFIED"]);

export const BUDGET_IDS = Object.freeze(["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10"]);

// Names come from the Jira CIB-65 scope text quoted in docs/engineering/evidence/RECON-2026-12-09/CIB-65.md:
// memory, idle CPU, network, storage footprint, energy, thermal state, long tasks, worker lifecycle.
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
  // ANDROID_TABLET_FIREFOX is a proposed class, not in the plan section 11 priority list.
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

export function buildResult({ profile, selfTest = null, roundTripOk = false }) {
  if (typeof profile !== "string" || !Object.hasOwn(PROFILES, profile)) throw new Error("unknown profile");
  const def = PROFILES[profile];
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
    result.harness_selftest = {
      ...selfTest,
      harness_ok: selfTest.non_monotonic_count === 0 && selfTest.clock_resolution_ms !== null,
      schema_round_trip_ok: roundTripOk,
    };
  }
  return result;
}

const TOP_KEYS = Object.freeze([
  "schema",
  "profile",
  "environment_label",
  "intended_label",
  "harness_selftest",
  "budgets",
  "device_fields",
  "claims",
]);
const ENTRY_STRING_KEYS = Object.freeze(["status", "reason", "owner", "trigger"]);
const SELFTEST_KEYS = Object.freeze([
  "scope",
  "samples",
  "clock_resolution_ms",
  "non_monotonic_count",
  "loop_p50_ms",
  "loop_p95_ms",
  "loop_max_ms",
  "loop_jitter_ms",
  "harness_ok",
  "schema_round_trip_ok",
]);
const CLAIM_KEYS = Object.freeze(["device_performance", "battery", "thermal"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const MAX_TEXT = 500;
const VERDICT_WORDS = /\b(pass|fail)\b/i;
const isNonNegFinite = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * Returns an array of error strings; empty means valid. Strict whitelist: no extra keys anywhere.
 * It checks shape only; it cannot authenticate that a REAL_DEVICE result came from a real device.
 */
export function validateResult(r) {
  const errs = [];
  if (!isObj(r)) return ["result must be an object"];
  for (const k of Object.keys(r)) if (!TOP_KEYS.includes(k)) errs.push(`unknown top-level key: ${k}`);
  if (r.schema !== SCHEMA) errs.push(`schema must be ${SCHEMA}`);
  const known = typeof r.profile === "string" && Object.hasOwn(PROFILES, r.profile);
  const def = known ? PROFILES[r.profile] : null;
  if (!known) errs.push("unknown or non-string profile");
  const realLabel = def !== null && def.kind === "device" && r.environment_label === "REAL_DEVICE";
  if (def) {
    if (r.environment_label !== def.label && !realLabel) {
      errs.push(`environment_label must be ${def.label} for ${r.profile}`);
    }
    if (r.intended_label !== def.intended) {
      errs.push(`intended_label must be ${def.intended} for ${r.profile}`);
    }
  }
  const real = realLabel;
  const checkText = (where, v) => {
    if (typeof v !== "string" || v.length === 0) return errs.push(`${where} must be a non-empty string`);
    if (v.length > MAX_TEXT) errs.push(`${where} exceeds ${MAX_TEXT} characters`);
    if (!real && VERDICT_WORDS.test(v))
      errs.push(`${where} must not contain a verdict word on a non-REAL_DEVICE result`);
  };
  const checkEntry = (where, e) => {
    if (!isObj(e)) return errs.push(`${where} must be an object`);
    for (const [k, v] of Object.entries(e)) {
      if (k === "status") continue;
      if (ENTRY_STRING_KEYS.includes(k)) checkText(`${where}.${k}`, v);
      else if (k === "value" && real) {
        if (!isNonNegFinite(v)) errs.push(`${where}.value must be a finite non-negative number`);
      } else errs.push(`${where}.${k} is not an allowed key`);
    }
    for (const k of ENTRY_STRING_KEYS) if (!(k in e)) errs.push(`${where}.${k} is required`);
    if (!STATUS_WORDS.includes(e.status)) return errs.push(`${where}.status must be one of ${STATUS_WORDS.join("/")}`);
    if (NOT_RUN_WORDS.includes(e.status)) {
      if ("value" in e) errs.push(`${where} ${e.status} must not carry a value`);
    } else if (!real) {
      errs.push(`${where} ${e.status} is not allowed without a REAL_DEVICE environment_label`);
    } else if (!("value" in e)) errs.push(`${where} ${e.status} requires a numeric value`);
  };
  const checkGroup = (name, group, allowed) => {
    if (!isObj(group)) return errs.push(`${name} must be an object`);
    for (const k of Object.keys(group)) if (!allowed.includes(k)) errs.push(`${name}.${k} is not an allowed name`);
    for (const k of allowed) {
      if (!Object.hasOwn(group, k)) errs.push(`${name}.${k} missing`);
      else checkEntry(`${name}.${k}`, group[k]);
    }
  };
  checkGroup("budgets", r.budgets, BUDGET_IDS);
  checkGroup("device_fields", r.device_fields, DEVICE_FIELDS);
  if (!isObj(r.claims)) errs.push("claims must be an object");
  else {
    for (const k of Object.keys(r.claims)) if (!CLAIM_KEYS.includes(k)) errs.push(`claims.${k} is not an allowed key`);
    for (const k of CLAIM_KEYS) {
      if (typeof r.claims[k] !== "boolean") errs.push(`claims.${k} must be a boolean`);
      else if (!real && r.claims[k] !== false) errs.push(`claims.${k} must be false without REAL_DEVICE`);
    }
  }
  const t = r.harness_selftest;
  if (t !== null && t !== undefined) {
    if (r.profile !== "DESKTOP_PROXY") errs.push("harness_selftest is only valid for DESKTOP_PROXY");
    if (!isObj(t)) errs.push("harness_selftest must be an object");
    else {
      for (const k of Object.keys(t))
        if (!SELFTEST_KEYS.includes(k)) errs.push(`harness_selftest.${k} is not an allowed key`);
      for (const k of SELFTEST_KEYS) {
        const v = t[k];
        if (!Object.hasOwn(t, k)) errs.push(`harness_selftest.${k} is required`);
        else if (k === "scope") checkText("harness_selftest.scope", v);
        else if (k.endsWith("_ok")) {
          if (typeof v !== "boolean") errs.push(`harness_selftest.${k} must be a boolean`);
        } else if (k === "clock_resolution_ms" && v === null) continue;
        else if (!isNonNegFinite(v)) errs.push(`harness_selftest.${k} must be a finite non-negative number`);
      }
    }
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
  if (r.harness_selftest) {
    const t = r.harness_selftest;
    lines.push(
      `harness_ok=${t.harness_ok} schema_round_trip_ok=${t.schema_round_trip_ok} (harness only; not a device number)`,
    );
  }
  lines.push("device performance, battery and thermal: NOT_RUN (no device measured)");
  return lines.join("\n");
}
