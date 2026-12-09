// Prints the matched-control comparison of two run-v2 result files.
// usage: node dist/compare-matched.js <test.json> <control_keepalive.json>
import fs from "node:fs";
import { compareToMatchedControl, OFFSETS } from "./matched-control.js";
import { type MeasurementV1, validateMeasurement } from "./schema.js";

function read(file: string): MeasurementV1 {
  const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  const bad = validateMeasurement(raw);
  if (bad.length > 0) throw new Error(`${file}: ${bad.join("; ")}`);
  return raw as MeasurementV1;
}

const [testFile, controlFile] = process.argv.slice(2);
if (testFile === undefined || controlFile === undefined) {
  console.error("usage: node dist/compare-matched.js <test.json> <control_keepalive.json>");
  process.exitCode = 2;
} else {
  const test = read(testFile);
  const control = read(controlFile);
  const r = compareToMatchedControl(test, control);
  console.log(
    `test: ${test.mode} @ ${test.provenance.gitCommit.slice(0, 8)}  control: ${control.mode} @ ${control.provenance.gitCommit.slice(0, 8)}`,
  );
  console.log(`invalid: ${JSON.stringify(r.invalid)}`);
  console.log(
    `verdict ${r.verdict}; released ${r.released}/${r.cycles} (required ${r.required}); not verified ${r.notVerified}`,
  );
  console.log(`cycle | ${OFFSETS.map((o) => `${o} test/control/incr`).join(" | ")}`);
  for (const [cycle, row] of r.cells) {
    const cells = OFFSETS.map((o) => {
      const c = row.get(o);
      return c?.status === "measured" ? `${c.testMb}/${c.controlMb}/${c.incrementalMb}` : "NOT_VERIFIED";
    });
    console.log(`${String(cycle).padStart(5)} | ${cells.join(" | ")}`);
  }
  process.exitCode = r.verdict === "PASS" ? 0 : 1;
}
