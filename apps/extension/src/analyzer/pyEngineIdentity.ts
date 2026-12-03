// Identity of the Python analysis engine as the service worker keys shards (CIB-29, ADR-0010 decision 8). Pure constants, no imports:
// this module ships in the service worker.
//
// Two different values name the engine, on purpose:
//  - `PYRIGHT_VERSION` ("1.1.415") is the engine identity the worker stamps into its coverage (`PY_OVERLAY_ENGINE` in
//    indexer/py/workerSide.ts). It names the upstream Pyright release only.
//  - `PY_ANALYZER.version` (analysisKey.ts) is the stored-shard analyzer identity: "1.1.415+<first 12 hex of the engine sha256>". The
//    hash suffix makes a rebuilt engine with the same Pyright version change every key, so shards from the old build are re-indexed.
//
// SINGLE SOURCE OF TRUTH: both values are read from `apps/extension/py-engine.lock.json` (the sha256 of the committed
// `codebaxEngine.js` and the pinned Pyright version), never duplicated here. Named imports only, so the bundler keeps just these two
// fields and not the lock's reviewed-findings text. pyEngineIdentity.test.ts fails if this module and the lock ever disagree.

import { files, pyright } from "../../py-engine.lock.json";

export const PYRIGHT_VERSION: string = pyright.version;

export const PY_ENGINE_SHA256: string = files["codebaxEngine.js"].sha256;
