import { browser } from "wxt/browser";
import { createOffscreenPort, swUrlOf } from "../../src/analyzer/offscreenPort";
import type { RuntimeLike } from "../../src/analyzer/runtimePort";
import { createPyAnalyzer } from "../../src/indexer/py/driver";
import { PY_JOB_TIMEOUT_MS } from "../../src/indexer/py/pyWorkerFiles";
import type { WorkerLike } from "../../src/indexer/py/workerRunner";
import type { LibFiles } from "../../src/indexer/ts/host";
import { LIB_BLOB } from "../../src/indexer/ts/libBlob";
import { decodeLibs } from "../../src/indexer/ts/libCodec";
import { startOffscreenHandler } from "../../src/indexer/ts/offscreenHandler";

// Offscreen analyzer host (ADR-0002 decision 4, CIB-28): the one place the TypeScript compiler runs. It answers requests from this
// extension's own service worker only (the sender predicate lives in the port and the handler) and has no network API: the compiler
// ships in this bundle, and the lib .d.ts files are packed into it at build time (src/indexer/ts/libBlob.ts), unpacked here with
// DecompressionStream. The module is in the analyzer zone (src/gates/boundaries.ts), so it cannot reach the fetcher or the snapshot
// loader, and lintOffscreen runs on the built bundle. The listener is registered at once; a TypeScript request waits for the lazy lib decode, other languages do not.
// `browser` is the chrome namespace; the port takes the narrow subset it uses.
const runtime = browser.runtime as unknown as RuntimeLike;
// The libs are decoded on the first TypeScript request, once, and shared by every later one (ADR-0018 gap G5, CIB-121): a
// Python-only session never decodes them, and a Python request or a cancel is not held behind the decode (no `gatePort`).
let libs: Promise<LibFiles | null> | null = null;
const getLibs = (): Promise<LibFiles | null> => {
  libs ??= decodeLibs(LIB_BLOB);
  return libs;
};

// Python (ADR-0010 decisions 2 and 7, CIB-29): the driver and its worker runner are built here and injected into the handler. No worker
// exists until the first `python` request reaches the runner (lazy spawn); `cancel` and the job deadline terminate it, and closing this
// document reclaims it (no idle timers). Nothing in the service worker sends `language: "python"` yet (routing is a separate change), so
// no Python request arrives and no worker is created today; real-browser behaviour is NOT_VERIFIED until the hosted Chrome run.
// THE ONE `Worker` CONSTRUCTION SITE of the extension (founder decision 2026-12-04, ADR-0010 Option A): the literal
// `new Worker("/pyWorker.js")`, written exactly so, one argument, no options. The offscreen lint (scripts/offscreenAstLint.ts) accepts
// this identity-bound shape once, only when the built pyWorker.js passes its own profile; any other spelling fails the build.
const python = createPyAnalyzer({
  // `postMessage` is overloaded on the DOM `Worker`; the runner uses only the (message, transfer) form that `WorkerLike` names.
  createWorker: () => new Worker("/pyWorker.js") as WorkerLike,
  timeoutMs: PY_JOB_TIMEOUT_MS,
});

startOffscreenHandler({
  python,
  port: createOffscreenPort({ runtime }),
  runtimeId: runtime.id,
  swUrl: swUrlOf(runtime),
  getLibFiles: getLibs,
  // The service worker always sends bytes; there is no shared store to resolve a reference against.
  resolveRef: () => null,
});
