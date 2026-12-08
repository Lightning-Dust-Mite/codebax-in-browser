// Serving a Tier A hit from a tagged partial index (ADR-0016 section 6, CIB-97) is a BUILD-TIME switch, default OFF: the same mechanism as the
// Python routing flag (scripts/pyFlag.ts). It is on only for a developer-preview build made with CODEBAX_SERVE_PARTIAL_TIER_A=1; a release
// build keeps it off until the ADR-0016 section 6.2 conditions hold. `wxt build` defines it into every bundle (src/analyzer/swWiring.ts reads
// it; undefined in unit tests) and a vite plugin records it in a sidecar report outside the extension, which check-built compares with the
// environment, so a build can neither ship ON by accident nor claim OFF while compiled ON.
import fs from "node:fs";
import path from "node:path";

export const SERVE_PARTIAL_DEFINE = "__CODEBAX_SERVE_PARTIAL_TIER_A__";
export const SERVE_PARTIAL_REPORT_FILE = "serve-partial-flag.json";

/** ON only for exactly `1`: any other value, or none, is OFF. */
export function servePartialFlagFromEnv(env: Record<string, string | undefined>): boolean {
  return env["CODEBAX_SERVE_PARTIAL_TIER_A"] === "1";
}

/** A vite plugin that records the flag the build was compiled with (outside the extension, like the Python flag report). */
export function servePartialFlagReportPlugin(
  enabled: boolean,
  reportDir = ".output-report",
): {
  name: string;
  configResolved(config: { root: string }): void;
  generateBundle(): void;
} {
  let root = process.cwd();
  return {
    name: "codebax-serve-partial-flag-report",
    configResolved(config) {
      root = config.root;
    },
    generateBundle() {
      const dir = path.join(root, reportDir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, SERVE_PARTIAL_REPORT_FILE), `${JSON.stringify({ schema: 1, enabled })}\n`);
    },
  };
}

/** What check-built observed: the recorded flag (undefined when the report is missing or malformed) and the built scripts naming the define. */
export type ServePartialObservation = {
  enabled: boolean | undefined;
  unreplaced: readonly string[];
  /** Every `servePartialTierA:!0}` / `!1}` literal found in the built background.js (the value the bundle really carries). */
  literals?: readonly string[];
};

/** The one place the bundle holds the switch after minification: the deps object literal in background.js. check-built and the hosted harness read the same text. */
export const SERVE_PARTIAL_LITERAL = /servePartialTierA:(!0|!1)\}/g;

export function parseServePartialReport(report: unknown): boolean | undefined {
  if (typeof report !== "object" || report === null) return undefined;
  const r = report as { schema?: unknown; enabled?: unknown };
  return r.schema === 1 && typeof r.enabled === "boolean" ? r.enabled : undefined;
}

/** `requested` is the environment's switch at check time. The recorded flag must equal it, both directions; the state is always printed. */
export function servePartialFlagProblems(
  flag: ServePartialObservation,
  requested: boolean,
): { errors: string[]; state: string } {
  const errors = flag.unreplaced.map((f) => `serve partial: ${SERVE_PARTIAL_DEFINE} was not replaced in ${f}`);
  if (flag.enabled === undefined) errors.push("serve partial: the build's flag report is missing or malformed");
  else if (flag.enabled !== requested)
    errors.push(
      `serve partial: the build was compiled ${flag.enabled ? "ON" : "OFF"} but CODEBAX_SERVE_PARTIAL_TIER_A requests ${requested ? "ON" : "OFF"}`,
    );
  if (flag.literals !== undefined) {
    // The built file itself: exactly one literal, equal to the recorded flag (so a change in the bundler or minifier that breaks the hosted
    // harness's flip, or a define that did not reach the code, fails the build instead of a hosted run).
    if (flag.literals.length !== 1)
      errors.push(
        `serve partial: background.js holds ${flag.literals.length} servePartialTierA literals, expected exactly 1`,
      );
    else if (flag.enabled !== undefined && (flag.literals[0] === "!0") !== flag.enabled)
      errors.push(
        `serve partial: background.js carries ${flag.literals[0]} but the build's flag report says ${flag.enabled}`,
      );
  }
  return {
    errors,
    state: flag.enabled === true ? "ON (developer preview: accuracy NOT_VERIFIED, never a release build)" : "OFF",
  };
}
