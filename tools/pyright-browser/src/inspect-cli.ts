// Usage: node src/inspect-cli.ts <emitted-dir> [--json <report.json>] [--strict] [--allow-unscanned .map,.json]
// Exit 1 on any blocking finding, on any unscanned file whose extension is not allowed, and (with --strict) on
// needs-replacement or needs-review findings. Exit 2 on a usage error. The scan is heuristic, not a security proof.
import fs from "node:fs";
import { disallowedUnscanned, scanDir } from "./inspect.ts";

const args = process.argv.slice(2);
const flagValue = (name: string): string | undefined | null => {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? null : v;
};
const usage = (): never => {
  console.error("usage: inspect-cli <emitted-dir> [--json <report.json>] [--strict] [--allow-unscanned .ext,.ext]");
  return process.exit(2);
};

const dir = args[0];
const jsonOut = flagValue("--json");
const allowRaw = flagValue("--allow-unscanned");
const known = new Set(["--json", "--strict", "--allow-unscanned"]);
if (!dir || dir.startsWith("--") || jsonOut === null || allowRaw === null) usage();
if (args.some((a, i) => a.startsWith("--") && i > 0 && !known.has(a))) usage();
if (!fs.existsSync(dir as string) || !fs.statSync(dir as string).isDirectory()) usage();

const report = scanDir(dir as string);
if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
for (const f of report.findings.filter((x) => x.classification !== "benign")) {
  console.log(`${f.classification.toUpperCase()} ${f.file}:${f.line} @${f.offset} [${f.rule}] ${f.context}`);
}
const bad = disallowedUnscanned(report, allowRaw ? allowRaw.split(",") : []);
for (const f of report.unscannedFiles) console.log(`UNSCANNED${bad.includes(f) ? " (not allowed)" : ""} ${f}`);
console.log(
  `scanned ${report.scannedFiles.length} js/html file(s); unscanned ${report.unscannedFiles.length} (wasm import sections are never inspected); ` +
    `blocking=${report.counts.blocking} needs-replacement=${report.counts["needs-replacement"]} ` +
    `needs-review=${report.counts["needs-review"]} benign=${report.counts.benign}. Heuristic scan, not a security proof.`,
);
const strict = args.includes("--strict");
const fail =
  report.counts.blocking > 0 ||
  bad.length > 0 ||
  (strict && report.counts["needs-replacement"] + report.counts["needs-review"] > 0);
process.exit(fail ? 1 : 0);
