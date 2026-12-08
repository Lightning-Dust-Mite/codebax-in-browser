// Negative controls (CIB-103). A control is DETECTED only when the SPECIFIC scenarios it is designed to break FAIL, not merely when the
// suite fails somewhere: an unrelated failure (a flaky step, an infrastructure FAIL, another regression) proves nothing about the control.
// The expected ids are written by hand, like every other golden expectation.

export const CONTROL_EXPECTATIONS = Object.freeze({
  // the CIB-99 re-ask removed: the next lookup shows the held "not indexed" answer instead of the definition label
  "reask-off": Object.freeze(["GJ-TS-NEXT-001", "GJ-TS-NEXT-002", "GJ-TS-RESULT-001"]),
  // the expected line number is off by one: only the label judge can notice
  "tamper-line": Object.freeze(["GJ-TS-RESULT-001"]),
  // the expected Open URL names another commit: only the Open judge can notice
  "wrong-commit": Object.freeze(["GJ-TS-OPEN-001"]),
  // Python (CIB-103, --lang python). The re-ask removed from lazy.js: the next gesture shows the held "not indexed" answer, no navigation
  "py-reask-off": Object.freeze(["GJ-PY-NEXT-001", "GJ-PY-RESULT-001", "GJ-PY-OPEN-001"]),
  // the expected definition URL names another commit, or the line is off by one: only the Python Open judge can notice
  "py-wrong-commit": Object.freeze(["GJ-PY-OPEN-001"]),
  "py-tamper-line": Object.freeze(["GJ-PY-OPEN-001"]),
});

/**
 * @param {string} name a key of CONTROL_EXPECTATIONS
 * @param {{ id: string, status: string }[]} scenarios evaluated scenarios (and gates) of the run
 * @returns {{ detected: boolean, expectedFailures: string[], failedScenarios: string[], missing: string[], notFailed: string[], unrelatedFailures: string[] }}
 */
export function controlOutcome(name, scenarios) {
  const expectedFailures = CONTROL_EXPECTATIONS[name];
  if (expectedFailures === undefined) throw new Error(`unknown negative control ${name}`);
  const failedScenarios = [...new Set(scenarios.filter((s) => s.status === "FAIL").map((s) => s.id))];
  const present = new Set(scenarios.map((s) => s.id));
  const missing = expectedFailures.filter((id) => !present.has(id));
  const notFailed = expectedFailures.filter((id) => present.has(id) && !failedScenarios.includes(id));
  return {
    detected: missing.length === 0 && notFailed.length === 0,
    expectedFailures: [...expectedFailures],
    failedScenarios,
    missing,
    notFailed,
    unrelatedFailures: failedScenarios.filter((id) => !expectedFailures.includes(id)),
  };
}
