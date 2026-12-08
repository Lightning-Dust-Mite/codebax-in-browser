import { gatePort } from "../src/analyzer/gatedPort";
import { createWorkerScopePort, PARENT_SENDER, type WorkerScopeLike } from "../src/analyzer/workerScopePort";
import { createPyAnalyzer } from "../src/indexer/py/driver";
import { PY_JOB_TIMEOUT_MS } from "../src/indexer/py/pyWorkerFiles";
import type { WorkerLike } from "../src/indexer/py/workerRunner";
import type { LibFiles } from "../src/indexer/ts/host";
import { LIB_BLOB } from "../src/indexer/ts/libBlob";
import { decodeLibs } from "../src/indexer/ts/libCodec";
import { startOffscreenHandler } from "../src/indexer/ts/offscreenHandler";

// Firefox analyzer host (CIB-152 B2, ADR-0008 sections 12.6, 13 and 14): Firefox has no offscreen API, so the event page spawns this
// dedicated Worker instead (`new Worker("/analyzerWorker.js")` in entrypoints/background.ts, Firefox build only). It is the offscreen
// entry (entrypoints/offscreen/main.ts) with the port swapped: the same handler, the same packed lib files, the same Python driver and
// the same one nested `new Worker("/pyWorker.js")`. It answers only its owning event page (a dedicated Worker has no other channel) and
// has no network API; it is in the analyzer zone (src/gates/boundaries.ts) and its built bundle is judged by the offscreen lint profile
// (check-built, firefox). Built for Firefox only (`include`); a Chromium build does not contain it.

// The WebWorker lib is not part of this package's tsconfig (the generated WXT config uses the DOM lib), so the scope is narrowed to the
// slice the port uses, by a documented cast (as in entrypoints/pyWorker.ts).
export default defineUnlistedScript({
  include: ["firefox"],
  main() {
    const scope = self as unknown as WorkerScopeLike;
    let libs: LibFiles | null = null;
    const ready = decodeLibs(LIB_BLOB).then((decoded) => {
      libs = decoded;
    });
    const python = createPyAnalyzer({
      // The nested Python worker, written exactly as in the offscreen entry: one literal argument, no options.
      createWorker: () => new Worker("/pyWorker.js") as WorkerLike,
      timeoutMs: PY_JOB_TIMEOUT_MS,
    });
    startOffscreenHandler({
      python,
      port: gatePort(createWorkerScopePort({ scope }), ready),
      runtimeId: PARENT_SENDER.id,
      swUrl: PARENT_SENDER.url,
      getLibFiles: () => libs,
      // The event page always sends bytes; there is no shared store to resolve a reference against.
      resolveRef: () => null,
    });
  },
});
