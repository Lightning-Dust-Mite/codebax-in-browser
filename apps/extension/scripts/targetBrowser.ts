import path from "node:path";
import { fileURLToPath } from "node:url";

// CIB-152 (A3/A4): the build target browser. The output directory is a function of the WXT browser name, never of a gate profile:
// `chrome` -> `.output/chrome-mv3` (the default, unchanged), `edge` -> `.output/edge-mv3`, `firefox` -> `.output/firefox-mv3`.
// Firefox is MV3 only (`wxt build -b firefox --mv3`): WXT would otherwise build `firefox-mv2`, which no gate accepts.

export const TARGET_BROWSERS = ["chrome", "edge", "firefox"] as const;
export type TargetBrowser = (typeof TARGET_BROWSERS)[number];
export const DEFAULT_BROWSER: TargetBrowser = "chrome";

export function isTargetBrowser(value: unknown): value is TargetBrowser {
  return typeof value === "string" && (TARGET_BROWSERS as readonly string[]).includes(value);
}

/** The browser named by `--browser <name>` or `--browser=<name>` (also `-b`), else the default. Anything unknown throws. */
export function browserFromArgs(argv: readonly string[]): TargetBrowser {
  let value: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--browser" || a === "-b") {
      value = argv[i + 1];
      if (value === undefined) throw new Error(`${a} needs a browser name (${TARGET_BROWSERS.join(", ")})`);
      i++;
    } else if (a.startsWith("--browser=")) value = a.slice("--browser=".length);
  }
  if (value === undefined) return DEFAULT_BROWSER;
  if (!isTargetBrowser(value))
    throw new Error(`unknown target browser ${JSON.stringify(value)} (known: ${TARGET_BROWSERS.join(", ")})`);
  return value;
}

/**
 * Where the build-time sidecar reports (compiler source hashes, flag states) go, next to `.output`. Chrome keeps `.output-report`, which
 * the hosted workflows and tests read; any other browser gets its own directory, so a Firefox build can never leave reports that
 * check-built then reads for a Chrome build, or the other way round.
 */
export function reportDirName(browser: TargetBrowser): string {
  return browser === DEFAULT_BROWSER ? ".output-report" : `.output-report-${browser}`;
}

/** The WXT output directory name for a browser, always MV3. */
export function outputDirName(browser: TargetBrowser): string {
  return `${browser}-mv3`;
}

/** Absolute path of `apps/extension/.output/<browser>-mv3`. */
export function outputDirFor(browser: TargetBrowser): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".output", outputDirName(browser));
}
