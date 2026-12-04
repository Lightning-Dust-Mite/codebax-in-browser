import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Vulnerability gate (CIB-38). The gate itself is offline and deterministic: it evaluates an audit report FILE that a separate
// step produced (`pnpm audit --json > audit.json`, or the npm equivalent) against the committed waiver file. It does not run
// the audit, so by itself it proves nothing about the current dependency tree; a green result is only as fresh and as real as
// the report it was given. Fail-closed: a missing, unparseable or unrecognised report fails.
//   Fails on: any high or critical advisory without an active waiver; an advisory with a severity it does not know;
//   a malformed, expired or over-long waiver; (CLI) a waiver that no advisory in the report uses.

export const BLOCKING = new Set(["high", "critical"]);
export const KNOWN = new Set(["info", "low", "moderate", "high", "critical"]);
/** Longest allowed waiver, in days. A longer one needs a code change to this constant, reviewed like any other. */
export const MAX_WAIVER_DAYS = 90;
const DAY = 86_400_000;

/**
 * Advisories of an audit report as `{ id, pkg, severity, title }`. Understands the npm v7+ shape (`vulnerabilities[*].via[]`
 * objects with `source`) and the pnpm / npm v6 shape (`advisories{}`). Throws on any other shape, so an unknown format cannot
 * silently pass as "no advisories".
 */
function listAdvisories(report) {
  if (typeof report !== "object" || report === null || Array.isArray(report))
    throw new Error("audit report is not an object");
  const out = [];
  if (report.advisories !== undefined && typeof report.advisories === "object" && report.advisories !== null) {
    for (const [key, a] of Object.entries(report.advisories)) {
      out.push({
        id: String(a?.github_advisory_id ?? a?.id ?? key),
        pkg: String(a?.module_name ?? "?"),
        severity: String(a?.severity),
        title: String(a?.title ?? ""),
      });
    }
    return out;
  }
  if (
    report.vulnerabilities !== undefined &&
    typeof report.vulnerabilities === "object" &&
    report.vulnerabilities !== null
  ) {
    for (const [name, v] of Object.entries(report.vulnerabilities)) {
      for (const via of v?.via ?? []) {
        if (typeof via !== "object" || via === null) continue; // a string is a reference to another package's advisory
        const url = typeof via.url === "string" ? via.url : "";
        out.push({
          id: url.split("/").pop() || String(via.source),
          pkg: String(via.name ?? name),
          severity: String(via.severity),
          title: String(via.title ?? ""),
        });
      }
    }
    return out;
  }
  throw new Error("audit report has neither `advisories` nor `vulnerabilities`");
}

/** A real calendar date: the round trip rejects values V8 would roll over (2026-02-30 -> 2026-03-02). */
/**
 * Advisories of an audit report (see listAdvisories) cross-checked against the report's own `metadata.vulnerabilities` counts
 * when present: a non-zero total or a non-zero high/critical count with no listed advisory of that kind means the list was
 * truncated or not understood, and fails closed. (Counts may legitimately exceed the listing for npm v7+, which counts
 * packages, so only "counted but none listed" is treated as an error.)
 */
export function parseReport(report) {
  const out = listAdvisories(report);
  const counts = report.metadata?.vulnerabilities;
  if (counts === undefined) return out;
  if (typeof counts !== "object" || counts === null)
    throw new Error("audit report metadata.vulnerabilities is not an object");
  for (const key of ["total", ...KNOWN]) {
    const n = counts[key];
    if (n === undefined) continue;
    if (!Number.isInteger(n) || n < 0) throw new Error(`audit report metadata.vulnerabilities.${key} is not a count`);
    const listed = key === "total" ? out.length : out.filter((a) => a.severity === key).length;
    if (n > 0 && listed === 0) throw new Error(`audit report counts ${n} ${key} vulnerabilities but lists none`);
  }
  return out;
}

const isDate = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v);
};

/** Problems with waiver entries that make them unusable (all fields required; bounded, dated; not already expired). */
export function validateWaivers(doc, now) {
  const problems = [];
  const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";
  if (typeof doc !== "object" || doc === null || !Array.isArray(doc.waivers))
    return ["waivers file needs a `waivers` array"];
  for (const w of doc.waivers) {
    const id = `${w?.advisory}/${w?.package}`;
    for (const f of ["advisory", "package", "reason", "owner"])
      if (!nonEmpty(w?.[f])) problems.push(`waiver ${id}: ${f} is required`);
    if (!isDate(w?.granted) || !isDate(w?.expires)) {
      problems.push(`waiver ${id}: granted and expires must be YYYY-MM-DD dates`);
      continue;
    }
    const days = (Date.parse(`${w.expires}T00:00:00Z`) - Date.parse(`${w.granted}T00:00:00Z`)) / DAY;
    if (days <= 0) problems.push(`waiver ${id}: expires must be after granted`);
    else if (days > MAX_WAIVER_DAYS) problems.push(`waiver ${id}: lasts ${days} days, maximum is ${MAX_WAIVER_DAYS}`);
    if (Date.parse(`${w.granted}T00:00:00Z`) > now) problems.push(`waiver ${id}: granted in the future`);
    if (Date.parse(`${w.expires}T00:00:00Z`) <= now) problems.push(`waiver ${id}: expired on ${w.expires}`);
  }
  return problems;
}

/**
 * Evaluates a report. `now` is epoch milliseconds (injected, never read from the clock here). Returns
 * `{ problems, unusedWaivers, advisories, waived }`; the gate passes when `problems` is empty.
 */
export function evaluate(report, waiverDoc, now) {
  const problems = validateWaivers(waiverDoc, now);
  const advisories = parseReport(report);
  const waivers = Array.isArray(waiverDoc?.waivers) ? waiverDoc.waivers : [];
  const used = new Set();
  const waived = [];
  for (const a of advisories) {
    if (!KNOWN.has(a.severity)) {
      problems.push(`${a.pkg} ${a.id}: unknown severity "${a.severity}"`);
      continue;
    }
    if (!BLOCKING.has(a.severity)) continue;
    const w = waivers.find(
      (x) =>
        x.advisory === a.id && x.package === a.pkg && isDate(x.expires) && Date.parse(`${x.expires}T00:00:00Z`) > now,
    );
    if (w !== undefined) {
      used.add(w);
      waived.push(a);
    } else problems.push(`${a.pkg} ${a.id}: ${a.severity} advisory without an active waiver (${a.title})`);
  }
  return {
    problems,
    unusedWaivers: waivers.filter((w) => !used.has(w)).map((w) => `${w.advisory}/${w.package}`),
    advisories,
    waived,
  };
}

export function loadJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const [reportPath, ...rest] = process.argv.slice(2);
  const nowArg = rest[0] === "--now" ? rest[1] : undefined;
  const now = nowArg === undefined ? Date.now() : Date.parse(nowArg);
  if (reportPath === undefined || Number.isNaN(now)) {
    console.error("usage: node tools/quality-gates/vulnerabilities.mjs <audit.json> [--now <ISO date>]");
    process.exit(2);
  }
  let r;
  try {
    r = evaluate(loadJson(reportPath), loadJson(path.join(here, "vulnerability-waivers.json")), now);
  } catch (e) {
    console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  for (const p of r.problems) console.error(`FAIL ${p}`);
  for (const u of r.unusedWaivers) console.error(`FAIL waiver used by no advisory in this report: ${u}`);
  if (r.problems.length > 0 || r.unusedWaivers.length > 0) process.exit(1);
  console.log(`vulnerability gate: ${r.advisories.length} advisories, ${r.waived.length} waived, none blocking`);
}
