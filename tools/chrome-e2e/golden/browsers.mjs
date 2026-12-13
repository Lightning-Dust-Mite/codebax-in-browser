// Browser-adapter seam of the golden journey registry (CIB-109). scenarios.mjs is change-controlled (GOLDEN-JOURNEYS.md, "Change control for
// golden tests"), so which browsers run which scenario is declared HERE, keyed by stable scenario id, and scenarios.mjs is untouched.
// Chromium is derived from the registry itself (a scenario runs on Chromium exactly when it is judged on G1), so Chromium behaviour is
// unchanged by construction. Firefox is declared per scenario: `runnable` names what a WebDriver lane can observe, `gap` says why not.
// A scenario that cannot run on a browser is NOT_RUN with that reason, never PASS.
import { planFor, SCENARIOS } from "./scenarios.mjs";

export const BROWSERS = Object.freeze(["chromium", "firefox"]);

const NO_CARD_DRIVER =
  "the Firefox lane drives the product background through WebDriver only (CIB-152 productRun); driving the in-page card (buttons, Escape, Open) on a fixture page is not implemented";

const NO_PY_ON_FIREFOX =
  "the Python G1 scenarios (mvp-1.0, CIB-103) are judged on the Chromium fixture layer only; no Firefox Python lane exists";

/**
 * Firefox declaration for every scenario id (every id must appear: browsers.test.mjs).
 * `pipeline`: the scenario's real-indexing-job half is observable (background job reaches phase complete against the local fixture
 * layer); `uncovered` is the part of the scenario's expectation the lane does NOT observe, so its status is NOT_VERIFIED, never PASS.
 */
export const FIREFOX = Object.freeze({
  "GJ-TS-INDEX-001": { gap: NO_CARD_DRIVER },
  "GJ-TS-INDEX-002": {
    pipeline:
      "a real job runs through the worker pipeline to phase complete (product background, local fixture repository)",
    uncovered: "the idle view offers Start indexing and Dismiss (no Cancel); the finished card appears",
  },
  "GJ-TS-INDEX-003": { gap: "progress states are card text; " + NO_CARD_DRIVER },
  "GJ-TS-INDEX-004": { gap: NO_CARD_DRIVER },
  "GJ-TS-IDLE-001": { gap: NO_CARD_DRIVER },
  "GJ-TS-IDLE-002": { gap: NO_CARD_DRIVER },
  "GJ-TS-NEXT-001": { gap: NO_CARD_DRIVER },
  "GJ-TS-NEXT-002": { gap: NO_CARD_DRIVER },
  "GJ-TS-NEXT-003": { gap: NO_CARD_DRIVER },
  "GJ-TS-RESULT-001": { gap: NO_CARD_DRIVER },
  "GJ-TS-OPEN-001": { gap: NO_CARD_DRIVER },
  "GJ-TS-STALE-001": { gap: "the stale chip is in-page card UI; " + NO_CARD_DRIVER },
  "GJ-TS-PARTIAL-001": { gap: "the partial-index wording is card text; " + NO_CARD_DRIVER },
  "GJ-TS-CANCEL-001": { gap: "the cancelled card and Try again are in-page card UI; " + NO_CARD_DRIVER },
  "GJ-TS-RETRY-001": { gap: "the retry flow is in-page card UI; " + NO_CARD_DRIVER },
  "GJ-TS-HOVER-001": {
    gap: "the hover journey needs an in-page hover UI that the extension does not show yet; " + NO_CARD_DRIVER,
  },
  "GJ-PY-INDEX-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-INDEX-002": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-INDEX-003": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-INDEX-004": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-IDLE-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-IDLE-002": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-NEXT-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-RESULT-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-OPEN-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-TEXT-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-USAGES-001": { gap: NO_PY_ON_FIREFOX },
  "GJ-PY-JOURNEY-001": { gap: "the Python engine journey is not ready (placeholder)" },
  "GJ-DEV-JOURNEY-001": { gap: "no device lane exists (G3 placeholder)" },
});

/**
 * @param {{id:string, layers:object}} scenario
 * @param {"chromium"|"firefox"} browser
 * @returns {{ runnable: true, ...} | { runnable: false, gap: string }}
 */
export function browserPlan(scenario, browser) {
  if (browser === "chromium") {
    const g1 = planFor(scenario, "g1");
    if (g1 === null) return { runnable: false, gap: "not part of the G1 layer" };
    if (g1.gap !== undefined) return { runnable: false, gap: g1.gap };
    return { runnable: true, flows: g1.flows };
  }
  if (browser === "firefox") {
    const f = FIREFOX[scenario.id];
    if (f === undefined) return { runnable: false, gap: "no Firefox declaration for this scenario" };
    if (f.gap !== undefined) return { runnable: false, gap: f.gap };
    return { runnable: true, pipeline: f.pipeline, uncovered: f.uncovered };
  }
  throw new Error(`unknown browser ${browser}`);
}

/** Every registry scenario with its plan for `browser`. */
export const plansFor = (browser) => SCENARIOS.map((scenario) => ({ scenario, plan: browserPlan(scenario, browser) }));
