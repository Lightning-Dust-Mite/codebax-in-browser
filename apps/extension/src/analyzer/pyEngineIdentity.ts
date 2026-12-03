// Identity of the Python analysis engine as the service worker keys shards (CIB-29, ADR-0010 decision 8). Pure constants, no imports:
// this module ships in the service worker.
//
// Two different values name the engine, on purpose:
//  - `PYRIGHT_VERSION` ("1.1.415") is the engine identity the worker stamps into its coverage (`PY_OVERLAY_ENGINE` in
//    indexer/py/workerSide.ts). It names the upstream Pyright release only.
//  - `PY_ANALYZER.version` (analysisKey.ts) is the stored-shard analyzer identity: "1.1.415+<first 12 hex of the engine sha256>". The
//    hash suffix makes a rebuilt engine with the same Pyright version change every key, so shards from the old build are re-indexed.
//
// TEMPORARY SOURCE: `PY_ENGINE_SHA256` is the sha256 of the committed `codebaxEngine.js` (the hosted-CI build recorded in
// tools/pyright-browser/src/node-smoke.ts and docs/discovery/py-engine/BUILD-OVERLAY-1.1.415.md). It is replaced by an import of
// `files["codebaxEngine.js"].sha256` from `apps/extension/py-engine.lock.json` when that lock lands (ADR-0010 PR D/E); this is the
// only module that changes then.

export const PYRIGHT_VERSION = "1.1.415";

export const PY_ENGINE_SHA256 = "d5e0bda254e3a530fd2b6f0be40a6e72279bb747d08b1cbc9d3aab880a36c318";
