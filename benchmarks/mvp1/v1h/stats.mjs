// Pure statistics for the V1 headed harness (CIB-19). No I/O. Nearest-rank percentiles: value at rank ceil(p/100 * n) of the sorted sample.
export const THRESHOLD_MS = 100;
export const P99_MIN_N = 200;
export const COLD_MIN_N = 40;
export const COLD_MIN_DISTINCT_PAIRS = 30;
export const TIMING_FIELD = "pointerdown_to_paint_ms"; // pointerdown event timeStamp -> two animation frames after the result is applied (NOT click-to-result)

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

// P99 needs n >= 200 AND independent samples. Repeated clicks on the same page/token are dependent, so callers pass independent=false for them.
export function p99Report(values, independent = true) {
  assertSamples(values);
  const n = values.length;
  if (n < P99_MIN_N) return { reported: false, n, value: null, label: null, reason: `n=${n} < ${P99_MIN_N}: P99 not reported (nearest-rank P99 of fewer samples is the max or near it)` };
  if (!independent) return { reported: false, n, value: null, label: null, reason: `n=${n} but samples are dependent (repeated clicks on the same pages and tokens): P99 not reported` };
  return { reported: true, n, value: nearestRank(values, 99), label: `P99 nearest-rank, n=${n}`, reason: null };
}

export function summarize(values, thresholdMs = THRESHOLD_MS, opts = {}) {
  assertSamples(values);
  const n = values.length;
  const p99 = p99Report(values, opts.independent ?? true);
  if (n === 0) return { n: 0, p50: null, p95: null, max: null, over_threshold: 0, threshold_ms: thresholdMs, p99, meets_p95_and_max: null };
  const p95 = nearestRank(values, 95);
  const max = Math.max(...values);
  return {
    n, p50: nearestRank(values, 50), p95, max, over_threshold: values.filter((v) => v > thresholdMs).length, threshold_ms: thresholdMs, p99,
    // Observation on this sample only; never a verification of the product requirement. analyzeClicks gates it.
    meets_p95_and_max: p95 <= thresholdMs && max <= thresholdMs,
  };
}

export function groupBy(items, keyFn) {
  const out = {};
  for (const it of items) (out[String(keyFn(it))] ??= []).push(it);
  return out;
}

export function summarizeGroups(items, keyFn, valueFn, thresholdMs = THRESHOLD_MS, opts = {}) {
  return Object.fromEntries(Object.entries(groupBy(items, keyFn)).map(([k, g]) => [k, summarize(g.map(valueFn), thresholdMs, opts)]));
}

export const isValidMeasurement = (c) => Boolean(c) && !c.error && c.outcome === "ANSWERED" && c.correct === true && Number.isFinite(c[TIMING_FIELD]) && c[TIMING_FIELD] >= 0;
export const isAux = (c) => String(c?.case ?? "").startsWith("aux_");
export const distinctPairs = (rows) => new Set(rows.map((c) => `${c.file_id}\u0000${c.token}`)).size;
const DECOMP = ["input_delay_ms", "intent_ms", "lookup_start_ms", "lookup_ms", "scroll_ms", TIMING_FIELD];
const envOk = (c) => c.visibility === "visible" && c.focused === true;

// Failed clicks count as over the threshold: the P95/max of "all clicks" is a failure if the nearest-rank element is one.
export function summarizeAllClicks(clicks, thresholdMs = THRESHOLD_MS) {
  const valid = clicks.filter(isValidMeasurement).map((c) => c[TIMING_FIELD]);
  const failed = clicks.length - valid.length;
  const ranked = [...valid.sort((a, b) => a - b), ...Array(failed).fill(Number.POSITIVE_INFINITY)];
  const at = (p) => (ranked.length ? ranked[Math.max(1, Math.ceil((p / 100) * ranked.length)) - 1] : null);
  const show = (v) => (v === Number.POSITIVE_INFINITY ? "FAILED" : v);
  const p95 = at(95), max = ranked.length ? ranked.at(-1) : null;
  return {
    n: clicks.length, valid: valid.length, failed, p50: show(at(50)), p95: show(p95), max: show(max),
    over_threshold_including_failed: valid.filter((v) => v > thresholdMs).length + failed,
    observation_only_all_within_threshold: ranked.length === 0 ? null : failed === 0 && p95 <= thresholdMs && max <= thresholdMs,
    note: "observation only, NOT a gate: mixes dependent warm repeats and ignores environment and min-n; a failed, timed-out, wrong-line or refused click is counted as over the threshold",
  };
}

// Analyse per-click records. Headline statistics use valid measurements only, but the gate (meets_*) is false when any headline click is not valid.
// The gated group is the COLD one: the first click after every navigation (hard or soft). Warm repeats are dependent and are reported, never gated.
export function analyzeClicks(clicks, { thresholdMs = THRESHOLD_MS, minCold = COLD_MIN_N, minDistinctPairs = COLD_MIN_DISTINCT_PAIRS, plannedCold = null } = {}) {
  const headline = clicks.filter((c) => !isAux(c));
  const aux = clicks.filter(isAux);
  const valid = headline.filter(isValidMeasurement);
  const notValid = headline.length - valid.length;
  const val = (c) => c[TIMING_FIELD]; // rows without a timing (MISS, REFUSED, errors) are counted elsewhere; describe() only summarizes timed rows
  const dep = { independent: false };
  const describe = (rows, opts = {}) => ({ ...summarize(rows.map(val).filter(Number.isFinite), thresholdMs, opts), distinct_file_token_pairs: distinctPairs(rows) });
  const describeGroups = (rows, keyFn, opts = dep) => Object.fromEntries(Object.entries(groupBy(rows, keyFn)).map(([k, g]) => [k, describe(g, opts)]));
  const decomposition = (rows) => Object.fromEntries(DECOMP.map((f) => [f, summarize(rows.map((c) => c[f]).filter((v) => typeof v === "number"), thresholdMs, dep)]));
  const reason = (c) => (c.error ? `error:${c.error}` : `${c.outcome}${c.correct === false ? ":wrong-line" : ""}`);
  const cold = valid.filter((c) => c.first_click_after_navigation);
  const warm = valid.filter((c) => !c.first_click_after_navigation);
  const coldSw = valid.filter((c) => c.sw_woke === true);
  const envBad = headline.filter((c) => !c.error && !envOk(c)).length + valid.filter((c) => !envOk(c) && c.visibility === undefined).length;
  const blockers = [];
  if (notValid > 0) blockers.push(`${notValid} headline click(s) not valid (failed, timed out, wrong line or refused)`);
  if (envBad > 0) blockers.push(`${envBad} click(s) with a hidden or unfocused page, or unknown visibility`);
  const gateOf = (rows, label) => {
    const d = describe(rows, { independent: true });
    const own = [...blockers];
    if (rows.length < minCold) own.push(`${label}: n=${rows.length} < min ${minCold}`);
    if (d.distinct_file_token_pairs < minDistinctPairs) own.push(`${label}: ${d.distinct_file_token_pairs} distinct (file,token) pairs < min ${minDistinctPairs}`);
    if (label === "cold" && plannedCold !== null && rows.length < plannedCold) own.push(`cold: ${rows.length} valid of ${plannedCold} planned cold samples (failed or skipped navigations and clicks count as lost)`);
    d.meets_p95_and_max = notValid > 0 ? false : own.length ? null : d.meets_p95_and_max;
    d.gate_blockers = own;
    return d;
  };
  return {
    total_clicks: clicks.length, headline_clicks: headline.length, valid: valid.length, not_valid: notValid,
    not_valid_breakdown: Object.fromEntries(Object.entries(groupBy(headline.filter((c) => !isValidMeasurement(c)), reason)).map(([k, g]) => [k, g.length])),
    gate: {
      criterion: `P95 and max <= ${thresholdMs} ms on the COLD group (first click after each navigation); null = not decidable, false = failed or invalid clicks present`,
      cold_planned: plannedCold,
      cold_attempted: headline.filter((c) => c.first_click_after_navigation).length,
      cold_first_click_after_navigation: gateOf(cold, "cold"),
      cold_after_sw_idle_variant_A: coldSw.length ? gateOf(coldSw, "sw-woke") : null,
      blockers,
    },
    all_clicks: summarizeAllClicks(headline, thresholdMs),
    overall_valid_dependent: describe(valid, dep),
    warm_repeats_dependent: describe(warm, dep),
    by_case: describeGroups(valid, (c) => c.case),
    by_first_click_after_navigation: describeGroups(valid, (c) => c.first_click_after_navigation),
    by_sw_woke: describeGroups(valid, (c) => c.sw_woke),
    by_file: describeGroups(valid, (c) => c.file_id),
    by_lang: describeGroups(valid, (c) => c.lang),
    by_visibility_focus: describeGroups(headline.filter((c) => !c.error && c.visibility !== undefined), (c) => `${c.visibility}/${c.focused ? "focused" : "unfocused"}`),
    decomposition_first_click: decomposition(cold),
    decomposition_other_clicks: decomposition(warm),
    aux_probe_cases_not_headline: Object.fromEntries(Object.entries(groupBy(aux, (c) => `${c.case}:${c.error ? "error" : c.outcome}`)).map(([k, g]) => [k, g.length])),
  };
}
