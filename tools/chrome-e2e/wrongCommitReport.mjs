// Pure judge of the live wrong-commit cases (CIB-25, release-blocking) over a real-Chrome report (run.mjs report.json). The cases are the
// steps `wrong-commit-<case>-fails-closed` written by extras-late/wrongCommitFailClosed.mjs. Each must be a PASS step AND a PASS
// assertion; a missing step, a NOT_VERIFIED step (the control gate did not hold) or a failed assertion is never a pass.

export const WRONG_COMMIT_CASES = ["moved-tip", "forged-hint", "redirected-tip-read", "redirected-to-other-repo-id"];

/** @returns {{ ok: boolean, problems: string[] }} */
export function judgeWrongCommitReport(report) {
  const problems = [];
  const steps = report?.github?.steps;
  const assertions = report?.assertions;
  if (!Array.isArray(steps) || !Array.isArray(assertions))
    return { ok: false, problems: ["the report has no github.steps or assertions"] };
  for (const id of WRONG_COMMIT_CASES) {
    const name = `wrong-commit-${id}-fails-closed`;
    const s = steps.filter((x) => x?.id === name);
    if (s.length !== 1) problems.push(`${name}: expected exactly one step, found ${s.length}`);
    else if (s[0].status !== "PASS") problems.push(`${name}: step status ${s[0].status}, not PASS`);
    const a = assertions.filter((x) => x?.id === name);
    if (a.length !== 1) problems.push(`${name}: expected exactly one assertion, found ${a.length}`);
    else if (a[0].result !== "PASS") problems.push(`${name}: assertion ${a[0].result}, not PASS`);
  }
  return { ok: problems.length === 0, problems };
}
