// Python worker entry (CIB-29): the pure logic of the dedicated worker's script. `startPyWorker` installs `onmessage` on the worker
// scope that is handed in; the real `self`, the Pyright bundle and the typeshed stdlib are NOT touched here, they arrive through
// `load`, so this module stays free of the network, dynamic code and the `Worker` global and is testable with plain fakes.
//  - `load` runs once, lazily, on the first message. It must return the overlay's `engine` global (an object with a
//    `createCodebaxEngine` function) and the `stdlib` global (a plain object of string values that includes `VERSIONS`); the stdlib
//    `Map` the overlay wants is built once from it.
//  - a bad request, a bad engine global or a bad stdlib THROWS. In a worker an uncaught error reaches the runner's `onerror`, which
//    settles the job as `unavailable`; the worker is never answered with a made-up reply. The overlay's own RangeError propagates.
//  - a failed `load` is remembered: `load` is not retried, and every later message rethrows that same error (deterministic; the
//    runner drops the worker after the first error anyway and the next job respawns a fresh one).
//  - per-path checks only: case-only collisions and NFC-equivalent keys are enforced by the overlay's validateSnapshotKeys
//    (tools/pyright-browser/overlay/codebaxEngine.ts:139, a RangeError that propagates) and by the driver before it spawns a job.
//  - `PyWorkerScope` is a structural slice. PyWorkerScope assignability from the real DedicatedWorkerGlobalScope is not verified
//    (tsconfig extends the generated .wxt/tsconfig.json; webworker lib presence unverified); the entrypoint PR must adapt it with a
//    typed adapter or cast.
//  - an engine instance is rebuilt per request in a long-lived worker and nothing disposes the previous Program: memory growth is
//    unmeasured and must be measured before wiring (hosted chrome-e2e informational heap).

import { isSafePath, LIMITS } from "../../analyzer/protocol";
import type { CodebaxOccurrencesSource } from "./navAdapter";
import type { PyWorkerRequest } from "./workerRunner";
import { runPyWorkerRequest, shardTransferList } from "./workerSide";

/** The slice of the worker global scope this entry uses. */
export type PyWorkerScope = {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
};

/** What `load` hands over: the raw (untrusted) engine and stdlib globals. */
export type PyWorkerGlobals = { engine: unknown; stdlib: unknown };

type Ready = { create: (repo: ReadonlyMap<string, string>) => CodebaxOccurrencesSource };

const isPlain = (x: unknown): x is Record<string, unknown> => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
};

function hasExactKeys(o: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => own.includes(k));
}

function buildStdlib(raw: unknown): ReadonlyMap<string, string> {
  if (!isPlain(raw)) throw new TypeError("py worker: the stdlib global is not a plain object");
  const stdlib = new Map<string, string>();
  for (const [path, text] of Object.entries(raw)) {
    if (typeof text !== "string") throw new TypeError("py worker: a stdlib entry is not a string");
    stdlib.set(path, text);
  }
  if (!stdlib.has("VERSIONS")) throw new TypeError("py worker: the stdlib global has no VERSIONS");
  return stdlib;
}

function buildReady(globals: PyWorkerGlobals): Ready {
  const engine = globals.engine;
  if ((typeof engine !== "object" && typeof engine !== "function") || engine === null)
    throw new TypeError("py worker: the engine global is missing");
  const factory: unknown = (engine as { createCodebaxEngine?: unknown }).createCodebaxEngine;
  if (typeof factory !== "function") throw new TypeError("py worker: createCodebaxEngine is not a function");
  const stdlib = buildStdlib(globals.stdlib);
  return {
    // The overlay result is the `occurrences` source the product adapter wraps; its shape is the overlay's contract.
    create: (repo) => factory.call(engine, { repo, stdlib }) as CodebaxOccurrencesSource,
  };
}

/** Strict parse of one request; the sender is the runner, but the message crossed a thread boundary. Each property is read once. */
function parseRequest(data: unknown): PyWorkerRequest {
  if (!isPlain(data) || !hasExactKeys(data, ["type", "token", "files"]))
    throw new TypeError("py worker: malformed request");
  const { type, token, files } = data;
  if (type !== "index") throw new TypeError("py worker: unknown request type");
  if (typeof token !== "number" || !Number.isSafeInteger(token) || token < 0 || token > LIMITS.maxCount)
    throw new TypeError("py worker: invalid token");
  if (!Array.isArray(files) || files.length > LIMITS.maxFiles) throw new TypeError("py worker: invalid files");
  const seen = new Set<string>();
  const out: PyWorkerRequest["files"] = [];
  let total = 0;
  for (const entry of files as unknown[]) {
    if (!isPlain(entry) || !hasExactKeys(entry, ["path", "bytes"]))
      throw new TypeError("py worker: malformed file entry");
    const { path, bytes } = entry;
    if (!isSafePath(path) || seen.has(path)) throw new TypeError("py worker: invalid or duplicate path");
    // A view over a SharedArrayBuffer would be shared with the sender and cannot be transferred back.
    if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer))
      throw new TypeError("py worker: file bytes are not an ArrayBuffer-backed Uint8Array");
    total += bytes.byteLength;
    if (total > LIMITS.maxTotalBytes) throw new TypeError("py worker: request too large");
    seen.add(path);
    out.push({ path, bytes });
  }
  return { type, token, files: out };
}

export function startPyWorker(scope: PyWorkerScope, load: () => PyWorkerGlobals): void {
  let state: { ok: true; ready: Ready } | { ok: false; error: unknown } | null = null;
  scope.onmessage = (event) => {
    if (state === null) {
      try {
        state = { ok: true, ready: buildReady(load()) };
      } catch (error) {
        state = { ok: false, error };
      }
    }
    if (!state.ok) throw state.error;
    const request = parseRequest(event.data);
    const reply = runPyWorkerRequest(request, state.ready.create);
    scope.postMessage(reply, shardTransferList(reply));
  };
}
