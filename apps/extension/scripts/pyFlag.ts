// The Python routing switch is derived from the build (CIB-26, ADR-0010 decision 8), not a bare constant. `wxt build` runs BEFORE
// copyPyEngine, so the flag cannot be read from the built files: it is computed from the same environment copyPyEngine reads and
// handed to the bundler as a `define`. Default false: no CODEBAX_PY_ENGINE_DIR, no Python routing. check-built then asserts the flag
// is on iff the engine state is INCLUDED (pyBuildProblems), so an engine-less build can never route Python and an engine build
// cannot silently ship with the routing off.
import fs from "node:fs";
import path from "node:path";

/** The global the bundler replaces with a boolean literal (src/analyzer/swWiring.ts reads it; undefined in unit tests). */
export const PY_FLAG_DEFINE = "__CODEBAX_PY_ANALYSIS__";
export const PY_FLAG_REPORT_FILE = "py-flag.json";

/** On only when a Python engine directory is named, the same condition under which copyPyEngine copies an engine. */
export function pyAnalysisFlagFromEnv(env: Record<string, string | undefined>): boolean {
  const dir = env["CODEBAX_PY_ENGINE_DIR"];
  return dir !== undefined && dir !== "";
}

/** A vite plugin that records the flag the build was compiled with (outside the extension, like the TypeScript source report). */
export function pyFlagReportPlugin(
  enabled: boolean,
  reportDir = ".output-report",
): {
  name: string;
  configResolved(config: { root: string }): void;
  generateBundle(): void;
} {
  let root = process.cwd();
  return {
    name: "codebax-py-flag-report",
    configResolved(config) {
      root = config.root;
    },
    generateBundle() {
      const dir = path.join(root, reportDir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, PY_FLAG_REPORT_FILE), `${JSON.stringify({ schema: 1, enabled })}\n`);
    },
  };
}

/** What check-built observed: the recorded flag (undefined when the report is missing or malformed) and the built scripts that still
 * name the define (it was not replaced, so the guarded read in swWiring.ts silently fell back to false). */
export type PyFlagObservation = { enabled: boolean | undefined; unreplaced: readonly string[] };

export function parsePyFlagReport(report: unknown): boolean | undefined {
  if (typeof report !== "object" || report === null) return undefined;
  const r = report as { schema?: unknown; enabled?: unknown };
  return r.schema === 1 && typeof r.enabled === "boolean" ? r.enabled : undefined;
}

/** `included` is whether the engine state of the build is INCLUDED. The flag must equal it, both directions. */
export function pyFlagProblems(flag: PyFlagObservation, included: boolean): string[] {
  const errors = flag.unreplaced.map((f) => `py flag: ${PY_FLAG_DEFINE} was not replaced in ${f}`);
  if (flag.enabled === undefined) return [...errors, "py flag: the build's flag report is missing or malformed"];
  if (flag.enabled && !included)
    errors.push("py flag: Python routing is ON but the engine is not INCLUDED in the build");
  if (!flag.enabled && included) errors.push("py flag: the engine is INCLUDED but Python routing is OFF in the build");
  return errors;
}
