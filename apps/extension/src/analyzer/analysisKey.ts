// Identity of one TypeScript analysis (CIB-28): the language chosen from the file path, the analyzer constants and the snapshot key the
// service worker pairs with every verdict (a verdict carries no identity of its own, see analyzerHost.ts). Pure, no TypeScript import:
// this module ships in the service worker, which must never reach the compiler (boundaries.ts).

import { VERSION as SHARD_SCHEMA_VERSION } from "../defShard";
import type { SnapshotKey } from "../snapshot";
import type { SnapshotIdentity } from "../snapshot/identity";

/** Analyzer id and version recorded in the key. The version is the pinned `typescript` dependency (apps/extension/package.json). */
export const TS_ANALYZER = { id: "codebax-ts", version: "5.9.3" } as const;

/** Bumped when the indexer's options (inferred libs, shipped lib set) change, so shards built the old way are not reused. */
export const TS_OPTIONS_TAG = "codebax-ts-options-1";

const TS_FAMILY = /\.(?:tsx?|mts|cts)$/;
const JS_FAMILY = /\.(?:jsx?|mjs|cjs)$/;

/** The analyzer-host language for a file path, or null when no analyzer is shipped for it (Python, anything else). */
export function languageOfPath(path: string): "typescript" | "javascript" | null {
  if (TS_FAMILY.test(path)) return "typescript";
  if (JS_FAMILY.test(path)) return "javascript";
  return null;
}

// Same shape the snapshot allowlist keeps (snapshot/allowlist.ts): package.json, tsconfig*.json, jsconfig*.json in any directory.
const CONFIG = /(?:^|\/)(?:package|tsconfig[^/]*|jsconfig[^/]*)\.json$/;

const enc = new TextEncoder();

function frame(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += 4 + p.byteLength;
  const out = new Uint8Array(n);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const p of parts) {
    view.setUint32(at, p.byteLength);
    out.set(p, at + 4);
    at += 4 + p.byteLength;
  }
  return out;
}

/**
 * Hex SHA-256 over the analyzer options tag and every project config in the snapshot (sorted by path, length-framed so no value can
 * forge its neighbour). Deterministic for one snapshot and different when any config or the indexer options differ.
 */
export async function configFingerprint(
  files: ReadonlyMap<string, Uint8Array>,
  subtle: Pick<SubtleCrypto, "digest"> = crypto.subtle,
): Promise<string> {
  const parts: Uint8Array[] = [enc.encode(TS_OPTIONS_TAG)];
  for (const path of [...files.keys()].filter((p) => CONFIG.test(p)).sort()) {
    parts.push(enc.encode(path), files.get(path) ?? new Uint8Array());
  }
  const digest = await subtle.digest("SHA-256", frame(parts) as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The key under which this snapshot's shards are published and against which the client checks the request. */
export function snapshotKeyFor(identity: SnapshotIdentity, fingerprint: string): SnapshotKey {
  return {
    host: identity.host,
    repoId: identity.repoId,
    sha: identity.sha,
    configFingerprint: fingerprint,
    analyzer: { id: TS_ANALYZER.id, version: TS_ANALYZER.version },
    schemaVersion: SHARD_SCHEMA_VERSION,
  };
}
