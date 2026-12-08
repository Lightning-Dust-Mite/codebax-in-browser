// Golden coverage of the Find Usages Alt-click journey (CIB-31) on the deterministic fixture in a real Chrome for Testing. It judges what the
// EXISTING hosted harness (run.mjs and ghPhase.mjs step 6b) already observed; it starts no browser and changes no existing golden file.
//   node tools/chrome-e2e/golden/altClickUsages.mjs --reuse DIR     (DIR: the output directory of a harness run, as for cli.mjs --reuse)
// Exit codes as cli.mjs: 0 PASS, 1 FAIL, 3 NOT_RUN (a required observation is missing: never PASS).
// The expectations are literal and hand-written: nothing is derived from the code under test.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ALT_USAGES_ID = "GJ-TS-USAGES-001";
/** The fixture commit the displayed page is at, and the one URL a usages row may navigate to. Any other sha is a wrong-commit navigation. */
export const DISPLAYED_ROW_URL =
  "https://github.com/fixture-owner/fixture-repo/blob/1234567890abcdef1234567890abcdef12345678/src/util.ts";

/** Each check: the harness assertion id, and a literal predicate on its recorded detail. */
export const CHECKS = Object.freeze([
  {
    id: "alt-click-claimed-in-code-lines",
    expect: "a trusted Alt-only click on a code token reaches the page and is claimed (default prevented)",
    ok: (d) =>
      d?.altEntry?.alt === true &&
      d.altEntry.ctrl === false &&
      d.altEntry.meta === false &&
      d.altEntry.trusted === true &&
      d.altEntry.prevented === true,
  },
  {
    id: "usages-panel-closed-to-the-page-world",
    expect: "the panel is mounted and invisible to the page's own world",
    ok: (d) => d?.panelMounted === true && d.pageView?.usages === false,
  },
  {
    id: "usages-worker-reply-observed",
    expect: "the worker answered the usages request with rows for the declaration",
    ok: (d) => typeof d?.detail === "string" && d.detail.startsWith("rows for declaration"),
  },
  {
    id: "usages-panel-shows-rows-for-displayed-commit",
    expect: 'the panel left "loading" in state usages or partial with at least one row',
    ok: (d) =>
      (d?.panelState === "usages" || d?.panelState === "partial") && Number.isInteger(d.panelRows) && d.panelRows >= 1,
  },
  {
    id: "no-handle-published-on-the-page",
    expect: "the Alt-click publishes no global on the page",
    ok: (d) => Array.isArray(d?.published) && d.published.length === 0,
  },
  {
    id: "click-never-navigates-to-wrong-commit",
    expect: `no navigation to another commit; only ${DISPLAYED_ROW_URL} is allowed`,
    ok: (d) =>
      Array.isArray(d?.wrong) &&
      d.wrong.length === 0 &&
      Array.isArray(d.exact) &&
      d.exact.every((u) => u === DISPLAYED_ROW_URL),
  },
  {
    id: "row-click-never-navigates-to-wrong-commit",
    expect: `a usages row click never leaves the displayed commit; only ${DISPLAYED_ROW_URL} is allowed`,
    ok: (d) =>
      Array.isArray(d?.wrong) &&
      d.wrong.length === 0 &&
      Array.isArray(d.exact) &&
      d.exact.every((u) => u === DISPLAYED_ROW_URL),
  },
  {
    id: "row-click-navigates-exactly-once-to-displayed-commit",
    expect: `a usages row in another file navigates exactly once, to ${DISPLAYED_ROW_URL}`,
    ok: (d) =>
      d?.expected === DISPLAYED_ROW_URL &&
      Array.isArray(d.exact) &&
      d.exact.length === 1 &&
      d.exact[0] === DISPLAYED_ROW_URL &&
      Array.isArray(d.wrong) &&
      d.wrong.length === 0,
  },
]);

/** @param {{assertions?: {id: string, result: string, detail?: any}[]}|null} report one harness report.json */
export function judgeAltClickUsages(report) {
  const byId = new Map((report?.assertions ?? []).map((a) => [a.id, a]));
  const reasons = [];
  let status = "PASS";
  for (const c of CHECKS) {
    const a = byId.get(c.id);
    if (a === undefined) {
      if (status === "PASS") status = "NOT_RUN";
      reasons.push(`${c.id}: not observed`);
    } else if (a.result !== "PASS" || !c.ok(a.detail)) {
      status = "FAIL";
      reasons.push(`${c.id}: ${a.result}, expected ${c.expect}; observed ${JSON.stringify(a.detail)}`);
    }
  }
  return { id: ALT_USAGES_ID, status, reasons };
}

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

/** Judge both runs of a harness output directory (the parent run and the Tier A switch-ON child); the worst status wins. */
export function judgeOutputDir(dir) {
  const rank = { PASS: 0, NOT_RUN: 1, FAIL: 2 };
  const runs = [path.join(dir, "report.json"), path.join(dir, "tier-a-on", "report.json")];
  const results = runs.map((f) => judgeAltClickUsages(readJson(f)));
  return results.reduce((w, r) => (rank[r.status] > rank[w.status] ? r : w), results[0]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--reuse");
  if (i < 0 || process.argv[i + 1] === undefined) {
    console.error("usage: altClickUsages.mjs --reuse HARNESS_OUT_DIR");
    process.exit(3);
  }
  const r = judgeOutputDir(process.argv[i + 1]);
  console.log(`${r.id} ${r.status}`);
  for (const x of r.reasons) console.log(`  ${x}`);
  process.exit({ PASS: 0, FAIL: 1, NOT_RUN: 3 }[r.status]);
}
