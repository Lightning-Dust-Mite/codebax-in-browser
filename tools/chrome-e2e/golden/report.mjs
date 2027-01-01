// Scenario evaluation, status model, exit codes, build identity and the JSON report of the golden journey runner (CIB-102).
// Statuses are never collapsed: PASS, FAIL, BLOCKED (infrastructure: network, rate limit, browser start), NOT_RUN.
// A mandatory scenario that did not run is NOT_RUN, never PASS. Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED, 3 NOT_RUN (mandatory missing).

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JUDGES } from "./judge.mjs";
import { EXPECT, PY_EXPECT, planFor, SCENARIOS } from "./scenarios.mjs";

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, BLOCKED: 2, NOT_RUN: 3 });

/**
 * @param {"g1"|"g2"|"g3"} layer
 * @param {Record<string, object|{blocked:string}|undefined>} flows observed flows by key; `{ blocked }` marks an infrastructure failure
 * @param {{ ids?: string[], language?: string, expect?: object, pyExpect?: object, pythonBuild?: boolean, screenshots?: Record<string,string[]> }} opts
 *   `pyExpect` replaces PY_EXPECT[layer] for the Python scenarios (a negative control); `pythonBuild` is true only for a run of a
 *   Python-routing build (cli.mjs --lang python): without it a plan that `needs: "python-build"` is a non-mandatory NOT_RUN.
 */
export function evaluate(layer, flows, opts = {}) {
  const expect = opts.expect ?? EXPECT[layer];
  const pyExpect = opts.pyExpect ?? PY_EXPECT[layer];
  const out = [];
  for (const s of SCENARIOS) {
    const plan = planFor(s, layer);
    if (plan === null) continue;
    if (opts.ids && !opts.ids.includes(s.id)) continue;
    if (opts.language && s.language !== opts.language) continue;
    const base = { id: s.id, title: s.title, layer, language: s.language, expected: s.expect };
    if (plan.gap !== undefined) {
      out.push({
        ...base,
        status: "NOT_RUN",
        mandatory: false,
        reasons: [`declared gap: ${plan.gap}`],
        observed: null,
        screenshots: [],
      });
      continue;
    }
    if (plan.needs === "python-build" && opts.pythonBuild !== true) {
      out.push({
        ...base,
        status: "NOT_RUN",
        mandatory: false,
        reasons: [
          "declared gap: judged only in a run of a Python-routing developer build (--lang python); this run did not use one",
        ],
        observed: null,
        screenshots: [],
      });
      continue;
    }
    if (plan.needs === "hover-observation" && flows.hover === undefined) {
      out.push({
        ...base,
        status: "NOT_RUN",
        mandatory: false,
        reasons: [
          "declared gap: no hover observation was recorded; the harness drives no hover step and the shipped extension shows no in-page hover text yet (NOT_VERIFIED, never PASS)",
        ],
        observed: null,
        screenshots: [],
      });
      continue;
    }
    const perFlow = [];
    let status = "PASS";
    const reasons = [];
    for (const key of plan.flows) {
      const flow = flows[key];
      if (flow === undefined) {
        status = worst(status, "NOT_RUN");
        reasons.push(`${key}: the flow did not run`);
        perFlow.push({ flow: key, status: "NOT_RUN", observed: null });
      } else if (flow.blocked !== undefined) {
        status = worst(status, "BLOCKED");
        reasons.push(`${key}: BLOCKED (${flow.blocked})`);
        perFlow.push({ flow: key, status: "BLOCKED", observed: null });
      } else {
        const v = JUDGES[s.id](flow, s.language === "python" ? pyExpect : expect, key);
        // NOT_VERIFIED (a judge's `notVerified`): nothing contradicted the product, but a step was never observed. NOT_RUN, never PASS.
        const unverified = v.notVerified ?? [];
        const flowStatus = v.ok ? "PASS" : v.reasons.length === 0 && unverified.length > 0 ? "NOT_RUN" : "FAIL";
        status = worst(status, flowStatus);
        for (const r of v.reasons) reasons.push(`${key}: ${r}`);
        for (const r of unverified) reasons.push(`${key}: NOT_VERIFIED: ${r}`);
        perFlow.push({ flow: key, status: flowStatus, observed: v.observed });
      }
    }
    out.push({
      ...base,
      status,
      mandatory: true,
      reasons,
      observed: perFlow,
      screenshots: plan.flows.flatMap((k) => opts.screenshots?.[k] ?? []),
    });
  }
  return out;
}

const RANK = { PASS: 0, NOT_RUN: 1, BLOCKED: 2, FAIL: 3 };
function worst(a, b) {
  return RANK[b] > RANK[a] ? b : a;
}

/** Overall verdict of the evaluated scenarios. FAIL > BLOCKED > NOT_RUN (mandatory only) > PASS; nothing judged is never PASS. */
export function overall(results) {
  const mandatory = results.filter((r) => r.mandatory);
  const has = (st) => mandatory.some((r) => r.status === st);
  let status = "PASS";
  if (has("FAIL")) status = "FAIL";
  else if (has("BLOCKED")) status = "BLOCKED";
  else if (has("NOT_RUN") || !mandatory.some((r) => r.status === "PASS")) status = "NOT_RUN";
  return { status, exitCode: EXIT[status] };
}

export function counts(results) {
  const c = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

/** sha256 of a file, or null. */
export const sha256File = (file) => {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

/** Identity of a built extension: sha256 over the sorted (relative path, content hash) list, plus the hashes of the entry files. */
export function buildIdentity(dir) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  const entries = files
    .map((f) => [path.relative(dir, f).split(path.sep).join("/"), sha256File(f)])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const tree = crypto
    .createHash("sha256")
    .update(entries.map(([p, h]) => `${p}\0${h}\n`).join(""))
    .digest("hex");
  const pick = (n) => entries.find(([p]) => p === n)?.[1] ?? null;
  return {
    dir,
    files: entries.length,
    treeSha256: tree,
    backgroundJsSha256: pick("background.js"),
    lazyJsSha256: pick("lazy.js"),
  };
}

export const osInfo = () => ({
  platform: os.platform(),
  release: os.release(),
  arch: os.arch(),
  node: process.version,
});

/** One-screen human summary. */
export function summary(report) {
  const lines = [
    `GOLDEN JOURNEY ${report.layer.toUpperCase()}  ${report.status}  (exit ${report.exitCode})  ${(report.durationMs / 1000).toFixed(1)} s`,
  ];
  for (const r of report.scenarios) {
    const tag = r.mandatory ? "" : " (not mandatory)";
    lines.push(`  ${r.status.padEnd(8)} ${r.id}  ${r.title}${tag}`);
    if (r.status !== "PASS") for (const reason of r.reasons.slice(0, 4)) lines.push(`             - ${reason}`);
  }
  const c = report.counts;
  lines.push(`  PASS ${c.PASS}  FAIL ${c.FAIL}  BLOCKED ${c.BLOCKED}  NOT_RUN ${c.NOT_RUN}`);
  lines.push("  Tier A partial behaviour is EXPERIMENTAL; these results make no accuracy claim.");
  if (report.evidenceSource !== "fresh-run")
    lines.push(`  evidence source: ${report.evidenceSource} (not a fresh browser run)`);
  return lines.join("\n");
}
