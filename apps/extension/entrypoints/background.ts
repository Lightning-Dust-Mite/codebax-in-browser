import { selectAnalyzerHost } from "../src/analyzer/hostSelect";
import { createKeepAliveHold } from "../src/analyzer/keepAliveHold";
import { isAnalyzerTraffic } from "../src/analyzer/protocol";
import type { RuntimeLike } from "../src/analyzer/runtimePort";
import { createSwAnalyzer, PYTHON_ANALYSIS_ENABLED, SERVE_PARTIAL_TIER_A } from "../src/analyzer/swWiring";
import type { HostWorker } from "../src/analyzer/workerLifecycle";
import { createWorkerSwAnalyzer } from "../src/analyzer/workerWiring";
import { isCloudDefQuery } from "../src/cloudDefMessages";
import { createGithubApi } from "../src/githubApi";
import { isShardQuery } from "../src/messages";
import { loadSnapshot } from "../src/snapshotLoader";
import { openConfiguredShardStore } from "../src/store/configuredStore";
import { createCacheStats } from "../src/sw/cacheStats";
import { createCallBudget, tabBucket } from "../src/sw/callBudget";
import { handleCloudDef } from "../src/sw/cloudDefQuery";
import { handleIndexMessage } from "../src/sw/indexJobs";
import { isIndexMessage } from "../src/sw/indexMessages";
import { createIndexJobs } from "../src/sw/indexRegistry";
import { handleOptionsJob, isOptionsJobMessage } from "../src/sw/optionsJob";
import { createRefMemo } from "../src/sw/refMemo";
import { createRouteBound } from "../src/sw/routeBound";
import { handleShardQuery } from "../src/sw/shardQuery";
import { createCloudDefinition, createCloudRoute, isCloudMessage } from "../src/sw/swCloudRoute";
import { createTipCoalescer } from "../src/sw/tipReads";
import { handleUsagesQuery } from "../src/sw/usagesQuery";
import { handleMessage } from "../src/swHandler";
import { isUsagesQuery } from "../src/usagesMessages";

/** Replaced by the bundler (wxt.config.ts `define`): the one optional host pattern, or null when the build has no Cloud API origin. Not defined in unit tests. */
declare const __CODEBAX_CLOUD_HOST_PATTERN__: string | null | undefined;
const CLOUD_HOST_PATTERN =
  typeof __CODEBAX_CLOUD_HOST_PATTERN__ === "undefined" ? null : __CODEBAX_CLOUD_HOST_PATTERN__;

// Stateless control plane (ADR-0002 decision 3): the service worker holds no state and tolerates a cold start on every message.
// Listeners are registered synchronously at top level so a cold-started worker receives the message that woke it.
export default defineBackground(() => {
  // The analyzer path is built lazily: this only wires closures. The offscreen document, the analyzer client and its `runtime.onMessage`
  // listener come into being on the first analysis, so a page that never asks costs the worker nothing. `browser` is the chrome
  // namespace here; the adapters take the narrow subsets they use, hence the casts at this one seam.
  // CIB-152: the analyzer host is chosen by the build target, never by sniffing at run time. `import.meta.env.FIREFOX` is WXT's
  // build-time constant: a Chromium build folds it to `false` and keeps exactly the offscreen path below (the Worker host module is
  // not in its bundle); a Firefox build has no offscreen API and runs the analyzer in a dedicated Worker of this event page, kept
  // alive only while a job holds it (src/analyzer/workerLifecycle.ts, ADR-0008 sections 13 and 14).
  const keepAlive = { ping: () => browser.runtime.getPlatformInfo() };
  // CIB-230: fixed in-memory diagnostic counters, window = this worker's lifetime (src/sw/cacheStats.ts).
  const stats = createCacheStats();
  const analyzer = import.meta.env.FIREFOX
    ? createWorkerSwAnalyzer({
        runtime: browser.runtime,
        // The Firefox analyzer host: the one literal Worker construction of this background (entrypoints/analyzerWorker.ts).
        spawn: () => new Worker("/analyzerWorker.js") as HostWorker,
        keepAlive,
        openStore: () => openConfiguredShardStore({ onEvict: stats.evicted }),
      })
    : createSwAnalyzer({
        runtime: browser.runtime as unknown as RuntimeLike,
        host: selectAnalyzerHost(browser),
        openStore: () => openConfiguredShardStore({ onEvict: stats.evicted }),
      });
  // Firefox only: the event page is also kept alive while a snapshot downloads and is extracted, before the Worker lease exists, and
  // across the whole analysis step (src/analyzer/keepAliveHold.ts). Chromium keeps the plain functions.
  const hold = import.meta.env.FIREFOX ? createKeepAliveHold(keepAlive) : undefined;
  const load = hold === undefined ? loadSnapshot : hold.wrap(loadSnapshot);
  const analyze = hold === undefined ? analyzer.analyze : hold.wrap(analyzer.analyze);
  // In-memory, best-effort per worker lifetime (state lost on termination only loosens the bound). `tabs.onRemoved` needs no permission.
  const bound = createRouteBound();
  const refMemo = createRefMemo();
  const tips = createTipCoalescer();
  const budget = createCallBudget();
  // One index job at a time, per worker lifetime; after a worker restart its status answers `unknown` (the UI shows "interrupted").
  const indexJobs = createIndexJobs();
  // CIB-228: the Cloud sign-in channel exists only in a build with a Cloud API origin; without one there is no handler, no stores and no network call.
  // (The route file is named to sort after sw/optionsJob: module order shapes the minifier's names, and the default bundle must stay byte-identical.)
  const cloud =
    CLOUD_HOST_PATTERN === null
      ? null
      : createCloudRoute(CLOUD_HOST_PATTERN, {
          runtimeId: browser.runtime.id,
          optionsUrl: browser.runtime.getURL("/options.html"),
          permissions: browser.permissions,
        });
  // CIB-228: the signed-in definition lookup, same condition: no origin in the build, no lookup.
  const cloudDef =
    CLOUD_HOST_PATTERN === null
      ? null
      : createCloudDefinition(CLOUD_HOST_PATTERN, {
          runtimeId: browser.runtime.id,
          optionsUrl: browser.runtime.getURL("/options.html"),
          permissions: browser.permissions,
        });
  browser.tabs?.onRemoved?.addListener((tabId: number) => {
    bound.forgetTab(tabId);
    budget.forgetTab(tabBucket(tabId));
    indexJobs.onTabRemoved(tabId);
  });
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    // Analyzer traffic (offscreen replies) is not the control plane's: no parse, no reply, the port stays unclaimed.
    if (isAnalyzerTraffic(message)) return false;
    // The Options page's Cloud sign-in channel (CIB-228): the handler itself answers any sender but the options page `forbidden`. The first test
    // is the build constant on purpose: the bundler can fold that one, so the default build keeps none of this branch (byte-identical to one without it).
    if (CLOUD_HOST_PATTERN !== null && cloud !== null && isCloudMessage(message)) {
      void cloud(message, sender).then(sendResponse, () => undefined);
      return true;
    }
    // The Options page's job channel (CIB-227): routed before the index branch, so a foreign sender gets `forbidden` and nothing else.
    if (isOptionsJobMessage(message)) {
      void handleOptionsJob(
        { runtimeId: browser.runtime.id, optionsUrl: browser.runtime.getURL("/options.html"), jobs: indexJobs, stats },
        message,
        sender,
      ).then(sendResponse, () => undefined);
      return true;
    }
    // Store-only queries (shard, usages) never load or analyse (their deps have no load or analyze); the index messages are the one
    // branch that does, and only for an `index` request that passed the identity checks (sw/indexJobs.ts).
    // The Cloud definition query (CIB-228) shares the store-only deps below; like the sign-in channel it exists only behind the build constant.
    const viaCloud = CLOUD_HOST_PATTERN !== null && cloudDef !== null && isCloudDefQuery(message);
    if (viaCloud || isShardQuery(message) || isUsagesQuery(message) || isIndexMessage(message)) {
      const deps = {
        createApi: () => createGithubApi({ onRateSignal: budget.observe }),
        openStore: () => openConfiguredShardStore(),
        runtimeId: browser.runtime.id,
        bound,
        refMemo,
        tips,
        budget,
        pythonEnabled: PYTHON_ANALYSIS_ENABLED,
        stats,
        // Build-time switch, default off (CIB-97, ADR-0016 section 6.2): only a developer-preview build serves a Tier A hit from a partial index.
        servePartialTierA: SERVE_PARTIAL_TIER_A,
      };
      if (viaCloud && cloudDef !== null)
        void handleCloudDef({ ...deps, cloud: cloudDef }, message, sender).then(sendResponse, () => undefined);
      else if (isShardQuery(message)) void handleShardQuery(deps, message, sender).then(sendResponse, () => undefined);
      else if (isUsagesQuery(message))
        void handleUsagesQuery(deps, message, sender).then(sendResponse, () => undefined);
      else
        void handleIndexMessage({ ...deps, load, analyze, jobs: indexJobs }, message, sender).then(
          sendResponse,
          () => undefined,
        );
      return true;
    }
    void handleMessage(
      {
        // Not charged to the budget (see callBudget.ts), but a rate-limit answer here still starts the shared cool-down.
        createApi: () => createGithubApi({ onRateSignal: budget.observe }),
        load,
        analyze,
        runtimeId: browser.runtime.id,
        pythonEnabled: PYTHON_ANALYSIS_ENABLED,
      },
      message,
      sender,
    ).then(sendResponse, () => undefined);
    // Cancellation limit: `runtime.onMessage` gives a one-shot sendMessage request no disconnect or navigation event, so no
    // AbortSignal is derived here (`SwDeps.signal` stays unset); a closed content script still leaves the job to finish or hit the 120 s
    // client timeout. Cancelling on page close needs a Port channel (`runtime.onConnect`), which does not exist yet and is not invented
    // here. The signal plumbing (handleMessage -> analyze -> client.cancel and retry sleeps) is in place and tested. NOT_VERIFIED in a browser.
    // Asynchronous answer. If the worker is killed mid-download no answer is sent: the content script (CIB-27) must treat a closed
    // port as `unavailable`.
    return true;
  });
});
