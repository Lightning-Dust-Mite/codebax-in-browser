import { browser } from "wxt/browser";
import { gatePort } from "../../src/analyzer/gatedPort";
import { createOffscreenPort, swUrlOf } from "../../src/analyzer/offscreenPort";
import type { RuntimeLike } from "../../src/analyzer/runtimePort";
import type { LibFiles } from "../../src/indexer/ts/host";
import { LIB_BLOB } from "../../src/indexer/ts/libBlob";
import { decodeLibs } from "../../src/indexer/ts/libCodec";
import { startOffscreenHandler } from "../../src/indexer/ts/offscreenHandler";

// Offscreen analyzer host (ADR-0002 decision 4, CIB-28): the one place the TypeScript compiler runs. It answers requests from this
// extension's own service worker only (the sender predicate lives in the port and the handler) and has no network API: the compiler
// ships in this bundle, and the lib .d.ts files are packed into it at build time (src/indexer/ts/libBlob.ts), unpacked here with
// DecompressionStream. The module is in the analyzer zone (src/gates/boundaries.ts), so it cannot reach the fetcher or the snapshot
// loader, and lintOffscreen runs on the built bundle. The listener is registered at once; requests wait (in order) for the libs.
// `browser` is the chrome namespace; the port takes the narrow subset it uses.
const runtime = browser.runtime as unknown as RuntimeLike;
let libs: LibFiles | null = null;
const ready = decodeLibs(LIB_BLOB).then((decoded) => {
  libs = decoded;
});

startOffscreenHandler({
  port: gatePort(createOffscreenPort({ runtime }), ready),
  runtimeId: runtime.id,
  swUrl: swUrlOf(runtime),
  getLibFiles: () => libs,
  // The service worker always sends bytes; there is no shared store to resolve a reference against.
  resolveRef: () => null,
});
