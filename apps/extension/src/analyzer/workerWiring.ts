// Lazy composition of the Worker analyzer host (CIB-152 B2, ADR-0008 sections 12.6 and 13): the Firefox counterpart of the
// `offscreen` branch of swWiring.ts, kept in its own module so the Chromium background bundle is not changed by it (the background
// entry selects this factory only in a Firefox build, by WXT's build-time `import.meta.env.FIREFOX`). The same client, the same
// analysis composition and the same limits: one job in flight (client MAX_IN_FLIGHT), the same timeouts, the same verdict parsing
// and abstention. Nothing touches the runtime or spawns a Worker until the first analysis is asked for.

import { type AnalyzerClient, createAnalyzerClient } from "./client";
import type { RuntimeLike } from "./runtimePort";
import { createAnalysis } from "./swAnalysis";
import type { SwAnalyzer, SwAnalyzerEnv } from "./swWiring";
import { createWorkerLifecycle, type HostWorker, type KeepAlive } from "./workerLifecycle";
import { ANALYZER_WORKER_PATH, createWorkerPort } from "./workerPort";

export type WorkerAnalyzerEnv = {
  runtime: Pick<RuntimeLike, "id" | "getURL">;
  /** Constructs the analyzer Worker (production: the one literal Worker construction of the Firefox background). */
  spawn: () => HostWorker;
  keepAlive: KeepAlive;
  openStore: SwAnalyzerEnv["openStore"];
  clientOptions?: SwAnalyzerEnv["clientOptions"];
};

export function createWorkerSwAnalyzer(env: WorkerAnalyzerEnv): SwAnalyzer {
  let built: AnalyzerClient | undefined;
  const client = (): AnalyzerClient => {
    if (built !== undefined) return built;
    const workerUrl = env.runtime.getURL(ANALYZER_WORKER_PATH);
    const lifecycle = createWorkerLifecycle({ spawn: env.spawn, keepAlive: env.keepAlive });
    built = createAnalyzerClient({
      ...env.clientOptions,
      port: createWorkerPort({ lifecycle, runtimeId: env.runtime.id, workerUrl }),
      runtimeId: env.runtime.id,
      // The client's only accepted reply origin; the port attributes the owned Worker's messages to exactly this URL.
      offscreenUrl: workerUrl,
      forceRelease: () => void lifecycle.recycle(),
    });
    return built;
  };
  return { client, analyze: createAnalysis({ client, openStore: env.openStore }) };
}
