// Pure judge of the live wrong-commit cases (CIB-25, release-blocking) over a real-Chrome report (run.mjs report.json). The cases are the
// steps `wrong-commit-<case>-fails-closed` written by extras-late/wrongCommitFailClosed.mjs. Each must be a PASS step AND a PASS
// assertion whose recorded observation, judged again here, is a pass; a missing step, a NOT_VERIFIED step (the control gate did not hold),
// a failed assertion or a stored PASS that its own observation contradicts is never a pass.

import { CASE_IDS, judgeWrongCommitCase } from "./extras-late/wrongCommitFailClosed.mjs";

export const WRONG_COMMIT_CASES = CASE_IDS;

const isEntry = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** @returns {{ ok: boolean, problems: string[] }} */
export function judgeWrongCommitReport(report) {
  const problems = [];
  const steps = report?.github?.steps;
  const assertions = report?.assertions;
  if (!Array.isArray(steps) || !Array.isArray(assertions))
    return { ok: false, problems: ["the report has no github.steps or assertions"] };
  if (!steps.every(isEntry)) problems.push("github.steps holds a malformed (non-object) entry");
  if (!assertions.every(isEntry)) problems.push("assertions holds a malformed (non-object) entry");
  for (const id of WRONG_COMMIT_CASES) {
    const name = `wrong-commit-${id}-fails-closed`;
    const s = steps.filter((x) => isEntry(x) && x.id === name);
    if (s.length !== 1) problems.push(`${name}: expected exactly one step, found ${s.length}`);
    else if (s[0].status !== "PASS") problems.push(`${name}: step status ${s[0].status}, not PASS`);
    const a = assertions.filter((x) => isEntry(x) && x.id === name);
    if (a.length !== 1) problems.push(`${name}: expected exactly one assertion, found ${a.length}`);
    else if (a[0].result !== "PASS") problems.push(`${name}: assertion ${a[0].result}, not PASS`);
    else {
      const observed = a[0].detail?.observed;
      if (!isEntry(observed)) problems.push(`${name}: the assertion records no observation to re-derive from`);
      else if (!judgeWrongCommitCase(id, observed).ok)
        problems.push(`${name}: the recorded observation is not a pass (stored result PASS contradicts it)`);
    }
  }
  return { ok: problems.length === 0, problems };
}
