// Lazy composition of the service-worker analyzer path (CIB-28, ADR-0002 decision 3): nothing here touches the runtime until the
// first analysis is asked for. The lifecycle, the runtime port (which registers the one `runtime.onMessage` listener) and the
// client are built on that first call and reused after it; before it the service worker holds no listener, timer or document
// for the analyzer. A cancelled job that does not release in time recycles the offscreen document (client `forceRelease`).

import type { ShardStore } from "../store/shardStore";
import { createCooperative } from "../sw/cooperative";
import { yieldToEventLoop } from "../tar";
import { type AnalyzerClient, type ClientOptions, createAnalyzerClient } from "./client";
import type { HostChoice } from "./hostSelect";
import { createOffscreenLifecycle } from "./offscreenLifecycle";
import type { RuntimeLike } from "./runtimePort";
import { type AnalysisReply, type AnalyzeSnapshot, createAnalysis } from "./swAnalysis";
import { createSwPort, offscreenUrlOf } from "./swPort";

/** Replaced by the bundler with a boolean literal (wxt.config.ts `define`, scripts/pyFlag.ts); not defined in unit tests. */
declare const __CODEBAX_PY_ANALYSIS__: boolean | undefined;

/**
 * Python routing switch handed to `SwDeps.pythonEnabled` by the background entry (CIB-29, ADR-0010 decision 8). Derived from the build
 * (CIB-26): on only when the build names an engine directory (CODEBAX_PY_ENGINE_DIR), default false. With it on and no engine, a
 * Python page would download a snapshot only to be told `unavailable`, so check-built fails any build whose flag differs from the
 * engine state being INCLUDED.
 */
export const PYTHON_ANALYSIS_ENABLED: boolean =
  typeof __CODEBAX_PY_ANALYSIS__ === "undefined" ? false : __CODEBAX_PY_ANALYSIS__;

/** Replaced by the bundler with a boolean literal (wxt.config.ts `define`, scripts/servePartialFlag.ts); not defined in unit tests. */
declare const __CODEBAX_SERVE_PARTIAL_TIER_A__: boolean | undefined;

/**
 * Serving switch handed to `ShardQueryDeps.servePartialTierA` by the background entry (CIB-97, ADR-0016 section 6.2): on only for a build made
 * with CODEBAX_SERVE_PARTIAL_TIER_A=1 (developer preview), default false. Release builds keep it off; check-built asserts the flag state.
 */
export const SERVE_PARTIAL_TIER_A: boolean =
  typeof __CODEBAX_SERVE_PARTIAL_TIER_A__ === "undefined" ? false : __CODEBAX_SERVE_PARTIAL_TIER_A__;

export type SwAnalyzerEnv = {
  runtime: RuntimeLike;
  /** Chosen by `selectAnalyzerHost`; with `none` the analyzer path answers `unavailable: no-host` and builds nothing. */
  host: HostChoice;
  openStore: () => Promise<Pick<ShardStore, "putSnapshot" | "close">>;
  /** Timeouts for tests; production uses the client defaults. */
  clientOptions?: Pick<ClientOptions, "timeoutMs" | "cancelAckMs" | "releaseMs">;
};

export type SwAnalyzer = { analyze: AnalyzeSnapshot; client: () => AnalyzerClient };

/** The slicing helper of the extraction-to-analysis handoff (CIB-26): wall clock, the background yield the extractor uses. */
const cooperative = (stop: () => boolean) =>
  createCooperative({ now: () => performance.now(), yieldFn: yieldToEventLoop, stop });

export function createSwAnalyzer(env: SwAnalyzerEnv): SwAnalyzer {
  const { host } = env;
  if (host.kind === "none") {
    const noHost: AnalysisReply = { status: "unavailable", reason: "no-host" };
    return {
      analyze: async () => noHost,
      client: () => {
        throw new Error("no analyzer host in this browser");
      },
    };
  }
  let built: AnalyzerClient | undefined;
  const client = (): AnalyzerClient => {
    if (built !== undefined) return built;
    const offscreenUrl = offscreenUrlOf(env.runtime);
    const lifecycle = createOffscreenLifecycle({ api: host.api, url: offscreenUrl });
    built = createAnalyzerClient({
      ...env.clientOptions,
      port: createSwPort({ runtime: env.runtime, offscreen: lifecycle, cooperative }),
      runtimeId: env.runtime.id,
      offscreenUrl,
      forceRelease: () => void lifecycle.recycle(),
    });
    return built;
  };
  return { client, analyze: createAnalysis({ client, openStore: env.openStore, cooperative }) };
}
