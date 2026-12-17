// Opens the shard store with the user's saved budget (CIB-42). Every context that writes (the service worker, the Firefox event page) goes
// through here so a limit the user set on the options page applies to the next put; an unreadable setting yields the default budget.

import { type BudgetSettingOptions, readBudgetOrDefault } from "./budgetSetting";
import { openShardStore, type PutPhase, type ShardStore, type ShardStoreOptions } from "./shardStore";

/** Replaced by the bundler with a boolean literal (wxt.config.ts `define`, scripts/putPhaseHookFlag.ts); not defined in unit tests. */
declare const __CODEBAX_TEST_PUT_PHASE_HOOK__: boolean | undefined;

/** Forwards a put boundary to the kill harness's hook. Referenced only from the guarded branch below, so a build with the switch off drops it with its global name. */
function forwardPutPhase(phase: PutPhase): void | Promise<void> {
  return (globalThis as { __cbxPutPhaseHook?: (p: PutPhase) => void | Promise<void> }).__cbxPutPhaseHook?.(phase);
}

/**
 * CIB-42 build-time switch, default off: on only for a test build made with CODEBAX_TEST_PUT_PHASE_HOOK=1. The define must stay written
 * directly in this condition so the bundler folds it to `false` and removes `forwardPutPhase`; check-built asserts the global's name is
 * absent from every script of a build that did not request the hook.
 */
export function putPhaseHookOption(): Pick<ShardStoreOptions, "onPutPhase"> {
  return typeof __CODEBAX_TEST_PUT_PHASE_HOOK__ !== "undefined" && __CODEBAX_TEST_PUT_PHASE_HOOK__
    ? { onPutPhase: forwardPutPhase }
    : {};
}

export async function openConfiguredShardStore(
  options: ShardStoreOptions = {},
  setting: BudgetSettingOptions = {},
): Promise<ShardStore> {
  return openShardStore({ ...putPhaseHookOption(), ...options, budgetBytes: await readBudgetOrDefault(setting) });
}
