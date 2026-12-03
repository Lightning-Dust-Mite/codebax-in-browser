// Lazy composition of the service-worker analyzer path (CIB-28, ADR-0002 decision 3): nothing here touches the runtime until the
// first analysis is asked for. The lifecycle, the runtime port (which registers the one `runtime.onMessage` listener) and the
// client are built on that first call and reused after it; before it the service worker holds no listener, timer or document
// for the analyzer. A cancelled job that does not release in time recycles the offscreen document (client `forceRelease`).

import type { ShardStore } from "../store/shardStore";
import { type AnalyzerClient, type ClientOptions, createAnalyzerClient } from "./client";
import { createOffscreenLifecycle, type OffscreenApi } from "./offscreenLifecycle";
import type { RuntimeLike } from "./runtimePort";
import { type AnalyzeSnapshot, createAnalysis } from "./swAnalysis";
import { createSwPort, offscreenUrlOf } from "./swPort";

/**
 * Python routing switch handed to `SwDeps.pythonEnabled` by the background entry (CIB-29, ADR-0010 decision 8). Stays false until the
 * offscreen Python worker is wired (PR G): with it on and no worker, a Python page would download a snapshot only to be told
 * `unavailable`. Flipping it is its own reviewed change.
 */
export const PYTHON_ANALYSIS_ENABLED = false;

export type SwAnalyzerEnv = {
  runtime: RuntimeLike;
  offscreenApi: OffscreenApi;
  openStore: () => Promise<Pick<ShardStore, "putSnapshot" | "close">>;
  /** Timeouts for tests; production uses the client defaults. */
  clientOptions?: Pick<ClientOptions, "timeoutMs" | "cancelAckMs" | "releaseMs">;
};

export type SwAnalyzer = { analyze: AnalyzeSnapshot; client: () => AnalyzerClient };

export function createSwAnalyzer(env: SwAnalyzerEnv): SwAnalyzer {
  let built: AnalyzerClient | undefined;
  const client = (): AnalyzerClient => {
    if (built !== undefined) return built;
    const offscreenUrl = offscreenUrlOf(env.runtime);
    const lifecycle = createOffscreenLifecycle({ api: env.offscreenApi, url: offscreenUrl });
    built = createAnalyzerClient({
      ...env.clientOptions,
      port: createSwPort({ runtime: env.runtime, offscreen: lifecycle }),
      runtimeId: env.runtime.id,
      offscreenUrl,
      forceRelease: () => void lifecycle.recycle(),
    });
    return built;
  };
  return { client, analyze: createAnalysis({ client, openStore: env.openStore }) };
}
