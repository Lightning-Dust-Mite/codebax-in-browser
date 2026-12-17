// The put-phase test hook (CIB-42) is a BUILD-TIME switch, default OFF, the same mechanism as scripts/servePartialFlag.ts. When it is on, the
// shard store the service worker opens (src/store/configuredStore.ts) forwards each put boundary to `globalThis.__cbxPutPhaseHook`, which the
// real-browser kill harness (tools/chrome-e2e/recoveryKillRun.mjs) installs over CDP. It is on only for a test build made with
// CODEBAX_TEST_PUT_PHASE_HOOK=1; in every other build `wxt build` defines it false, the branch is dead code and neither the define nor the
// global's name survives into any built script. check-built enforces that, in both directions, so a release build cannot carry the hook.

export const PUT_PHASE_HOOK_DEFINE = "__CODEBAX_TEST_PUT_PHASE_HOOK__";
export const PUT_PHASE_HOOK_GLOBAL = "__cbxPutPhaseHook";

/** ON only for exactly `1`: any other value, or none, is OFF. */
export function putPhaseHookFlagFromEnv(env: Record<string, string | undefined>): boolean {
  return env["CODEBAX_TEST_PUT_PHASE_HOOK"] === "1";
}

/** What check-built observed in the built scripts: files still naming the define, and files naming the hook's global. */
export type PutPhaseHookObservation = {
  unreplaced: readonly string[];
  withGlobal: readonly string[];
};

/** `requested` is the environment's switch at check time. A build must carry the hook exactly when it was requested; the state is always printed. */
export function putPhaseHookProblems(
  observed: PutPhaseHookObservation,
  requested: boolean,
): { errors: string[]; state: string } {
  const errors = observed.unreplaced.map((f) => `put-phase hook: ${PUT_PHASE_HOOK_DEFINE} was not replaced in ${f}`);
  if (!requested && observed.withGlobal.length > 0)
    errors.push(
      `put-phase hook: a build that did not request it carries ${PUT_PHASE_HOOK_GLOBAL} in ${observed.withGlobal.join(", ")}`,
    );
  if (requested && observed.withGlobal.length === 0)
    errors.push(`put-phase hook: requested ON but no built script carries ${PUT_PHASE_HOOK_GLOBAL}`);
  return {
    errors,
    state: requested ? "ON (test build for the kill harness, never a release build)" : "OFF (absent from the build)",
  };
}
