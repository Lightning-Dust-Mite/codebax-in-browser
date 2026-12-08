// Opens the shard store with the user's saved budget (CIB-42). Every context that writes (the service worker, the Firefox event page) goes
// through here so a limit the user set on the options page applies to the next put; an unreadable setting yields the default budget.

import { type BudgetSettingOptions, readBudgetOrDefault } from "./budgetSetting";
import { openShardStore, type ShardStore, type ShardStoreOptions } from "./shardStore";

export async function openConfiguredShardStore(
  options: ShardStoreOptions = {},
  setting: BudgetSettingOptions = {},
): Promise<ShardStore> {
  return openShardStore({ ...options, budgetBytes: await readBudgetOrDefault(setting) });
}
