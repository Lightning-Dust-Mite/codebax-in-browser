import { renderOptions } from "../../src/options/view";
import { type BudgetSetting, openBudgetSetting } from "../../src/store/budgetSetting";
import { DEFAULT_BUDGET_BYTES } from "../../src/store/policy";
import { openShardStore } from "../../src/store/shardStore";

// Options page (ADR-0011, CIB-33): index storage management. Opens the shard store directly (same extension origin as the service
// worker) and renders with textContent only. No network, no timer: it loads once and then reacts to clicks. The one message (CIB-227,
// ADR-0011 addendum; supersedes "no message") is the job panel's request to the service worker: the single call below, injected as `job.send`,
// the only extension call the options gate allows (src/gates/options-gate.ts). Registered
// in the manifest as options_ui {page: options.html, open_in_tab: true}; never injected into a web page.
// CIB-42: the cache limit is a user setting (store/budgetSetting.ts); each call opens and closes its own handle.
async function withSetting<T>(run: (s: BudgetSetting) => Promise<T>): Promise<T> {
  const s = await openBudgetSetting();
  try {
    return await run(s);
  } finally {
    s.close();
  }
}

const root = document.getElementById("app");
if (root !== null)
  renderOptions(root, {
    openStore: () => openShardStore(),
    budgetBytes: DEFAULT_BUDGET_BYTES,
    job: { send: (m) => chrome.runtime.sendMessage(m) },
    limit: {
      get: () => withSetting((s) => s.get()),
      set: (bytes) => withSetting((s) => s.set(bytes)),
      reset: () => withSetting((s) => s.reset()),
      enforce: async (bytes) => {
        const store = await openShardStore({ budgetBytes: bytes });
        try {
          await store.evictTo(bytes);
        } finally {
          store.close();
        }
      },
    },
  });
