import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  ESCAPE_PROBE_SOURCE,
  RECURSION_PROBE_SOURCE,
  SWEEP_REQUIRED,
  type SweepReport,
  sweepFailures,
} from "../src/smoke-probes.ts";

type Recursion = { bad: string[]; caught: Record<string, number>; unchecked: number };
const recursion = (sandbox: object, fnsSource: string): Recursion => {
  const context = vm.createContext(sandbox);
  const fns = vm.runInContext(`(function () { return ${fnsSource}; })`, context) as () => unknown;
  return JSON.parse((vm.runInContext(RECURSION_PROBE_SOURCE, context) as (f: unknown) => string)(fns())) as Recursion;
};

describe("recursion probe", () => {
  it("is clean for guest-realm functions and actually exercises the stack limit", () => {
    const r = recursion(
      Object.create(null),
      '[["guest fn", () => 1], ["guest throw", () => { throw new Error("x"); }]]',
    );
    expect(r.bad).toEqual([]);
    expect(r.caught["(plain overflow)"]).toBeGreaterThan(0);
    expect(r.caught["guest fn"]).toBeGreaterThan(0);
    expect(r.caught["guest throw"]).toBeGreaterThan(0);
  });

  it("detects the reviewed flaw: a HOST function handed to the guest leaks a host-realm error near stack exhaustion", () => {
    const sandbox = Object.create(null) as Record<string, unknown>;
    sandbox.hostNow = () => performance.now();
    const r = recursion(sandbox, '[["host fn", () => hostNow()]]');
    expect(r.bad.length).toBeGreaterThan(0);
    expect(r.bad[0]).toBe("host fn: object");
  });
});

describe("escape probe", () => {
  const probe = (sandbox: object, valueSource: string): Record<string, string> => {
    const context = vm.createContext(sandbox);
    const holder = vm.runInContext(`({ v: ${valueSource} })`, context) as object;
    return JSON.parse((vm.runInContext(ESCAPE_PROBE_SOURCE, context) as (h: object) => string)(holder)) as Record<
      string,
      string
    >;
  };
  it("answers undefined for guest objects", () => {
    expect(probe(Object.create(null), "({ a: 1 })")).toEqual({ v: "undefined" });
  });
  it("answers object when the context was created from a plain host object (the global reaches the host)", () => {
    expect(probe({}, "globalThis")).toEqual({ v: "object" });
  });
  it("answers object for a host function handed in", () => {
    const sandbox = Object.create(null) as Record<string, unknown>;
    sandbox.h = () => 1;
    expect(probe(sandbox, "h")).toEqual({ v: "object" });
  });
});

describe("sweepFailures", () => {
  const ok = (): SweepReport => ({
    bad: [],
    checked: Object.fromEntries(SWEEP_REQUIRED.map((n) => [n, 1])),
    mustThrowNotThrown: [],
    notThrown: [],
    unchecked: 0,
    absent: [],
  });
  it("is empty for a clean, fully exercised report", () => {
    expect(sweepFailures(ok())).toEqual([]);
  });
  it("reports a leak, a must-throw construct that did not throw, and a route that was never exercised", () => {
    const r = ok();
    r.bad = ["import(fs): object"];
    r.mustThrowNotThrown = ["RegExp(bad pattern)"];
    r.checked["import(node:fs)"] = 0;
    expect(sweepFailures(r)).toEqual([
      "leak: import(fs): object",
      "did not throw as required: RegExp(bad pattern)",
      "route not exercised: import(node:fs)",
    ]);
  });
});

// The sweep runs in a child node: the guest dynamic-import hook is only honoured with --experimental-vm-modules, which the vitest worker does not have.
describe("sweep in a real guest context (child node process)", () => {
  const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "sweep-runner.ts");
  const sweep = (mode: string, flags: string[]): { report: SweepReport; failures: string[] } => {
    const r = spawnSync(process.execPath, [...flags, runner, mode], { encoding: "utf8", timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split("\n").pop() as string) as { report: SweepReport; failures: string[] };
  };

  it("keeps every enumerated construct in the guest realm, including dynamic import of each specifier kind", () => {
    const { report, failures } = sweep("normal", ["--experimental-vm-modules", "--no-warnings"]);
    expect(failures).toEqual([]);
    for (const n of [
      "import(x)",
      "import(node:fs)",
      "import(fs)",
      "import(data:text/javascript,export default 1)",
      "import(./x.js)",
    ])
      expect(report.checked[n]).toBe(1);
  });

  it("MUTANT: omitting the importModuleDynamically hook turns the sweep red (host-realm rejection reaches process)", () => {
    const { report, failures } = sweep("omit-hook", ["--experimental-vm-modules", "--no-warnings"]);
    expect(report.bad.some((b) => b.startsWith("import(node:fs): object"))).toBe(true);
    expect(failures.length).toBeGreaterThan(0);
  });

  it("MUTANT: running without --experimental-vm-modules also turns the sweep red (the hook is then ignored)", () => {
    const { report, failures } = sweep("normal", ["--no-warnings"]);
    expect(report.bad.some((b) => b.startsWith("import(x): object"))).toBe(true);
    expect(failures.length).toBeGreaterThan(0);
  });
});
