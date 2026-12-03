// Python worker side (CIB-29): the pure function the worker entry calls for one `PyWorkerRequest`. It turns the snapshot bytes into
// the overlay's text map, runs the product indexer over the overlay through `navAdapter`, and builds the reply `workerRunner` validates.
// The overlay itself (the Pyright bundle) is injected through `createEngine`: it is NOT part of the offscreen chunk and this module
// is imported only by the worker entry. Nothing here touches a Worker, the network or the clock.
// A throw (for example the overlay refusing an invalid snapshot) is left to the worker entry: an uncaught error in the worker reaches
// the runner's `onerror`, which settles the job as `unavailable`. A cancelled outcome is never produced: cancellation terminates the worker.

import { indexPySnapshot } from "./indexSnapshot";
import { type CodebaxOccurrencesSource, createCodebaxPyEngine } from "./navAdapter";
import { DEFAULT_PY_LIMITS } from "./port";
import { createPyVfs } from "./vfs";
import type { PyWorkerReply, PyWorkerRequest } from "./workerRunner";

export type PyOverlayFactory = (repo: ReadonlyMap<string, string>) => CodebaxOccurrencesSource;

export const PY_OVERLAY_ENGINE = { id: "pyright-codebax", version: "1.1.415" } as const;

export function runPyWorkerRequest(request: PyWorkerRequest, createEngine: PyOverlayFactory): PyWorkerReply {
  const files = new Map(request.files.map((f) => [f.path, f.bytes] as const));
  // The overlay only ever sees files the bounded VFS served and that decode as UTF-8; the indexer counts the rest as skipped.
  const vfs = createPyVfs(files, DEFAULT_PY_LIMITS);
  const repo = new Map<string, string>();
  for (const key of vfs.paths) {
    const text = vfs.readText(key);
    if (text !== undefined) repo.set(key, text);
  }
  const outcome = indexPySnapshot(files, createCodebaxPyEngine(createEngine(repo), PY_OVERLAY_ENGINE));
  if (outcome.status === "cancelled") throw new Error("the indexer cancelled without a cancellation token");
  return { type: "outcome", token: request.token, outcome };
}

/** Distinct ArrayBuffers behind the reply's shards, for the worker's own `postMessage` transfer list. */
export function shardTransferList(reply: PyWorkerReply): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const bytes of reply.outcome.shards.values()) if (bytes.buffer instanceof ArrayBuffer) seen.add(bytes.buffer);
  return [...seen];
}
