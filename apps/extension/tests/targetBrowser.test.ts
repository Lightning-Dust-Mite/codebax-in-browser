import path from "node:path";
import { describe, expect, it } from "vitest";
import { browserFromArgs, outputDirFor, outputDirName, reportDirName } from "../scripts/targetBrowser.ts";

describe("target browser output directory (CIB-152 A3)", () => {
  it("defaults to chrome and keeps the .output/chrome-mv3 directory", () => {
    expect(browserFromArgs([])).toBe("chrome");
    expect(outputDirName("chrome")).toBe("chrome-mv3");
    expect(outputDirFor("chrome").endsWith(path.join(".output", "chrome-mv3"))).toBe(true);
  });

  it("derives the directory from the WXT browser name, always MV3", () => {
    expect(outputDirName("edge")).toBe("edge-mv3");
    expect(outputDirName("firefox")).toBe("firefox-mv3");
  });

  it("reads --browser <name>, --browser=<name> and -b <name>", () => {
    expect(browserFromArgs(["--browser", "firefox"])).toBe("firefox");
    expect(browserFromArgs(["--browser=edge"])).toBe("edge");
    expect(browserFromArgs(["x", "-b", "firefox"])).toBe("firefox");
  });

  it("rejects an unknown browser and a missing value instead of falling back to chrome", () => {
    expect(() => browserFromArgs(["--browser", "safari"])).toThrow(/unknown target browser/);
    expect(() => browserFromArgs(["--browser=chrome-mv3"])).toThrow(/unknown target browser/);
    expect(() => browserFromArgs(["--browser"])).toThrow(/needs a browser name/);
  });

  it("keeps .output-report for chrome and gives every other browser its own report directory", () => {
    expect(reportDirName("chrome")).toBe(".output-report");
    expect(reportDirName("firefox")).toBe(".output-report-firefox");
    expect(reportDirName("edge")).toBe(".output-report-edge");
  });
});
