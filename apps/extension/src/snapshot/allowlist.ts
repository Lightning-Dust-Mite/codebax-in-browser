// Allowlist of what a snapshot retains (CIB-26): only the text sources and project configs the indexers can use. Everything
// else in the archive (images, lock files, docs, vendored binaries, workflow files) is counted by reason and dropped, never
// materialised. Matching is on the lower-case path suffix, case sensitive on purpose: `FOO.PY` is not a Python source here.

/** Source extensions: TypeScript, JavaScript and Python (stubs included). `.d.ts` is covered by `.ts`. */
const SOURCE = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs|pyi?)$/;
/** Project configs the indexers read: `package.json`, `tsconfig*.json`, `jsconfig*.json` (any directory). */
const CONFIG = /(?:^|\/)(?:package|tsconfig[^/]*|jsconfig[^/]*)\.json$/;

export function isAllowlisted(path: string): boolean {
  return SOURCE.test(path) || CONFIG.test(path);
}
