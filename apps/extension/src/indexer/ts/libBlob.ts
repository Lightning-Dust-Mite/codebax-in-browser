// Placeholder for the bundled TypeScript lib files (CIB-28). At build time scripts/offscreenLibs.ts replaces this module's body with
// the packed lib set (see libCodec.ts for the format); in source, tests and `wxt prepare` it is empty, which `decodeLibs` reports as
// "no libs" and the offscreen handler answers as `libs-unavailable`. The build fails if the offscreen bundle ships without the blob
// (scripts/check-built.ts looks for the `CBXLIB1:` marker).
export const LIB_BLOB: string = "";
