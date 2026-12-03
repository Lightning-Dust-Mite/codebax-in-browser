// Usage: node src/inspect-cli.ts <emitted-dir> [--json <report.json>] [--strict]
// Exit 1 on any blocking finding (and on needs-replacement with --strict), 2 on usage error.
import fs from "node:fs";
import { scanDir } from "./inspect.ts";

const args = process.argv.slice(2);
const dir = args[0];
const jsonIdx = args.indexOf("--json");
const jsonOut = jsonIdx === -1 ? undefined : args[jsonIdx + 1];
if (!dir || dir.startsWith("--") || (jsonIdx !== -1 && !jsonOut)) {
  console.error("usage: inspect-cli <emitted-dir> [--json <report.json>] [--strict]");
  process.exit(2);
}
const report = scanDir(dir);
if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
for (const f of report.findings.filter((x) => x.classification !== "benign")) {
  console.log(`${f.classification.toUpperCase()} ${f.file}:${f.line} @${f.offset} [${f.rule}] ${f.context}`);
}
console.log(
  `scanned ${report.scannedFiles.length} js file(s); unscanned ${report.unscannedFiles.length}; ` +
    `blocking=${report.counts.blocking} needs-replacement=${report.counts["needs-replacement"]} benign=${report.counts.benign}`,
);
const strict = args.includes("--strict");
process.exit(report.counts.blocking > 0 || (strict && report.counts["needs-replacement"] > 0) ? 1 : 0);
