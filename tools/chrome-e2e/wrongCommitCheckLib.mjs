// Routing of the wrongCommitCheck.mjs done-check (CIB-25): a live github.com report (liveWrongCommit.mjs, 14b) goes to judgeLiveReport, any
// other report to the fixture judge, unchanged. Pure.
import { judgeLiveReport } from "./liveWrongCommitLib.mjs";
import { judgeWrongCommitReport } from "./wrongCommitReport.mjs";

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** A live report carries `observations` (by scenario id) and the `targets` the driver ran against; the fixture report carries github.steps. */
export function isLiveReport(report) {
  return isObj(report) && isObj(report.observations) && isObj(report.targets);
}

/** @returns {{ kind: "live" | "fixture", ok: boolean, problems: string[] }} */
export function checkWrongCommitReport(report) {
  if (isLiveReport(report)) {
    const v = judgeLiveReport(report);
    return { kind: "live", ok: v.ok, problems: v.problems };
  }
  const v = judgeWrongCommitReport(report);
  return { kind: "fixture", ok: v.ok, problems: v.problems };
}
