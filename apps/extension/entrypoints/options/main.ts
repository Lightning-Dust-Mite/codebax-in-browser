import { createCloudOptIn, idbOptInStore } from "../../src/cloud/cloudOptIn";
import { buildRevisionLine } from "../../src/options/buildRevision";
import { cloudPanel } from "../../src/options/cloudPanel";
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

/** Replaced by the bundler (wxt.config.ts `define`): the one optional host pattern, or null when the build has no Cloud API origin. Not defined in unit tests. */
declare const __CODEBAX_CLOUD_HOST_PATTERN__: string | null | undefined;
const CLOUD_HOST_PATTERN =
  typeof __CODEBAX_CLOUD_HOST_PATTERN__ === "undefined" ? null : __CODEBAX_CLOUD_HOST_PATTERN__;

/** Replaced by the bundler (wxt.config.ts `define`): the 12-hex build revision of an evaluation build, or null. Not defined in unit tests. */
declare const __CODEBAX_BUILD_REVISION__: string | null | undefined;
const BUILD_REVISION = typeof __CODEBAX_BUILD_REVISION__ === "undefined" ? null : __CODEBAX_BUILD_REVISION__;

const root = document.getElementById("app");
if (root !== null) {
  // The page's one extension call (src/gates/options-gate.ts counts exactly one): the job panel and, when built in, the Cloud panel share it. It is a
  // block-scoped const on purpose: with no Cloud origin its only use is the job panel and the bundler inlines it, so the default page is unchanged.
  const send = (m: unknown) => chrome.runtime.sendMessage(m);
  renderOptions(root, {
    openStore: () => openShardStore(),
    budgetBytes: DEFAULT_BUDGET_BYTES,
    job: { send },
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

  // CIB-228 (ADR-0011 options gate): Cloud is off by default, so with no configured origin nothing below exists in the built page. With one, the
  // panel asks for the optional host permission only on the user's click (the browser's permission request needs the gesture) and turning it off removes
  // it. Sign-in and sign-out are messages to the service worker, which does the network work (src/sw/cloudSignIn.ts). The adapter below is the only
  // place the page names the permissions API, one call each.
  if (CLOUD_HOST_PATTERN !== null) {
    const optIn = createCloudOptIn({
      origin: CLOUD_HOST_PATTERN,
      permissions: {
        contains: (q) => chrome.permissions.contains(q),
        request: (q) => chrome.permissions.request(q),
        remove: (q) => chrome.permissions.remove(q),
      },
      store: idbOptInStore(),
    });
    root.after(cloudPanel(document, { optIn, send }).node);
  }
  // CIB-45: an evaluation build names its revision in one footer line. With no revision nothing below exists in the built page.
  if (BUILD_REVISION !== null) document.body.append(buildRevisionLine(document, BUILD_REVISION));
}
