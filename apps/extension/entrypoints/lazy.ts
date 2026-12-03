import { bootChunk } from "../src/lazy/boot";

// Separately built artifact of the lazy chunk (lazy.js) so it has its own size gate. It is NEVER loaded at runtime: a content
// script can fetch another extension file only through web_accessible_resources, which the manifest lint forbids, so the
// bootstrap currently carries these same bytes inline (see content.ts). Today only execution is deferred, not bytes.
export default defineUnlistedScript(() => {
  bootChunk();
});
