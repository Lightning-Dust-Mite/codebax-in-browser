// usage: node dist/analyze-session.js <session.json> [--out <growth.json>] [--series <name>[,<name>...]]  names: ext@pre tree@pre ext@post_+0s ext@post_+30s (default tree@pre,ext@post_+0s)
// Writes the growth analysis of a product-path session. Exit 0 whatever the verdict (the file is the result); 2 on an invalid input.
import fs from "node:fs";
import {
  analyzeSessionGrowth,
  DEFAULT_PRIMARY,
  SERIES_NAMES,
  type SeriesName,
  type SessionMeasurementV1,
  validateSession,
} from "./session-growth.js";

export function runAnalyze(
  argv: readonly string[],
  read: (p: string) => string,
  write: (p: string, s: string) => void,
): number {
  const file = argv[0];
  if (file === undefined || file.startsWith("--")) {
    console.error("usage: analyze-session <session.json> [--out <file>] [--series <name>]");
    return 2;
  }
  const opt = (k: string): string | undefined => {
    const i = argv.indexOf(`--${k}`);
    return i < 0 ? undefined : argv[i + 1];
  };
  const series = (opt("series")?.split(",") ?? DEFAULT_PRIMARY) as SeriesName[];
  const unknown = series.find((n) => !SERIES_NAMES.includes(n));
  if (unknown !== undefined) {
    console.error(`unknown series ${unknown}; one of ${SERIES_NAMES.join(", ")}`);
    return 2;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(read(file));
  } catch (e) {
    console.error(`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const problems = validateSession(parsed);
  if (problems.length > 0) {
    console.error(`invalid session file: ${problems.join("; ")}`);
    return 2;
  }
  const report = analyzeSessionGrowth(parsed as SessionMeasurementV1, series);
  const out = `${JSON.stringify(report, null, 1)}\n`;
  const target = opt("out");
  if (target === undefined) process.stdout.write(out);
  else write(target, out);
  console.error(
    `growth verdict ${report.verdict} on ${series.join("+")} under proposed parameters; parametersRatified: false`,
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`)
  process.exitCode = runAnalyze(
    process.argv.slice(2),
    (p) => fs.readFileSync(p, "utf8"),
    (p, s) => fs.writeFileSync(p, s),
  );
