// Hydrated-DOM canary for the GitHub adapter (CIB-220 CB02-T04). Tier 2: scheduled or host-run, never a PR gate.
// adapterCanary.mjs judges the SERVER HTML; the cursor text area and the final row markup only exist after the page hydrates in a real
// browser. This module judges a snapshot taken from a hydrated page. The browser is injected (`driver`), so everything here is offline-testable;
// hydratedRun.mjs supplies a real Chrome. A page that could not be read is NOT_VERIFIED, never a pass.

import { hintFor, rowNumber, SELECTORS } from "./adapterCanary.mjs";

export const EXIT = Object.freeze({ OK: 0, MISMATCH: 1, NOT_VERIFIED: 2 });

const OID = "3541888878c4d303a8bc2ad61815f4e048f55a5d"; // sindresorhus/ky commit already used by adapterCanary.mjs
/** One commit URL and one branch URL of a stable public file. */
export const TARGETS = Object.freeze([
  { id: "blob-commit", url: `https://github.com/sindresorhus/ky/blob/${OID}/source/core/constants.ts` },
  { id: "blob-branch", url: "https://github.com/sindresorhus/ky/blob/main/source/core/constants.ts" },
]);

const check = (id, ok, detail) => ({ id, ok, detail });

/**
 * Snapshot shape (taken in the page, see hydratedRun.mjs):
 * { regions: number, cursorAreas: number, rows: [{ id: string|null, line: string|null }], embedded: string[] }
 * Returns a verdict whose every failed check names the condition that did not hold.
 */
export function judgeHydrated(snapshot, href) {
  const rows = (snapshot?.rows ?? []).map((r) => ({
    attrs: new Map([
      ...(r.id == null ? [] : [["id", r.id]]),
      ...(r.line == null ? [] : [[SELECTORS.lineNumberAttr, r.line]]),
    ]),
  }));
  const numbers = rows.map(rowNumber);
  const numbered = numbers.length > 0 && numbers.every((n) => n !== null);
  const embedded = snapshot?.embedded ?? [];
  const hint =
    embedded.length === 1 ? hintFor(embedded[0], href) : { ok: false, why: "needs exactly one embedded data script" };
  const checks = [
    check("code-region-single", snapshot?.regions === 1, `${snapshot?.regions} .${SELECTORS.region} element(s)`),
    check(
      "cursor-area-single",
      snapshot?.cursorAreas === 1,
      `${snapshot?.cursorAreas} #${SELECTORS.cursorArea} element(s)`,
    ),
    check(
      "rows-numbered",
      numbered,
      `${rows.length} .${SELECTORS.row} row(s), ${numbers.filter((n) => n === null).length} without a valid LC number`,
    ),
    check("hint-matches-url", hint.ok, hint.ok ? `sha ${hint.sha}, path ${hint.path}` : hint.why),
  ];
  return { ok: checks.every((c) => c.ok), checks, hint: hint.ok ? { sha: hint.sha, path: hint.path } : null };
}

/**
 * driver.snapshot(url) resolves to { kind: "ok", snapshot } | { kind: "unreachable", why } | { kind: "status", status }.
 * A throw is treated as unreachable. Only a snapshot can produce OK or MISMATCH.
 */
export async function runHydratedCanary({ driver, targets = TARGETS }) {
  const results = [];
  for (const t of targets) {
    let got;
    try {
      got = await driver.snapshot(t.url);
    } catch (e) {
      got = { kind: "unreachable", why: String(e?.message ?? e).slice(0, 200) };
    }
    if (got?.kind === "ok") results.push({ id: t.id, url: t.url, verdict: judgeHydrated(got.snapshot, t.url) });
    else if (got?.kind === "status")
      results.push({ id: t.id, url: t.url, verdict: "NOT_VERIFIED", why: `HTTP ${got.status}` });
    else results.push({ id: t.id, url: t.url, verdict: "NOT_VERIFIED", why: got?.why ?? "unreachable" });
  }
  const mismatch = results.some((r) => r.verdict !== "NOT_VERIFIED" && !r.verdict.ok);
  const unread = results.some((r) => r.verdict === "NOT_VERIFIED");
  const exitCode = mismatch ? EXIT.MISMATCH : unread ? EXIT.NOT_VERIFIED : EXIT.OK;
  return { exitCode, report: { schema: 1, outcome: ["OK", "MISMATCH", "NOT_VERIFIED"][exitCode], results } };
}
