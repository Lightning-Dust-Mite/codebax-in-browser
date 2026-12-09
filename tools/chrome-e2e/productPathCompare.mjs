// Side-by-side per-kind growth of the product-path session WITH the extension and the no-extension CONTROL (CIB-20 attribution).
// usage: node productPathCompare.mjs <extension-session.json> <control-session.json> [--json]
// Reads the two measurement files (kind product-path-session) and prints, per process kind, the summed footprint growth between the
// early and the late pre-navigation samples. It is informational: the control is NOT a pass criterion and nothing here is ratified.
import fs from "node:fs";

export const COMPARE_LABEL =
  "PROPOSED / unratified: informational attribution only. The control is not a pass criterion; growth windows are not ratified parameters.";

const mean = (xs) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);

/** Sum of the measured (status ok) per-process MB of one sample, by kind. Failed processes are not counted as zero readings elsewhere. */
export function kindTotals(sample) {
  const t = {};
  for (const p of sample.procs) if (p.status === "ok") t[p.kind] = (t[p.kind] ?? 0) + p.mb;
  return t;
}

/**
 * Per-kind growth of one session from its `pre` samples: mean of the summed MB per kind over an early window (navigation 1 excluded as
 * the startup transient) versus the last window of the same length. window = min(10, floor((cycles - 1) / 2)); fewer than 3 cycles
 * cannot form two windows and give window 0 with no kinds.
 */
export function perKindGrowth(session, maxWindow = 10) {
  const pre = session.samples.filter((s) => s.name === "pre").sort((a, b) => a.cycle - b.cycle);
  const window = Math.min(maxWindow, Math.floor((pre.length - 1) / 2));
  if (window < 1) return { cycles: pre.length, window: 0, kinds: {}, totalMb: null, processCount: null };
  const head = pre.slice(1, 1 + window);
  const tail = pre.slice(-window);
  const names = [...new Set(pre.flatMap((s) => s.procs.map((p) => p.kind)))].sort();
  const kinds = {};
  for (const k of names) {
    const a = mean(head.map((s) => kindTotals(s)[k] ?? 0));
    const b = mean(tail.map((s) => kindTotals(s)[k] ?? 0));
    kinds[k] = { early: round1(a), late: round1(b), delta: round1(b - a) };
  }
  const sum = (ss) => mean(ss.map((s) => Object.values(kindTotals(s)).reduce((x, y) => x + y, 0)));
  const counts = pre.slice(1).map((s) => s.procs.length);
  return {
    cycles: pre.length,
    window,
    kinds,
    totalMb: { early: round1(sum(head)), late: round1(sum(tail)), delta: round1(sum(tail) - sum(head)) },
    processCount: { min: Math.min(...counts), max: Math.max(...counts) },
  };
}

/**
 * Growth of the `storage` estimate (usage, MB) of one session, same early/last window rule as perKindGrowth over the samples that carry a
 * numeric reading (readings that failed soft are null and are skipped). null when no sample has one, so older measurement files and
 * sessions whose storage could not be read print nothing.
 */
export function storageGrowth(session, maxWindow = 10) {
  const rs = session.samples.filter((s) => typeof s.storage?.usageBytes === "number").sort((a, b) => a.cycle - b.cycle);
  if (rs.length === 0) return null;
  const window = Math.min(maxWindow, Math.floor((rs.length - 1) / 2));
  if (window < 1) return { readings: rs.length, window: 0, source: rs[0].storage.source ?? null, deltaMb: null };
  const mb = (ss) => mean(ss.map((s) => s.storage.usageBytes / 2 ** 20));
  const early = mb(rs.slice(1, 1 + window));
  const late = mb(rs.slice(-window));
  return { readings: rs.length, window, source: rs[0].storage.source ?? null, deltaMb: round1(late - early) };
}

const isSession = (s) => s?.kind === "product-path-session" && Array.isArray(s.samples);

function check(session, label, wantControl) {
  const problems = [];
  if (!isSession(session)) return [`${label}: not a product-path-session measurement`];
  if (session.outcome !== "complete") problems.push(`${label}: session outcome is ${session.outcome}, not complete`);
  const isControl = session.provenance?.control === true;
  if (wantControl && !isControl)
    problems.push(`${label}: provenance.control is not true; this is not a control session`);
  if (!wantControl && isControl) problems.push(`${label}: provenance.control is true; expected the extension session`);
  return problems;
}

/** Rows over the union of kinds; `difference` is extension delta minus control delta (null when either side lacks the kind). */
export function compareSessions(extension, control) {
  const problems = [...check(extension, "extension session", false), ...check(control, "control session", true)];
  const e = isSession(extension) ? perKindGrowth(extension) : null;
  const c = isSession(control) ? perKindGrowth(control) : null;
  if (e === null || c === null)
    return { label: COMPARE_LABEL, problems, extension: e, control: c, rows: [], total: null, storage: null };
  const names = [...new Set([...Object.keys(e.kinds), ...Object.keys(c.kinds)])].sort();
  const rows = names.map((kind) => {
    const x = e.kinds[kind] ?? null;
    const y = c.kinds[kind] ?? null;
    return {
      kind,
      extensionDelta: x?.delta ?? null,
      controlDelta: y?.delta ?? null,
      difference: x === null || y === null ? null : round1(x.delta - y.delta),
    };
  });
  const total =
    e.totalMb === null || c.totalMb === null
      ? null
      : {
          extensionDelta: e.totalMb.delta,
          controlDelta: c.totalMb.delta,
          difference: round1(e.totalMb.delta - c.totalMb.delta),
        };
  const xs = storageGrowth(extension);
  const cs = storageGrowth(control);
  const storage =
    xs === null && cs === null
      ? null
      : {
          extensionDeltaMb: xs?.deltaMb ?? null,
          controlDeltaMb: cs?.deltaMb ?? null,
          difference: xs?.deltaMb == null || cs?.deltaMb == null ? null : round1(xs.deltaMb - cs.deltaMb),
          sources: { extension: xs?.source ?? null, control: cs?.source ?? null },
        };
  return { label: COMPARE_LABEL, problems, extension: e, control: c, rows, total, storage };
}

const fmt = (v) => (v === null ? "n/a" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}`);

export function formatComparison(cmp) {
  const lines = [cmp.label, ""];
  for (const p of cmp.problems) lines.push(`WARNING ${p}`);
  if (cmp.rows.length === 0) {
    lines.push("NOT_VERIFIED: no comparison possible");
    return lines.join("\n");
  }
  lines.push(
    `per-kind growth of summed MB, mean of early window vs last window (window ${cmp.extension.window} / ${cmp.control.window} navigations; navigation 1 excluded)`,
    "",
    `${"kind".padEnd(16)}${"extension".padStart(12)}${"control".padStart(12)}${"ext-ctl".padStart(12)}`,
  );
  for (const r of cmp.rows)
    lines.push(
      `${r.kind.padEnd(16)}${fmt(r.extensionDelta).padStart(12)}${fmt(r.controlDelta).padStart(12)}${fmt(r.difference).padStart(12)}`,
    );
  if (cmp.total !== null)
    lines.push(
      `${"total".padEnd(16)}${fmt(cmp.total.extensionDelta).padStart(12)}${fmt(cmp.total.controlDelta).padStart(12)}${fmt(cmp.total.difference).padStart(12)}`,
    );
  if (cmp.storage != null)
    lines.push(
      `${"storage (est.)".padEnd(16)}${fmt(cmp.storage.extensionDeltaMb).padStart(12)}${fmt(cmp.storage.controlDeltaMb).padStart(12)}${fmt(cmp.storage.difference).padStart(12)}`,
      `  storage = navigator.storage.estimate() usage in MB, same windows; sources: extension ${cmp.storage.sources.extension ?? "n/a"}, control ${cmp.storage.sources.control ?? "n/a"}`,
    );
  lines.push(
    "",
    "Attribution stays NOT_VERIFIED until a reviewer reads both runs; one control run is one sample, so a difference inside run-to-run noise is not an extension effect.",
  );
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (files.length !== 2) {
    console.error("usage: node productPathCompare.mjs <extension-session.json> <control-session.json> [--json]");
    process.exit(2);
  }
  const [a, b] = files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
  const cmp = compareSessions(a, b);
  console.log(process.argv.includes("--json") ? JSON.stringify(cmp, null, 1) : formatComparison(cmp));
  process.exitCode = cmp.rows.length === 0 ? 1 : 0;
}
