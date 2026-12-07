// Small statistics for the Tier A timing driver (tierATiming.mjs), kept apart so they can be tested without launching a browser.

/** Nearest-rank percentile of a numeric list (q in 0..1). With n < 20 the P95 is the maximum: stated in every report that uses it. */
export function percentile(list, q) {
  const s = [...list].sort((a, b) => a - b);
  if (s.length === 0) return null;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}
export function summary(list) {
  const r = (x) => (x === null ? null : Math.round(x * 100) / 100);
  return list.length === 0
    ? { n: 0 }
    : {
        n: list.length,
        min: r(Math.min(...list)),
        median: r(percentile(list, 0.5)),
        p95: r(percentile(list, 0.95)),
        max: r(Math.max(...list)),
        mean: r(list.reduce((a, b) => a + b, 0) / list.length),
      };
}
