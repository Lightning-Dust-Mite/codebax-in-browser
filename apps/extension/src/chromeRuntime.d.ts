// The one extension global the lazy chunk's transport reads (lazy/boot.ts): the one-shot request to the service worker. Declared here, in
// an ambient file the build never bundles, so the chunk sources carry no second mention of the global. The other extension entrypoints use
// WXT's own namespace and are unaffected.
declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };
