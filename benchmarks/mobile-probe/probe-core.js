/* CIB-63 capability probe: pure helpers, no DOM access. Loaded as a classic script in
 * the browser (global CIBProbeCore) and via require() in node tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CIBProbeCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const REPORT_SCHEMA = "cib63-probe/1";
  const FILE_SCHEMA = "cib63-probe-results/1";
  const STATUSES = ["SUPPORTED", "UNSUPPORTED", "ERROR", "NOT_APPLICABLE"];
  const ENGINES = ["chromium", "webkit", "gecko", "unknown"];
  const ENVIRONMENTS = ["desktop-proxy", "real-device", "simulator", "emulator"];
  const CHECK_TIMEOUT_MS = 3000;
  const TOTAL_BUDGET_MS = 10000;

  const EXPECTED_IDS = [
    "worker.dedicated",
    "worker.module",
    "worker.shared",
    "worker.nested",
    "wasm.basic",
    "wasm.simd",
    "wasm.threads",
    "wasm.exception_handling",
    "wasm.csp_effect",
    "idb.basic",
    "storage.estimate",
    "storage.persist_api",
    "opfs.root",
    "opfs.sync_access_handle",
    "broadcastchannel",
    "clone.large_arraybuffer",
    "perf.longtask",
    "perf.measure_memory",
    "lifecycle.listeners",
    "idle.requestidlecallback",
    "navigation.api",
    "input.pointer_touch",
    "viewport.visualviewport",
    "intl.basics",
  ];

  /** Engine family from a userAgent string. All iOS browsers are WebKit. */
  function detectEngine(ua) {
    const s = String(ua || "");
    if (/\b(iPhone|iPad|iPod)\b/.test(s) || /\b(CriOS|FxiOS|EdgiOS)\b/.test(s)) return "webkit";
    if (/\bFirefox\//.test(s)) return "gecko";
    if (/\b(Chrome|Chromium|HeadlessChrome|Edg|OPR|SamsungBrowser)\//.test(s)) return "chromium";
    if (/\bSafari\//.test(s) && /\bVersion\//.test(s)) return "webkit";
    return "unknown";
  }

  function makeResult(id, status, detail, data) {
    const r = { id, status, detail: String(detail === undefined ? "" : detail) };
    if (data !== undefined) r.data = data;
    return r;
  }

  function errText(e) {
    if (e && typeof e === "object") return `${e.name || "Error"}: ${e.message || ""}`.trim();
    return String(e);
  }

  /** Resolve with the promise value, or reject with Error("timeout") after ms. */
  function withTimeout(promise, ms) {
    let timer;
    const t = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout after ${ms} ms`)), ms);
    });
    return Promise.race([Promise.resolve(promise), t]).finally(() => clearTimeout(timer));
  }

  function normalize(id, value) {
    if (
      value &&
      typeof value === "object" &&
      STATUSES.includes(value.status)
    ) {
      return makeResult(id, value.status, value.detail, value.data);
    }
    return makeResult(id, "ERROR", `check returned an invalid result: ${typeof value}`);
  }

  /** Run one check; never throws, never exceeds timeoutMs. */
  async function runCheck(id, fn, timeoutMs = CHECK_TIMEOUT_MS) {
    try {
      return normalize(id, await withTimeout(Promise.resolve().then(fn), timeoutMs));
    } catch (e) {
      return makeResult(id, "ERROR", errText(e));
    }
  }

  /** checks: [{id, fn}]. Runs concurrently, each bounded; result order matches input. */
  function runChecks(checks, timeoutMs = CHECK_TIMEOUT_MS) {
    return Promise.all(checks.map((c) => runCheck(c.id, c.fn, timeoutMs)));
  }

  function summarize(results) {
    const s = { SUPPORTED: 0, UNSUPPORTED: 0, ERROR: 0, NOT_APPLICABLE: 0 };
    for (const r of results) if (r.status in s) s[r.status] += 1;
    return s;
  }

  function isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  /** Validate one probe report. Returns {ok, errors}. Never throws. */
  function validateReport(report) {
    const errors = [];
    if (!isObj(report)) return { ok: false, errors: ["report is not an object"] };
    if (report.schema !== REPORT_SCHEMA) errors.push(`schema must be ${REPORT_SCHEMA}`);
    const env = report.environment;
    if (!isObj(env)) errors.push("environment missing");
    else {
      for (const k of ["userAgent", "platform"]) if (typeof env[k] !== "string") errors.push(`environment.${k} must be a string`);
      if (!ENGINES.includes(env.engine)) errors.push("environment.engine invalid");
      for (const k of ["secureContext", "crossOriginIsolated"])
        if (typeof env[k] !== "boolean") errors.push(`environment.${k} must be a boolean`);
    }
    if (typeof report.variant !== "string") errors.push("variant must be a string");
    if (typeof report.durationMs !== "number" || !(report.durationMs >= 0)) errors.push("durationMs must be a non-negative number");
    else if (report.durationMs > TOTAL_BUDGET_MS) errors.push(`durationMs exceeds ${TOTAL_BUDGET_MS} ms budget`);
    if (!Array.isArray(report.results)) errors.push("results must be an array");
    else {
      const seen = new Set();
      report.results.forEach((r, i) => {
        if (!isObj(r)) return errors.push(`results[${i}] not an object`);
        if (typeof r.id !== "string" || !r.id) errors.push(`results[${i}].id invalid`);
        else if (seen.has(r.id)) errors.push(`duplicate id ${r.id}`);
        else seen.add(r.id);
        if (!STATUSES.includes(r.status)) errors.push(`results[${i}] (${r.id}) invalid status ${r.status}`);
        if (typeof r.detail !== "string") errors.push(`results[${i}] (${r.id}) detail must be a string`);
      });
      for (const id of EXPECTED_IDS) if (!seen.has(id)) errors.push(`missing expected id ${id}`);
    }
    return { ok: errors.length === 0, errors };
  }

  /** Validate a results file written by the driver. */
  function validateResultFile(file) {
    const errors = [];
    if (!isObj(file)) return { ok: false, errors: ["file is not an object"] };
    if (file.schema !== FILE_SCHEMA) errors.push(`schema must be ${FILE_SCHEMA}`);
    if (!ENVIRONMENTS.includes(file.environment)) errors.push("environment invalid");
    if (typeof file.engine !== "string" || !file.engine) errors.push("engine missing");
    if (typeof file.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(file.date)) errors.push("date must be YYYY-MM-DD");
    if (typeof file.note !== "string") errors.push("note must be a string");
    if (!Array.isArray(file.runs) || file.runs.length === 0) errors.push("runs must be a non-empty array");
    else
      file.runs.forEach((run, i) => {
        const v = validateReport(run);
        for (const e of v.errors) errors.push(`runs[${i}]: ${e}`);
      });
    return { ok: errors.length === 0, errors };
  }

  return {
    REPORT_SCHEMA,
    FILE_SCHEMA,
    STATUSES,
    ENGINES,
    ENVIRONMENTS,
    EXPECTED_IDS,
    CHECK_TIMEOUT_MS,
    TOTAL_BUDGET_MS,
    detectEngine,
    makeResult,
    errText,
    withTimeout,
    runCheck,
    runChecks,
    summarize,
    validateReport,
    validateResultFile,
  };
});
