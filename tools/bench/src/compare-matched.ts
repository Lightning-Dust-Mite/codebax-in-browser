// Prints the matched-control comparison of two run-v2 result files.
// usage: node dist/compare-matched.js <test.json> <control_keepalive.json>
import fs from "node:fs";
import { compareCli } from "./compare-report.js";

process.exitCode = compareCli(
  process.argv.slice(2),
  (f) => JSON.parse(fs.readFileSync(f, "utf8")) as unknown,
  (l) => console.log(l),
);
