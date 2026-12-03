// Pure statistics for the V1 headed harness (CIB-19). No I/O. Nearest-rank percentiles: value at rank ceil(p/100 * n) of the sorted sample.
export const THRESHOLD_MS = 100;
export const P99_MIN_N = 200;

function assertSamples(values) {
  if (!Array.isArray(values)) throw new TypeError("values must be an array");
  for (const v of values) if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError(`non-finite sample: ${v}`);
}

export function nearestRank(values, p) {
  assertSamples(values);
  if (!(p > 0 && p <= 100)) throw new RangeError(`p must be in (0, 100], got ${p}`);
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1];
}

export function p99Report(values) {
  assertSamples(values);
  const n = values.length;
  if (n < P99_MIN_N) return { reported: false, n, value: null, label: null, reason: `n=${n} < ${P99_MIN_N}: P99 not reported (nearest-rank P99 of fewer samples is the max or near it)` };
  return { reported: true, n, value: nearestRank(values, 99), label: `P99 nearest-rank, n=${n}`, reason: null };
}

export function summarize(values, thresholdMs = THRESHOLD_MS) {
  assertSamples(values);
  const n = values.length;
  if (n === 0) return { n: 0, p50: null, p95: null, max: null, over_threshold: 0, threshold_ms: thresholdMs, p99: p99Report(values), meets_p95_and_max: null };
  const p95 = nearestRank(values, 95);
  const max = Math.max(...values);
  return {
    n,
    p50: nearestRank(values, 50),
    p95,
    max,
    over_threshold: values.filter((v) => v > thresholdMs).length,
    threshold_ms: thresholdMs,
    p99: p99Report(values),
    // Observation on this sample only; never a verification of the product requirement.
    meets_p95_and_max: p95 <= thresholdMs && max <= thresholdMs,
  };
}

export function groupBy(items, keyFn) {
  const out = {};
  for (const it of items) (out[String(keyFn(it))] ??= []).push(it);
  return out;
}

export function summarizeGroups(items, keyFn, valueFn, thresholdMs = THRESHOLD_MS) {
  return Object.fromEntries(Object.entries(groupBy(items, keyFn)).map(([k, g]) => [k, summarize(g.map(valueFn), thresholdMs)]));
}

export const isValidMeasurement = (c) => c && !c.error && c.outcome === "ANSWERED" && c.correct === true && typeof c.ms === "number";
const DECOMP = ["input_delay_ms", "intent_ms", "lookup_start_ms", "lookup_ms", "scroll_ms", "ms"];

// Analyse per-click records. Only valid measurements (answered AND the right definition line) enter the statistics; the rest are counted.
export function analyzeClicks(clicks, thresholdMs = THRESHOLD_MS) {
  const valid = clicks.filter(isValidMeasurement);
  const val = (c) => c.ms;
  const decomposition = (rows) => Object.fromEntries(DECOMP.map((f) => [f, summarize(rows.map((c) => c[f]).filter((v) => typeof v === "number"), thresholdMs)]));
  const first = valid.filter((c) => c.first_click_after_navigation);
  const reason = (c) => (c.error ? `error:${c.error}` : `${c.outcome}${c.correct === false ? ":wrong-line" : ""}`);
  return {
    total_clicks: clicks.length,
    valid: valid.length,
    not_valid: clicks.length - valid.length,
    not_valid_breakdown: Object.fromEntries(Object.entries(groupBy(clicks.filter((c) => !isValidMeasurement(c)), reason)).map(([k, g]) => [k, g.length])),
    overall: summarize(valid.map(val), thresholdMs),
    by_case: summarizeGroups(valid, (c) => c.case, val, thresholdMs),
    by_first_click_after_navigation: summarizeGroups(valid, (c) => c.first_click_after_navigation, val, thresholdMs),
    by_sw_woke: summarizeGroups(valid, (c) => c.sw_woke, val, thresholdMs),
    by_file: summarizeGroups(valid, (c) => c.file_id, val, thresholdMs),
    by_lang: summarizeGroups(valid, (c) => c.lang, val, thresholdMs),
    decomposition_first_click: decomposition(first),
    decomposition_other_clicks: decomposition(valid.filter((c) => !c.first_click_after_navigation)),
  };
}
