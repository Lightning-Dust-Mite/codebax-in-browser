import { compareToMatchedControl, OFFSETS } from "./matched-control.js";
import { type MeasurementV1, validateMeasurement } from "./schema.js";

/** Exit codes: 0 PASS, 1 any other verdict (FAIL or NOT_VERIFIED), 2 usage or unreadable or invalid input. */
export function compareCli(
  args: readonly string[],
  readJson: (file: string) => unknown,
  log: (line: string) => void,
): number {
  const [testFile, controlFile] = args;
  if (testFile === undefined || controlFile === undefined) {
    log("usage: node dist/compare-matched.js <test.json> <control_keepalive.json>");
    return 2;
  }
  const read = (file: string): MeasurementV1 => {
    const raw = readJson(file);
    const bad = validateMeasurement(raw);
    if (bad.length > 0) throw new Error(`${file}: ${bad.join("; ")}`);
    return raw as MeasurementV1;
  };
  let test: MeasurementV1;
  let control: MeasurementV1;
  try {
    test = read(testFile);
    control = read(controlFile);
  } catch (e) {
    log(`cannot read input: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const r = compareToMatchedControl(test, control);
  log(
    `test: ${test.mode} @ ${test.provenance.gitCommit.slice(0, 8)}  control: ${control.mode} @ ${control.provenance.gitCommit.slice(0, 8)}`,
  );
  log(`invalid: ${JSON.stringify(r.invalid)}`);
  log(
    `verdict ${r.verdict}; released ${r.released}/${r.cycles} (required ${r.required}); not verified ${r.notVerified}`,
  );
  log(`cycle | ${OFFSETS.map((o) => `${o} test/control/incr`).join(" | ")}`);
  for (const [cycle, row] of r.cells) {
    const cells = OFFSETS.map((o) => {
      const c = row.get(o);
      return c?.status === "measured" ? `${c.testMb}/${c.controlMb}/${c.incrementalMb}` : "NOT_VERIFIED";
    });
    log(`${String(cycle).padStart(5)} | ${cells.join(" | ")}`);
  }
  return r.verdict === "PASS" ? 0 : 1;
}
