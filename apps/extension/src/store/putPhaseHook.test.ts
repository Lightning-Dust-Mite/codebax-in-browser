import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PUT_PHASE_HOOK_DEFINE,
  PUT_PHASE_HOOK_GLOBAL,
  putPhaseHookFlagFromEnv,
  putPhaseHookProblems,
} from "../../scripts/putPhaseHookFlag.ts";
import { putPhaseHookOption } from "./configuredStore.ts";

// CIB-42: the put-phase test hook is a BUILD-TIME switch, default OFF. A release build carries neither the define nor the global's name;
// check-built (scripts/putPhaseHookFlag.ts) enforces that in both directions.
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("putPhaseHookOption in source", () => {
  it("adds nothing when the bundler defines nothing (unit tests, any unbuilt use)", () => {
    expect(putPhaseHookOption()).toEqual({});
  });

  it("forwards to the harness's global only when the switch is on", async () => {
    const seen: string[] = [];
    vi.stubGlobal(PUT_PHASE_HOOK_DEFINE, true);
    vi.stubGlobal(PUT_PHASE_HOOK_GLOBAL, (p: string) => void seen.push(p));
    await putPhaseHookOption().onPutPhase?.("tx1-writing");
    expect(seen).toEqual(["tx1-writing"]);
    vi.stubGlobal(PUT_PHASE_HOOK_DEFINE, false);
    expect(putPhaseHookOption()).toEqual({});
  });

  it("is a no-op when on but no harness installed a hook", async () => {
    vi.stubGlobal(PUT_PHASE_HOOK_DEFINE, true);
    await expect(Promise.resolve(putPhaseHookOption().onPutPhase?.("planned"))).resolves.toBeUndefined();
  });
});

describe("putPhaseHookFlagFromEnv", () => {
  it("is ON only for exactly 1", () => {
    expect(putPhaseHookFlagFromEnv({ CODEBAX_TEST_PUT_PHASE_HOOK: "1" })).toBe(true);
    for (const v of [undefined, "", "0", "true", " 1", "on"])
      expect(putPhaseHookFlagFromEnv({ CODEBAX_TEST_PUT_PHASE_HOOK: v })).toBe(false);
    expect(putPhaseHookFlagFromEnv({})).toBe(false);
  });
});

describe("putPhaseHookProblems (the check-built assertion)", () => {
  const clean = { unreplaced: [] as string[], withGlobal: [] as string[] };
  it("passes a release build with the hook absent", () => {
    const r = putPhaseHookProblems(clean, false);
    expect(r.errors).toEqual([]);
    expect(r.state).toMatch(/^OFF/);
  });

  it("fails a build that carries the hook without requesting it", () => {
    const r = putPhaseHookProblems({ ...clean, withGlobal: ["background.js"] }, false);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain("background.js");
  });

  it("fails a build whose define was not replaced, whatever was requested", () => {
    for (const requested of [false, true])
      expect(
        putPhaseHookProblems({ unreplaced: ["x.js"], withGlobal: ["x.js"] }, requested).errors.join(";"),
      ).toContain("was not replaced in x.js");
  });

  it("requires the hook in a build that requested it, and never calls that a release build", () => {
    expect(putPhaseHookProblems(clean, true).errors).toHaveLength(1);
    const r = putPhaseHookProblems({ ...clean, withGlobal: ["background.js"] }, true);
    expect(r.errors).toEqual([]);
    expect(r.state).toMatch(/never a release build/);
  });
});
