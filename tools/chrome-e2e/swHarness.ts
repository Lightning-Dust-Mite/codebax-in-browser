// Evaluated INSIDE the extension's real service worker by the hosted Chrome harness (run.mjs). It composes the production service-worker
// analyzer modules of this checkout exactly as apps/extension/src/analyzer/swWiring.ts does (lifecycle -> port -> client -> analysis),
// except that the lifecycle is kept in a variable so the harness can hold the offscreen document open for its CSP controls and memory
// samples. Nothing here is mocked: chrome.offscreen, chrome.runtime messaging, the offscreen handler, the TypeScript compiler and the
// IndexedDB shard store are the real ones. Bundled by bundle.mjs into one IIFE; never part of the shipped extension.

import { configFingerprint, languageOfPath, snapshotKeyFor } from "../../apps/extension/src/analyzer/analysisKey";
import { createAnalyzerClient } from "../../apps/extension/src/analyzer/client";
import {
  type ChromeOffscreenLike,
  chromeOffscreenApi,
  createOffscreenLifecycle,
  type Lease,
} from "../../apps/extension/src/analyzer/offscreenLifecycle";
import type { RuntimeLike } from "../../apps/extension/src/analyzer/runtimePort";
import { createAnalysis } from "../../apps/extension/src/analyzer/swAnalysis";
import { createSwPort, offscreenUrlOf } from "../../apps/extension/src/analyzer/swPort";
import { makeSnapshotIdentity } from "../../apps/extension/src/snapshot/identity";
import { openShardStore } from "../../apps/extension/src/store/shardStore";

declare const chrome: unknown;

type Input = {
  files: Record<string, string>;
  identity: { repoId: number; owner: string; repo: string; sha: string };
};

const runtime = (chrome as { runtime: unknown }).runtime as RuntimeLike;
const offscreenUrl = offscreenUrlOf(runtime);
const lifecycle = createOffscreenLifecycle({
  api: chromeOffscreenApi(chrome as ChromeOffscreenLike),
  url: offscreenUrl,
});
const client = createAnalyzerClient({
  port: createSwPort({ runtime, offscreen: lifecycle }),
  runtimeId: runtime.id,
  offscreenUrl,
  forceRelease: () => void lifecycle.recycle(),
});
const analyze = createAnalysis({ client: () => client, openStore: () => openShardStore() });

let held: Lease | null = null;

const enc = new TextEncoder();
function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

const harness = {
  extensionId: runtime.id,
  offscreenUrl,
  /** Create the offscreen document through the production lifecycle (chrome.offscreen.createDocument) and keep it. */
  async hold(): Promise<{ created: true }> {
    held = await lifecycle.acquire();
    return { created: true };
  },
  /** Let the document close (the lifecycle closes it when the last lease leaves). */
  release(): { released: boolean } {
    const had = held !== null;
    held?.release();
    held = null;
    return { released: had };
  },
  async contexts(): Promise<number> {
    const c = chrome as ChromeOffscreenLike;
    return (await c.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length;
  },
  async analyze(input: Input) {
    const identity = makeSnapshotIdentity(input.identity);
    if (identity === null) throw new Error("fixture identity rejected");
    const files = new Map(Object.entries(input.files).map(([p, t]): [string, Uint8Array] => [p, enc.encode(t)]));
    const language = languageOfPath("src/main.ts");
    if (language === null) throw new Error("no language");
    const reply = await analyze({ identity, language, files, coverage: { complete: true } });
    const key = snapshotKeyFor(identity, await configFingerprint(files, language), language);
    const store = await openShardStore();
    const shards: Record<string, string> = {};
    try {
      const entries = await store.list();
      for (const path of Object.keys(input.files).filter((p) => p.endsWith(".ts"))) {
        const got = await store.getShard(key, path);
        if (got.ok) shards[path] = b64(got.bytes);
      }
      return { reply, shards, storeEntries: entries.length };
    } finally {
      store.close();
    }
  },
  /** A fetch from the service worker to a URL the harness chose, to prove the Network channel records this target. */
  async probeFetch(url: string): Promise<string> {
    try {
      const r = await fetch(url, { cache: "no-store" });
      return `status ${r.status}`;
    } catch (e) {
      return `error ${(e as Error).name}`;
    }
  },
};

(globalThis as unknown as { __cbx: typeof harness }).__cbx = harness;
