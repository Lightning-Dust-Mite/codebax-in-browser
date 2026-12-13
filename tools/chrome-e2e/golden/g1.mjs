// G1: the golden journey on the deterministic fixture in a real Chrome for Testing, through the EXISTING hosted harness (run.mjs and
// ghPhase.mjs, CIB-28 to CIB-99). No second framework: this module runs the harness once (its Tier A switch-ON child run exercises the
// experimental label) and re-judges what the harness observed against the literal expectations of scenarios.mjs (judge.mjs). The harness's
// own verdict is a gate too: a FAIL there fails the golden run whatever the scenarios say.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHROME_E2E = path.resolve(HERE, "..");
export const FLOW_KEYS = ["f1", "f2", "f3"]; // ghPhase indexFlow(1..3, ...)
// "open": the Tier A Open press (informational.openTrace); "stale": the wrong-commit hint negative control (stale chip); "partial": the
// stored partial index click (member access says the partial-index text, worker reply is partial, nothing navigates).
export const G1_FLOW_KEYS = [...FLOW_KEYS, "open", "stale", "partial", "hover"];

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Cards of one indexFlowTrace entry in the judge's shape. */
const cardsOf = (entry) => (entry === undefined ? null : entry.cards.map((c) => ({ text: c.text, shown: c.shown })));

/**
 * Normalize the harness report of one run into flows f1, f2.
 * @param {any} report a harness report.json (the Tier A switch-ON child's, which carries the label)
 */
export function flowsFromReport(report) {
  const trace = report?.github?.informational?.indexFlowTrace ?? [];
  const assertions = new Map((report?.assertions ?? []).map((a) => [a.id, a]));
  const api = report?.github?.informational?.workerApiLog ?? [];
  const segments = [];
  for (const e of trace) {
    if (e.step === "after-first-gesture") segments.push([]);
    segments.at(-1)?.push(e);
  }
  const flows = {};
  FLOW_KEYS.forEach((key, i) => {
    const seg = segments[i];
    if (seg === undefined) return;
    const n = i + 1;
    const at = (step) => seg.find((e) => e.step === step);
    const next = assertions.get(`index-flow-${n}-next-click-works-after-indexing`);
    const finishedDismissal =
      assertions.get(`index-flow-${n}-finished-view-is-dismissed-by-button`) ??
      assertions.get(`index-flow-${n}-finished-view-is-dismissed-by-escape`);
    flows[key] = {
      offer: cardsOf(at("after-first-gesture")),
      idle: cardsOf(at("idle-view")),
      afterIdleDismiss: cardsOf(at("after-idle-dismiss")),
      jobEnded: cardsOf(at("job-ended")),
      // the trace after Dismiss/Escape on the finished view when the harness recorded it (CIB-103); older reports: the harness judge's
      // verdict stands in (PASS means no card).
      afterFinishedDismiss:
        at("after-finished-dismiss") !== undefined
          ? cardsOf(at("after-finished-dismiss"))
          : finishedDismissal === undefined
            ? null
            : finishedDismissal.result === "PASS"
              ? []
              : [{ text: "(a card is still shown, per the harness judge)", shown: [] }],
      next: cardsOf(at("next-click")),
      progress: at("progress-samples")?.texts ?? at("progress-samples")?.states ?? null,
      runningCardHasCancel: at("progress-samples")?.cancelSeen ?? null,
      tarballHold: n === 3 ? (report?.github?.informational?.tarballHold ?? null) : null,
      marker: next?.detail?.marker ?? null,
      markerExpected: n,
      documentRequests: next?.detail?.documentRequestsAfterClick ?? null,
      openUrl: null,
      pipelineEvidence: {
        jobRequests: api.filter(
          (l) =>
            l.tarball === true && l.answered === true && String(l.url).endsWith(`/tar.gz/${String(n + 4).repeat(40)}`),
        ).length,
        source: "the worker downloaded this commit's fixture tarball (harness API log)",
      },
    };
  });
  // the Tier A Open press (CIB-103): the tab URL after Open, fragment included
  const open = report?.github?.informational?.openTrace;
  if (open !== undefined && open !== null) flows.open = { openUrl: open.url ?? null };
  const steps = new Map((report?.github?.steps ?? []).map((st) => [st.id, st]));
  const result = (id) => assertions.get(id)?.result ?? null;
  const staleIds = ["wrong-sha-hint-never-navigates"];
  if (staleIds.some((id) => assertions.has(id)) || steps.has("wrong-sha-hint-refuses-with-the-stale-chip")) {
    flows.stale = {
      neverNavigates: result("wrong-sha-hint-never-navigates"),
      staleChip: steps.get("wrong-sha-hint-refuses-with-the-stale-chip")?.status ?? null,
      workerRequests: assertions.get("wrong-sha-hint-never-navigates")?.detail?.newWorkerApiRequests ?? null,
    };
  }
  // hover (CIB-103): observations recorded by a harness hover step; none exists today, so the flow is absent and the scenario NOT_RUN
  const hover = report?.github?.informational?.hoverObservations;
  if (Array.isArray(hover)) flows.hover = { observations: hover };
  const partialIds = {
    memberText: "tier-a-member-access-says-partial-index-text",
    workerReply: "tier-a-worker-reply-is-partial-without-external",
    click: "tier-a-click-shows-the-partial-label-and-navigates-nowhere",
  };
  if (Object.values(partialIds).some((id) => assertions.has(id)))
    flows.partial = Object.fromEntries(Object.entries(partialIds).map(([k, id]) => [k, result(id)]));
  return flows;
}

/** Run the harness (a fresh browser run). Returns { outDir, code, signal, durationMs }. */
export function runHarness({ chromeBin, extDir, swBundle, outDir, env = process.env }) {
  const started = Date.now();
  fs.mkdirSync(outDir, { recursive: true });
  const r = spawnSync(process.execPath, [path.join(CHROME_E2E, "run.mjs")], {
    env: { ...env, CHROME_BIN: chromeBin, EXT_DIR: extDir, SW_BUNDLE: swBundle, OUT_DIR: outDir, PROVENANCE_JSON: "" },
    stdio: ["ignore", fs.openSync(path.join(outDir, "harness-stdout.log"), "w"), "inherit"],
    timeout: 25 * 60_000,
  });
  return { outDir, code: r.status, signal: r.signal, durationMs: Date.now() - started };
}

/** What a finished (or missing) harness output directory says. `crashed` means no report at all: infrastructure, retryable. */
export function readHarnessOutput(outDir) {
  const parent = readJson(path.join(outDir, "report.json"));
  const child = readJson(path.join(outDir, "tier-a-on", "report.json"));
  return { parent, child, crashed: parent === null };
}

export function screenshotsOf(outDir) {
  const out = [];
  for (const sub of ["", "tier-a-on"]) {
    const dir = path.join(outDir, sub, "screenshots");
    if (fs.existsSync(dir))
      for (const f of fs.readdirSync(dir)) if (f.endsWith(".png")) out.push(path.join(sub, "screenshots", f));
  }
  return out;
}
