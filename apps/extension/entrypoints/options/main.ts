import { renderOptions } from "../../src/options/view";
import { DEFAULT_BUDGET_BYTES } from "../../src/store/policy";
import { openShardStore } from "../../src/store/shardStore";

// Options page (ADR-0011, CIB-33): index storage management. Opens the shard store directly (same extension origin as the service
// worker) and renders with textContent only. No message, no network, no timer: it loads once and then reacts to clicks. Registered
// in the manifest as options_ui {page: options.html, open_in_tab: true}; never injected into a web page.
const root = document.getElementById("app");
if (root !== null) renderOptions(root, { openStore: () => openShardStore(), budgetBytes: DEFAULT_BUDGET_BYTES });
