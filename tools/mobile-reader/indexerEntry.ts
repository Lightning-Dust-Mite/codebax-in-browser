// Node-side entry: the REAL RefWing indexers, bundled by build.mjs. No new analyzer.
//  - TypeScript: analyzerHost. Python: the worker-side request runner (navAdapter + indexSnapshot over the pinned Pyright engine,
//    which build.mjs loads from the hash-verified engine files) and the same CBXR derivation the extension's Python driver uses.

export { decodeShard } from "../../apps/extension/src/defShard";
export { runPyWorkerRequest } from "../../apps/extension/src/indexer/py/workerSide";
export { refsOf } from "../../apps/extension/src/indexer/refsOf";
export { analyze } from "../../apps/extension/src/indexer/ts/analyzerHost";
