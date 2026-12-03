import { type PyWorkerScope, startPyWorker } from "../src/indexer/py/workerEntry";

// The Python analyzer worker (ADR-0010 decision 1): a classic dedicated worker, built by WXT as the self-contained IIFE `pyWorker.js`
// (an unlisted script, the same mechanism as `lazy.ts`). It is not web accessible and not referenced by the manifest: the offscreen
// document will construct it (a later, separate change). Only `startPyWorker` runs here; the logic is in src/indexer/py/workerEntry.ts.
//
// The engine and the typeshed stdlib are separate packaged files, NOT part of this bundle. They are loaded lazily, on the first request,
// by exactly one `importScripts` call with the two literal URLs of `PY_ENGINE_URLS` (src/indexer/py/pyWorkerFiles.ts). The call must keep
// that exact shape (bare identifier callee, two string literals, this order): the pyWorker lint profile in scripts/offscreenAstLint.ts
// accepts nothing else, and a test pins these literals to the constants. Each file defines one global (read from the overlay and the build
// driver, not from extension code): `self.codebaxEngine = { createCodebaxEngine, ... }` (rspack `library: { name: "codebaxEngine",
// type: "self" }`, tools/pyright-browser/overlay/rspack.codebax.config.js) and `self.codebaxTypeshedStdlib = { "<path>": "<text>", ... }`
// (TYPESHED_GLOBAL, tools/pyright-browser/src/typeshed.ts). `startPyWorker` validates both before using them.

// The WebWorker lib is not part of this package's tsconfig (the generated WXT config uses the DOM lib), so the worker-only global is
// declared here. It is a type declaration only: at run time `importScripts` is the worker global.
declare function importScripts(...urls: string[]): void;

/** The part of the dedicated worker global this entry uses: the scope slice `startPyWorker` needs plus the two engine globals. */
type PyWorkerSelf = PyWorkerScope & { codebaxEngine?: unknown; codebaxTypeshedStdlib?: unknown };

export default defineUnlistedScript(() => {
  // `self` is typed as `Window` under the DOM lib; in this file it is the DedicatedWorkerGlobalScope. A `Window` is not assignable to
  // PyWorkerScope (`postMessage` differs), so this is a documented cast, narrowed to the slice that is used.
  const scope = self as unknown as PyWorkerSelf;
  startPyWorker(scope, () => {
    importScripts("/pyright/codebaxEngine.js", "/pyright/typeshed-stdlib.js");
    return { engine: scope.codebaxEngine, stdlib: scope.codebaxTypeshedStdlib };
  });
});
