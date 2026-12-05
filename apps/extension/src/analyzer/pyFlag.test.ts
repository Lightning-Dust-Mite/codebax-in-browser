import { describe, expect, it } from "vitest";
import { pyBuildProblems } from "../../scripts/pyBuildChecks.ts";
import { PY_FLAG_DEFINE, parsePyFlagReport, pyAnalysisFlagFromEnv, pyFlagProblems } from "../../scripts/pyFlag.ts";
import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";
import { PYTHON_ANALYSIS_ENABLED } from "./swWiring.ts";

// CIB-26: the Python routing flag is derived from the build and must be on iff the engine is INCLUDED. These judge the same
// pyBuildProblems call check-built makes, on a file list (no engine bytes needed: the verdict is injected).
const WORKER =
  '(function(){"use strict";importScripts("/pyright/codebaxEngine.js","/pyright/typeshed-stdlib.js");})();';
const withEngine = [PY_WORKER_FILE, ...PY_ENGINE_FILES];
const without = ["background.js"];

function judge(files: readonly string[], enabled: boolean | undefined, unreplaced: readonly string[] = []) {
  const lines: string[] = [];
  const errors = pyBuildProblems(
    files,
    (rel) => (rel === PY_WORKER_FILE ? WORKER : ""),
    (l) => lines.push(l),
    { verify: () => ({ ok: true, errors: [] }), flag: { enabled, unreplaced } },
  );
  return { errors, log: lines.join("\n") };
}

describe("PYTHON_ANALYSIS_ENABLED in source", () => {
  it("is false when the bundler defines nothing (unit tests, any unbuilt use)", () => {
    expect(PYTHON_ANALYSIS_ENABLED).toBe(false);
  });
});

describe("pyAnalysisFlagFromEnv", () => {
  it("defaults to false with no engine directory", () => {
    expect(pyAnalysisFlagFromEnv({})).toBe(false);
    expect(pyAnalysisFlagFromEnv({ CODEBAX_PY_ENGINE_DIR: "" })).toBe(false);
  });
  it("is false when only the require switch is set (the build then fails in copyPyEngine)", () => {
    expect(pyAnalysisFlagFromEnv({ CODEBAX_REQUIRE_PY_ENGINE: "1" })).toBe(false);
  });
  it("is true when an engine directory is named", () => {
    expect(pyAnalysisFlagFromEnv({ CODEBAX_PY_ENGINE_DIR: "/tmp/engine" })).toBe(true);
  });
});

describe("parsePyFlagReport", () => {
  it("reads only a well-formed report", () => {
    expect(parsePyFlagReport({ schema: 1, enabled: true })).toBe(true);
    expect(parsePyFlagReport({ schema: 1, enabled: false })).toBe(false);
    expect(parsePyFlagReport(undefined)).toBeUndefined();
    expect(parsePyFlagReport({ schema: 2, enabled: true })).toBeUndefined();
    expect(parsePyFlagReport({ schema: 1, enabled: "true" })).toBeUndefined();
  });
});

describe("check-built flag assertion (pyBuildProblems)", () => {
  it("passes flag off with the engine NOT_INCLUDED (the production default)", () => {
    expect(judge(without, false).errors).toEqual([]);
  });
  it("passes flag on with the engine INCLUDED", () => {
    const r = judge(withEngine, true);
    expect(r.errors).toEqual([]);
    expect(r.log).toContain("py engine: INCLUDED");
    expect(r.log).toContain("py flag: routing ON");
  });
  it("negative control: flag on with the engine NOT_INCLUDED fails", () => {
    expect(judge(without, true).errors).toEqual([
      "py flag: Python routing is ON but the engine is not INCLUDED in the build",
    ]);
  });
  it("negative control: flag off with the engine INCLUDED fails", () => {
    expect(judge(withEngine, false).errors).toEqual([
      "py flag: the engine is INCLUDED but Python routing is OFF in the build",
    ]);
  });
  it("fails closed when the flag report is missing", () => {
    expect(judge(without, undefined).errors).toEqual(["py flag: the build's flag report is missing or malformed"]);
  });
  it("fails when a built script still names the define (it was not replaced)", () => {
    expect(judge(without, false, ["background.js"]).errors).toEqual([
      `py flag: ${PY_FLAG_DEFINE} was not replaced in background.js`,
    ]);
  });
  it("is skipped when no flag observation is given (existing callers)", () => {
    const noRead = (): string => "";
    const noLog = (): void => undefined;
    expect(pyBuildProblems(without, noRead, noLog)).toEqual([]);
  });
});

describe("pyFlagProblems", () => {
  it("accepts the two consistent pairs only", () => {
    expect(pyFlagProblems({ enabled: true, unreplaced: [] }, true)).toEqual([]);
    expect(pyFlagProblems({ enabled: false, unreplaced: [] }, false)).toEqual([]);
    expect(pyFlagProblems({ enabled: true, unreplaced: [] }, false)).toHaveLength(1);
    expect(pyFlagProblems({ enabled: false, unreplaced: [] }, true)).toHaveLength(1);
  });
});
