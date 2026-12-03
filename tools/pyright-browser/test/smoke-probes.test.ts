import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { ESCAPE_PROBE_SOURCE, RECURSION_PROBE_SOURCE } from "../src/smoke-probes.ts";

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
    const values = vm.runInContext(`(function () { return [["v", ${valueSource}]]; })`, context) as () => unknown;
    return JSON.parse((vm.runInContext(ESCAPE_PROBE_SOURCE, context) as (v: unknown) => string)(values())) as Record<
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
